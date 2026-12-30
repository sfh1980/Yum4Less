/**
 * One night's weekly-ad fetches, decided from the latest same-ad check.
 * The group the chain already fetches keeps the hash key `anchor`, so rows
 * saved before group keys still match. For a ZIP flyer that group contains
 * the flyer ZIP. For a store page it contains the store the adapter already
 * resolves. A store whose admitting ZIPs are all outside the priced set and
 * not approved is reported as waiting and does not hold the rest of its
 * group. The group waits as a whole only when no priced or approved store
 * remains. The anchor is chosen from the stores that remain, and never from
 * a ZIP that is waiting. No ZIP, state, or chain is named here.
 */

export const ANCHOR_FLYER_HASH_GROUP = "anchor";
export const SAME_AD_RESULT_MAX_AGE_DAYS = 8;
export const DEFAULT_MAX_NEW_AD_GROUPS_PER_NIGHT = 1;
export const DEFAULT_MAX_FETCHES_PER_CHAIN_PER_NIGHT = 10;

export type AdGroupMatch = "same" | "different" | "missing" | "unconfirmed";

export type SavedAdGroupRow = {
  chainId: string;
  zipCode: string;
  storeId: string;
  match: AdGroupMatch;
  groupKey: string | null;
  mode: string;
  adWeek: string;
  checkedAt: string;
};

export type AdGroupStore = {
  id: string;
  name: string;
  chain: string;
  admittingZipCodes: readonly string[];
  /** False for a duplicate or hidden stale row. Those stores are never priced. */
  writable?: boolean;
};

export type AdGroupFetchCaps = {
  maxNewGroupsPerNight: number;
  maxFetchesPerChainPerNight: number;
};

export type PlanAdGroupFetchesInput = {
  /** ZIP whose flyer is the existing hash group for a ZIP-flyer chain. */
  anchorZip: string;
  /**
   * Catalog store id the chain's weekly-ad adapter already resolves for
   * `anchorZip`. A store-page group that contains this store is that chain's
   * existing anchor group. Omit a chain and a store-page group falls back to
   * the flyer ZIP.
   */
  nightlyAnchorStoreIdByChain?: ReadonlyMap<string, string>;
  /** ZIPs already in that flyer's touching cluster. */
  pricedZipCodes: ReadonlySet<string>;
  /** ZIPs the owner has allowed a fetch for, including ones outside the cluster. */
  approvedZipCodes: ReadonlySet<string>;
  stateByZip?: ReadonlyMap<string, string>;
  caps: AdGroupFetchCaps;
  now: Date;
  currentAdWeek: string;
  stores: readonly AdGroupStore[];
  savedRows: readonly SavedAdGroupRow[];
  /** `chain|hashGroupKey` values that have already been priced. */
  pricedBefore: ReadonlySet<string>;
  /** `chain|hashGroupKey` values that have finished the graduation nights. */
  graduated: ReadonlySet<string>;
  shopperRankedChainIds: ReadonlySet<string>;
};

export type PlannedAdGroupAction = "fetch" | "copy" | "skip";

export type PlannedAdGroupKind =
  | "content"
  | "fallback"
  | "missing"
  | "conflict"
  | "parked"
  | "approval"
  | "cap"
  | "duplicate";

export type PlannedAdGroup = {
  chain: string;
  groupKey: string;
  hashGroupKey: string;
  anchorLabel: string;
  zipCode: string;
  anchorStoreId: string;
  anchorStoreName: string;
  storeIds: string[];
  action: PlannedAdGroupAction;
  reason: string | null;
  newGroup: boolean;
  graduated: boolean;
  failLoud: boolean;
  outsideState: string | null;
  kind: PlannedAdGroupKind;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function sameAdRowsAreUsable(input: {
  rows: readonly Pick<SavedAdGroupRow, "adWeek" | "checkedAt">[];
  currentAdWeek: string;
  now: Date;
  maxAgeDays?: number;
}): boolean {
  if (input.rows.length === 0) {
    return false;
  }
  if (input.rows.some((row) => row.adWeek === input.currentAdWeek)) {
    return true;
  }
  const maxAgeDays = input.maxAgeDays ?? SAME_AD_RESULT_MAX_AGE_DAYS;
  let newest = Number.NEGATIVE_INFINITY;
  for (const row of input.rows) {
    const checkedAt = Date.parse(row.checkedAt);
    if (Number.isFinite(checkedAt) && checkedAt > newest) {
      newest = checkedAt;
    }
  }
  if (!Number.isFinite(newest)) {
    return false;
  }
  return input.now.getTime() - newest <= maxAgeDays * MS_PER_DAY;
}

export function planAdGroupFetches(input: PlanAdGroupFetchesInput): PlannedAdGroup[] {
  const storesByChain = new Map<string, AdGroupStore[]>();
  for (const store of input.stores) {
    const list = storesByChain.get(store.chain) ?? [];
    list.push(store);
    storesByChain.set(store.chain, list);
  }

  const parkedAndSkips: PlannedAdGroup[] = [];
  const fetchCandidates: PlannedAdGroup[] = [];
  const copies: PlannedAdGroup[] = [];

  for (const [chain, stores] of storesByChain) {
    if (!input.shopperRankedChainIds.has(chain)) {
      parkedAndSkips.push(parkedItem(chain, stores));
      continue;
    }
    const rows = input.savedRows.filter((row) => row.chainId === chain);
    const usable = sameAdRowsAreUsable({
      rows,
      currentAdWeek: input.currentAdWeek,
      now: input.now,
    });
    const storeMode = usable && rows.some((row) => row.mode === "store_page" || row.mode === "store_promotions");
    const rowsByZip = new Map<string, SavedAdGroupRow>();
    const rowsByStore = new Map<string, SavedAdGroupRow[]>();
    if (usable) {
      for (const row of rows) {
        if (row.zipCode && !row.storeId) {
          rowsByZip.set(row.zipCode, row);
        }
        if (row.storeId) {
          const list = rowsByStore.get(row.storeId) ?? [];
          list.push(row);
          rowsByStore.set(row.storeId, list);
        }
      }
    }

    const members = new Map<string, AdGroupStore[]>();
    const unconfirmed: AdGroupStore[] = [];
    const missing: AdGroupStore[] = [];

    for (const store of stores) {
      if (store.writable === false) {
        parkedAndSkips.push(duplicateItem(chain, store));
        continue;
      }
      if (!usable) {
        if (storeTouchesPricedSet(store, input.pricedZipCodes)) {
          unconfirmed.push(store);
        }
        continue;
      }
      const claim = storeMode
        ? claimForStore(rowsByStore.get(store.id) ?? [])
        : claimForZips(store.admittingZipCodes, rowsByZip);
      if (claim.kind === "conflict") {
        parkedAndSkips.push(conflictItem(chain, store));
        continue;
      }
      if (claim.kind === "missing") {
        missing.push(store);
        continue;
      }
      if (claim.kind === "group") {
        const list = members.get(claim.groupKey) ?? [];
        list.push(store);
        members.set(claim.groupKey, list);
        continue;
      }
      if (storeTouchesPricedSet(store, input.pricedZipCodes)) {
        unconfirmed.push(store);
      }
    }

    if (missing.length > 0) {
      parkedAndSkips.push(missingItem(chain, missing));
    }

    const nightlyStoreId = storeMode
      ? input.nightlyAnchorStoreIdByChain?.get(chain)?.trim() ?? ""
      : "";

    for (const [groupKey, groupStores] of members) {
      const blockedStores: AdGroupStore[] = [];
      const fetchableStores: AdGroupStore[] = [];
      for (const store of groupStores) {
        if (storeWaitingForApproval(store, input.pricedZipCodes, input.approvedZipCodes)) {
          blockedStores.push(store);
        } else {
          fetchableStores.push(store);
        }
      }
      if (blockedStores.length > 0) {
        const blockedZips = [
          ...new Set(blockedStores.flatMap((store) => [...store.admittingZipCodes])),
        ];
        parkedAndSkips.push(
          approvalItem({
            chain,
            groupKey: fetchableStores.length > 0 ? `approval:${groupKey}` : groupKey,
            stores: blockedStores,
            outsideState: firstState(
              blockedZips.filter(
                (zipCode) =>
                  !input.pricedZipCodes.has(zipCode) && !input.approvedZipCodes.has(zipCode),
              ),
              input.stateByZip,
            ),
          }),
        );
      }
      if (fetchableStores.length === 0) {
        continue;
      }

      const zips = eligibleZipCodes(
        groupKey,
        fetchableStores,
        usable ? rows : [],
        input.pricedZipCodes,
        input.approvedZipCodes,
      );
      const outside = zips.filter((zipCode) => !input.pricedZipCodes.has(zipCode));
      const containsNightlyStore =
        nightlyStoreId !== "" &&
        groupContainsNightlyStore({
          groupKey,
          stores: fetchableStores,
          rows: usable ? rows : [],
          storeId: nightlyStoreId,
          removedStoreIds: new Set(blockedStores.map((store) => store.id)),
        });
      const containsAnchorZip = zips.includes(input.anchorZip);
      const existingAnchor = storeMode
        ? nightlyStoreId !== ""
          ? containsNightlyStore
          : containsAnchorZip
        : containsAnchorZip;
      const anchor =
        existingAnchor && storeMode
          ? anchorForExistingStoreGroup({
              anchorZip: input.anchorZip,
              nightlyStoreId,
              stores: fetchableStores,
              fallback: chooseAnchor({
                anchorZip: input.anchorZip,
                groupKey,
                stores: fetchableStores,
                zips,
                storeMode,
              }),
            })
          : chooseAnchor({
              anchorZip: input.anchorZip,
              groupKey,
              stores: fetchableStores,
              zips,
              storeMode,
            });
      fetchCandidates.push(
        contentItem({
          chain,
          groupKey,
          hashGroupKey: existingAnchor ? ANCHOR_FLYER_HASH_GROUP : groupKey,
          anchor,
          storeIds: fetchableStores.map((store) => store.id),
          input,
          outsideState: firstState(outside, input.stateByZip),
        }),
      );
    }

    if (unconfirmed.length > 0) {
      const anchorFetch = fetchCandidates.find(
        (item) => item.chain === chain && item.hashGroupKey === ANCHOR_FLYER_HASH_GROUP,
      );
      const fallbackStores = unconfirmed.map((store) => store.id);
      if (anchorFetch) {
        copies.push(copyItem(chain, fallbackStores, input));
      } else {
        fetchCandidates.push(fallbackFetchItem(chain, fallbackStores, input));
      }
    }
  }

  const fetched = applyFetchCaps(fetchCandidates, input.caps);
  return [...parkedAndSkips, ...fetched, ...copies].sort(comparePlanItems);
}

export function formatWeeklyAdGroupDetailLine(
  chain: string,
  items: readonly Pick<
    PlannedAdGroup,
    "groupKey" | "anchorLabel" | "storeIds" | "action" | "reason"
  >[],
  rowsByGroupKey: ReadonlyMap<string, number> = new Map(),
): string {
  const parts = items.map((item) => {
    const rows = rowsByGroupKey.get(item.groupKey) ?? 0;
    const outcome =
      item.action === "fetch"
        ? "fetched"
        : item.action === "copy"
          ? "copied"
          : `skipped (${item.reason ?? "skipped"})`;
    return `group ${item.groupKey} anchor ${item.anchorLabel} stores ${item.storeIds.length} ${outcome} rows ${rows}`;
  });
  return `[${chain}] detail — ${parts.join("; ")}`;
}

export type MorningAdGroupFact = {
  displayName: string;
  groups: readonly {
    groupKey: string;
    action: PlannedAdGroupAction;
    reason: string | null;
    storeCount: number;
    pricedStoreCount: number;
    outsideState: string | null;
    kind: PlannedAdGroupKind;
  }[];
};

/** One morning sentence per chain that had a group outcome. */
export function morningAdGroupSentences(chains: readonly MorningAdGroupFact[]): string[] {
  return chains.flatMap((chain) => {
    const sentence = morningAdGroupSentence(chain);
    return sentence ? [sentence] : [];
  });
}

export function morningAdGroupSentence(chain: MorningAdGroupFact): string | null {
  const name = chain.displayName.trim();
  if (!name) {
    return null;
  }
  const priced = chain.groups.filter(
    (group) =>
      (group.action === "fetch" || group.action === "copy") &&
      (group.kind === "content" || group.kind === "fallback"),
  );
  const waiting = chain.groups.filter((group) => group.reason === "waiting for approval");
  const overCap = chain.groups.filter((group) => group.reason === "not fetched this night");
  const missing = chain.groups.filter(
    (group) => group.kind === "missing" || group.reason === "missing",
  );
  const parts: string[] = [];
  if (priced.length > 0) {
    const stores = priced.reduce((sum, group) => sum + group.storeCount, 0);
    const pricedStores = priced.reduce((sum, group) => sum + group.pricedStoreCount, 0);
    const label = priced.length === 1 ? "1 ad group" : `${priced.length} ad groups`;
    parts.push(`${label}, ${pricedStores} of ${stores} stores priced`);
  }
  if (missing.length > 0) {
    const missingStores = missing.reduce((sum, group) => sum + group.storeCount, 0);
    parts.push(
      missingStores > 0
        ? `Flipp listed no flyer for any active ZIP last night (${missingStores} ${missingStores === 1 ? "store" : "stores"})`
        : "Flipp listed no flyer for any active ZIP last night",
    );
  }
  if (waiting.length > 0 && priced.length > 0) {
    const waitingStores = waiting.reduce((sum, group) => sum + group.storeCount, 0);
    const state = waiting.map((group) => group.outsideState).find((value) => value);
    const approval = state ? `waiting for approval (${state})` : "waiting for approval";
    const noun = waitingStores === 1 ? "store" : "stores";
    parts.push(`${waitingStores} ${noun} ${approval}`);
  } else if (waiting.length > 0) {
    const state = waiting.map((group) => group.outsideState).find((value) => value);
    const approval = state ? `waiting for approval (${state})` : "waiting for approval";
    parts.push(`${waiting.length} group ${approval}`);
  }
  for (const group of overCap) {
    parts.push(`${group.groupKey} not fetched this night`);
  }
  if (parts.length === 0) {
    return null;
  }
  return `${name}: ${parts.join("; ")}`;
}

function applyFetchCaps(
  candidates: readonly PlannedAdGroup[],
  caps: AdGroupFetchCaps,
): PlannedAdGroup[] {
  const ordered = [...candidates].sort((left, right) =>
    fetchPriority(left).localeCompare(fetchPriority(right)),
  );
  const fetchesByChain = new Map<string, number>();
  let newGroups = 0;
  return ordered.map((item) => {
    const used = fetchesByChain.get(item.chain) ?? 0;
    if (used >= caps.maxFetchesPerChainPerNight) {
      return capped(item);
    }
    if (item.newGroup && newGroups >= caps.maxNewGroupsPerNight) {
      return capped(item);
    }
    fetchesByChain.set(item.chain, used + 1);
    if (item.newGroup) {
      newGroups += 1;
    }
    return item;
  });
}

function fetchPriority(item: PlannedAdGroup): string {
  const rank = item.hashGroupKey === ANCHOR_FLYER_HASH_GROUP ? "0" : item.newGroup ? "2" : "1";
  return `${rank}|${item.chain}|${item.groupKey}`;
}

function capped(item: PlannedAdGroup): PlannedAdGroup {
  return {
    ...item,
    action: "skip",
    reason: "not fetched this night",
    kind: "cap",
    failLoud: false,
  };
}

function contentItem(input: {
  chain: string;
  groupKey: string;
  hashGroupKey: string;
  anchor: { label: string; zipCode: string; storeId: string; storeName: string };
  storeIds: string[];
  outsideState: string | null;
  input: PlanAdGroupFetchesInput;
}): PlannedAdGroup {
  const key = groupIdentity(input.chain, input.hashGroupKey);
  const ranked = input.input.shopperRankedChainIds.has(input.chain);
  const graduated =
    input.hashGroupKey === ANCHOR_FLYER_HASH_GROUP || input.input.graduated.has(key);
  const newGroup =
    input.hashGroupKey !== ANCHOR_FLYER_HASH_GROUP && !input.input.pricedBefore.has(key);
  return {
    chain: input.chain,
    groupKey: input.groupKey,
    hashGroupKey: input.hashGroupKey,
    anchorLabel: input.anchor.label,
    zipCode: input.anchor.zipCode,
    anchorStoreId: input.anchor.storeId,
    anchorStoreName: input.anchor.storeName,
    storeIds: input.storeIds,
    action: "fetch",
    reason: null,
    newGroup,
    graduated,
    failLoud: ranked && graduated,
    outsideState: input.outsideState,
    kind: "content",
  };
}

function fallbackFetchItem(
  chain: string,
  storeIds: string[],
  input: PlanAdGroupFetchesInput,
): PlannedAdGroup {
  const ranked = input.shopperRankedChainIds.has(chain);
  const anchorStore = input.stores.find(
    (store) => store.chain === chain && store.admittingZipCodes.includes(input.anchorZip),
  );
  return {
    chain,
    groupKey: "unconfirmed",
    hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
    anchorLabel: input.anchorZip,
    zipCode: input.anchorZip,
    anchorStoreId: anchorStore?.id ?? storeIds[0] ?? "",
    anchorStoreName: anchorStore?.name ?? chain,
    storeIds,
    action: "fetch",
    reason: null,
    newGroup: false,
    graduated: ranked,
    failLoud: ranked,
    outsideState: null,
    kind: "fallback",
  };
}

function copyItem(
  chain: string,
  storeIds: string[],
  input: PlanAdGroupFetchesInput,
): PlannedAdGroup {
  return {
    ...fallbackFetchItem(chain, storeIds, input),
    action: "copy",
    kind: "fallback",
  };
}

function parkedItem(chain: string, stores: readonly AdGroupStore[]): PlannedAdGroup {
  return {
    chain,
    groupKey: "parked",
    hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
    anchorLabel: "",
    zipCode: "",
    anchorStoreId: "",
    anchorStoreName: "",
    storeIds: stores.filter((store) => store.writable !== false).map((store) => store.id),
    action: "skip",
    reason: "parked",
    newGroup: false,
    graduated: false,
    failLoud: false,
    outsideState: null,
    kind: "parked",
  };
}

function duplicateItem(chain: string, store: AdGroupStore): PlannedAdGroup {
  return {
    chain,
    groupKey: "duplicate",
    hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
    anchorLabel: "",
    zipCode: "",
    anchorStoreId: store.id,
    anchorStoreName: store.name,
    storeIds: [store.id],
    action: "skip",
    reason: "duplicate or hidden",
    newGroup: false,
    graduated: false,
    failLoud: false,
    outsideState: null,
    kind: "duplicate",
  };
}

function conflictItem(chain: string, store: AdGroupStore): PlannedAdGroup {
  return {
    chain,
    groupKey: "conflict",
    hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
    anchorLabel: "",
    zipCode: "",
    anchorStoreId: store.id,
    anchorStoreName: store.name,
    storeIds: [store.id],
    action: "skip",
    reason: "claimed by two groups",
    newGroup: false,
    graduated: false,
    failLoud: false,
    outsideState: null,
    kind: "conflict",
  };
}

function missingItem(chain: string, stores: readonly AdGroupStore[]): PlannedAdGroup {
  return {
    chain,
    groupKey: "missing",
    hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
    anchorLabel: "",
    zipCode: "",
    anchorStoreId: "",
    anchorStoreName: "",
    storeIds: stores.map((store) => store.id),
    action: "skip",
    reason: "missing",
    newGroup: false,
    graduated: false,
    failLoud: false,
    outsideState: null,
    kind: "missing",
  };
}

type ZipClaim =
  | { kind: "group"; groupKey: string }
  | { kind: "missing" }
  | { kind: "unconfirmed" }
  | { kind: "conflict" };

function claimForZips(
  zipCodes: readonly string[],
  rowsByZip: ReadonlyMap<string, SavedAdGroupRow>,
): ZipClaim {
  const claims: ZipClaim[] = [];
  for (const zipCode of zipCodes) {
    const row = rowsByZip.get(zipCode);
    if (!row || row.match === "unconfirmed" || ((row.match === "same" || row.match === "different") && !row.groupKey)) {
      claims.push({ kind: "unconfirmed" });
      continue;
    }
    if (row.match === "missing") {
      claims.push({ kind: "missing" });
      continue;
    }
    claims.push({ kind: "group", groupKey: row.groupKey! });
  }
  return collapseClaims(claims);
}

function claimForStore(rows: readonly SavedAdGroupRow[]): ZipClaim {
  if (rows.length === 0) {
    return { kind: "unconfirmed" };
  }
  const claims: ZipClaim[] = rows.map((row) => {
    if (row.match === "missing") {
      return { kind: "missing" };
    }
    if (row.match === "unconfirmed" || !row.groupKey) {
      return { kind: "unconfirmed" };
    }
    return { kind: "group", groupKey: row.groupKey };
  });
  return collapseClaims(claims);
}

function collapseClaims(claims: readonly ZipClaim[]): ZipClaim {
  const groupKeys = [
    ...new Set(
      claims.flatMap((claim) => (claim.kind === "group" ? [claim.groupKey] : [])),
    ),
  ];
  if (groupKeys.length > 1) {
    return { kind: "conflict" };
  }
  if (groupKeys.length === 1) {
    return { kind: "group", groupKey: groupKeys[0]! };
  }
  if (claims.some((claim) => claim.kind === "missing")) {
    return { kind: "missing" };
  }
  return { kind: "unconfirmed" };
}

function groupContainsNightlyStore(input: {
  groupKey: string;
  stores: readonly AdGroupStore[];
  rows: readonly SavedAdGroupRow[];
  storeId: string;
  removedStoreIds?: ReadonlySet<string>;
}): boolean {
  if (input.removedStoreIds?.has(input.storeId)) {
    return false;
  }
  if (input.stores.some((store) => store.id === input.storeId)) {
    return true;
  }
  if (input.groupKey === `content:${input.storeId}`) {
    return true;
  }
  return input.rows.some(
    (row) => row.groupKey === input.groupKey && row.storeId === input.storeId,
  );
}

function anchorForExistingStoreGroup(input: {
  anchorZip: string;
  nightlyStoreId: string;
  stores: readonly AdGroupStore[];
  fallback: { label: string; zipCode: string; storeId: string; storeName: string };
}): { label: string; zipCode: string; storeId: string; storeName: string } {
  const store = input.stores.find((item) => item.id === input.nightlyStoreId);
  return {
    label: store?.id || input.fallback.label,
    zipCode: input.anchorZip,
    storeId: store?.id || input.fallback.storeId,
    storeName: store?.name || input.fallback.storeName,
  };
}

function storeWaitingForApproval(
  store: AdGroupStore,
  pricedZipCodes: ReadonlySet<string>,
  approvedZipCodes: ReadonlySet<string>,
): boolean {
  if (store.admittingZipCodes.length === 0) {
    return false;
  }
  return store.admittingZipCodes.every(
    (zipCode) => !pricedZipCodes.has(zipCode) && !approvedZipCodes.has(zipCode),
  );
}

function zipMayBeFetched(
  zipCode: string,
  pricedZipCodes: ReadonlySet<string>,
  approvedZipCodes: ReadonlySet<string>,
): boolean {
  return pricedZipCodes.has(zipCode) || approvedZipCodes.has(zipCode);
}

/** Priced or approved ZIPs on the stores that remain, plus matching saved rows. */
function eligibleZipCodes(
  groupKey: string,
  stores: readonly AdGroupStore[],
  rows: readonly SavedAdGroupRow[],
  pricedZipCodes: ReadonlySet<string>,
  approvedZipCodes: ReadonlySet<string>,
): string[] {
  const zips = new Set<string>();
  for (const row of rows) {
    if (
      row.groupKey === groupKey &&
      row.zipCode &&
      zipMayBeFetched(row.zipCode, pricedZipCodes, approvedZipCodes)
    ) {
      zips.add(row.zipCode);
    }
  }
  for (const store of stores) {
    for (const zipCode of store.admittingZipCodes) {
      if (zipMayBeFetched(zipCode, pricedZipCodes, approvedZipCodes)) {
        zips.add(zipCode);
      }
    }
  }
  return [...zips];
}

function approvalItem(input: {
  chain: string;
  groupKey: string;
  stores: readonly AdGroupStore[];
  outsideState: string | null;
}): PlannedAdGroup {
  const zips = [...new Set(input.stores.flatMap((store) => [...store.admittingZipCodes]))].sort();
  const zipCode = zips[0] ?? "";
  const store =
    input.stores.find((item) => item.admittingZipCodes.includes(zipCode)) ?? input.stores[0];
  return {
    chain: input.chain,
    groupKey: input.groupKey,
    hashGroupKey: input.groupKey,
    anchorLabel: zipCode || store?.id || "",
    zipCode,
    anchorStoreId: store?.id ?? "",
    anchorStoreName: store?.name ?? "",
    storeIds: input.stores.map((item) => item.id),
    action: "skip",
    reason: "waiting for approval",
    newGroup: false,
    graduated: false,
    failLoud: false,
    outsideState: input.outsideState,
    kind: "approval",
  };
}

function chooseAnchor(input: {
  anchorZip: string;
  groupKey: string;
  stores: readonly AdGroupStore[];
  zips: readonly string[];
  storeMode: boolean;
}): { label: string; zipCode: string; storeId: string; storeName: string } {
  const orderedStores = [...input.stores].sort((left, right) => left.id.localeCompare(right.id));
  if (!input.storeMode) {
    const zipCode = input.zips.includes(input.anchorZip)
      ? input.anchorZip
      : [...input.zips].sort()[0] ?? input.anchorZip;
    const store =
      orderedStores.find((item) => item.admittingZipCodes.includes(zipCode)) ?? orderedStores[0];
    return {
      label: zipCode,
      zipCode,
      storeId: store?.id ?? "",
      storeName: store?.name ?? "",
    };
  }
  const fromKey = input.groupKey.startsWith("content:")
    ? input.groupKey.slice("content:".length)
    : "";
  const store =
    orderedStores.find((item) => item.id === fromKey) ??
    orderedStores.find((item) => item.admittingZipCodes.includes(input.anchorZip)) ??
    orderedStores[0];
  const allowed = (store?.admittingZipCodes ?? []).filter((zip) => input.zips.includes(zip));
  const zipCode =
    allowed.find((zip) => zip === input.anchorZip) ??
    [...allowed].sort()[0] ??
    (input.zips.includes(input.anchorZip)
      ? input.anchorZip
      : [...input.zips].sort()[0] ?? input.anchorZip);
  return {
    label: store?.id ?? zipCode,
    zipCode,
    storeId: store?.id ?? "",
    storeName: store?.name ?? "",
  };
}

function storeTouchesPricedSet(
  store: AdGroupStore,
  pricedZipCodes: ReadonlySet<string>,
): boolean {
  return store.admittingZipCodes.some((zipCode) => pricedZipCodes.has(zipCode));
}

function firstState(
  zipCodes: readonly string[],
  stateByZip: ReadonlyMap<string, string> | undefined,
): string | null {
  for (const zipCode of [...zipCodes].sort()) {
    const state = stateByZip?.get(zipCode)?.trim();
    if (state) {
      return state;
    }
  }
  return null;
}

function groupIdentity(chain: string, hashGroupKey: string): string {
  return `${chain}|${hashGroupKey}`;
}

function comparePlanItems(left: PlannedAdGroup, right: PlannedAdGroup): number {
  if (left.chain !== right.chain) {
    return left.chain.localeCompare(right.chain);
  }
  const rank: Record<PlannedAdGroupAction, number> = { fetch: 0, copy: 1, skip: 2 };
  if (left.action !== right.action) {
    return rank[left.action] - rank[right.action];
  }
  return left.groupKey.localeCompare(right.groupKey);
}
