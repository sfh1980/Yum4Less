"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { ActiveMarketRow } from "@/lib/active-markets";
import type { AreaReadinessZip } from "@/lib/owner/area-readiness";
import { OwnerMarketCoverageMap } from "@/components/owner/owner-market-coverage-map";
import type { GeoJsonGeometry } from "@/lib/geo/point-in-polygon";
import {
  INGEST_OVERLAY_NOTICE,
  type OwnerChainToolLine,
  type OwnerMarketStorePreview,
} from "@/lib/owner/ingest-markets-copy";
import type {
  OwnerMarketCoverageShade,
  OwnerMarketReachCircle,
} from "@/lib/owner/owner-market-coverage-map-model";
import { formatOwnerChainToolLine } from "@/lib/owner/owner-chain-tools";
import { formatOwnerMarketPreviewLine } from "@/lib/owner/owner-market-preview-format";
import {
  groupReachStoresByChain,
  reachStoreIdLine,
  reachStorePlace,
  reachStoreTitle,
  type MarketReachStoreLine,
} from "@/lib/owner/market-reach-format";

type OwnerMarketsPanelProps = {
  adminKey: string;
};

type MarketReachState = {
  zipCode: string;
  sentence: string;
  circle: OwnerMarketReachCircle | null;
  shades: OwnerMarketCoverageShade[];
  labelZipCodes: string[];
  offZips: Array<{
    zipCode: string;
    storeCount: number;
    reason: string;
    stores: MarketReachStoreLine[];
  }>;
  notice?: string;
};

type PreviewState = {
  zipCode: string;
  city: string;
  state: string;
  alreadyActive: boolean;
  stores: OwnerMarketStorePreview[];
  warnings: string[];
  headline?: string;
  chainTools?: OwnerChainToolLine[];
  zctaGeometry: GeoJsonGeometry | null;
};

function authHeaders(key: string): HeadersInit {
  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

export function OwnerMarketsPanel({ adminKey }: OwnerMarketsPanelProps) {
  const [zipCode, setZipCode] = useState("");
  const [markets, setMarkets] = useState<ActiveMarketRow[]>([]);
  const [listNotice, setListNotice] = useState<string | undefined>();
  const [overlayNotice] = useState(INGEST_OVERLAY_NOTICE);
  const [error, setError] = useState<string | undefined>();
  const [status, setStatus] = useState<string | undefined>();
  const [loadingList, setLoadingList] = useState(false);
  const [checking, setChecking] = useState(false);
  const [activating, setActivating] = useState(false);
  const [linkingTwins, setLinkingTwins] = useState(false);
  const [twinNotice, setTwinNotice] = useState<string | undefined>();
  const [twinReview, setTwinReview] = useState<
    Array<{ osmName: string; officialName: string; chainId: string; miles: number }>
  >([]);
  const [preview, setPreview] = useState<PreviewState | undefined>();
  const [coverageShades, setCoverageShades] = useState<OwnerMarketCoverageShade[]>(
    [],
  );
  const [reach, setReach] = useState<MarketReachState | undefined>();
  const [loadingReach, setLoadingReach] = useState(false);
  const [reachError, setReachError] = useState<string | undefined>();
  const [readinessAreas, setReadinessAreas] = useState<AreaReadinessZip[]>([]);
  const [readinessNotice, setReadinessNotice] = useState<string | undefined>();
  const [queuingSameAd, setQueuingSameAd] = useState(false);

  const mapShades = useMemo(() => {
    const listed = coverageShades.filter(
      (shade) => shade.status === "active" || shade.status === "paused",
    );
    if (
      !preview?.zctaGeometry ||
      listed.some((shade) => shade.zipCode === preview.zipCode)
    ) {
      return listed;
    }
    return [
      ...listed,
      {
        zipCode: preview.zipCode,
        status: "preview" as const,
        geometry: preview.zctaGeometry,
      },
    ];
  }, [coverageShades, preview]);

  const loadMarkets = useCallback(async () => {
    if (!adminKey.trim()) {
      return;
    }

    setLoadingList(true);
    try {
      const response = await fetch("/api/owner/markets", {
        headers: authHeaders(adminKey),
        cache: "no-store",
      });
      const json = (await response.json()) as {
        ok?: boolean;
        markets?: ActiveMarketRow[];
        coverageShades?: OwnerMarketCoverageShade[];
        error?: string;
      };
      if (!response.ok || !json.ok) {
        setMarkets([]);
        setCoverageShades([]);
        setReadinessAreas([]);
        setListNotice(json.error ?? "Ingest markets could not be loaded.");
        return;
      }
      setMarkets(json.markets ?? []);
      setCoverageShades(json.coverageShades ?? []);
      setListNotice(undefined);
      try {
        const readinessResponse = await fetch("/api/owner/area-readiness", {
          headers: authHeaders(adminKey),
          cache: "no-store",
        });
        const readinessJson = (await readinessResponse.json()) as {
          ok?: boolean;
          areas?: AreaReadinessZip[];
          notice?: string;
          error?: string;
        };
        if (!readinessResponse.ok || !readinessJson.ok) {
          setReadinessAreas([]);
          setReadinessNotice(readinessJson.error ?? "Area readiness could not be loaded.");
        } else {
          setReadinessAreas(readinessJson.areas ?? []);
          setReadinessNotice(readinessJson.notice);
        }
      } catch {
        setReadinessAreas([]);
        setReadinessNotice("Area readiness could not be loaded.");
      }
    } catch {
      setMarkets([]);
      setCoverageShades([]);
      setReadinessAreas([]);
      setListNotice("Ingest markets could not be loaded.");
    } finally {
      setLoadingList(false);
    }
  }, [adminKey]);

  useEffect(() => {
    void loadMarkets();
  }, [loadMarkets]);

  async function loadReach(zip: string) {
    setLoadingReach(true);
    setReachError(undefined);
    try {
      const response = await fetch(`/api/owner/markets/reach?zip=${zip}`, {
        headers: authHeaders(adminKey),
        cache: "no-store",
      });
      const json = (await response.json()) as MarketReachState & {
        ok?: boolean;
        error?: string;
      };
      if (!response.ok || !json.ok) {
        setReach(undefined);
        setReachError(json.error ?? "Nearby stores could not be loaded.");
        return;
      }
      setReach(json);
    } catch {
      setReach(undefined);
      setReachError("Nearby stores could not be loaded.");
    } finally {
      setLoadingReach(false);
    }
  }

  async function handleCheck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setStatus(undefined);
    setTwinNotice(undefined);
    setTwinReview([]);
    setPreview(undefined);
    setChecking(true);
    try {
      const response = await fetch("/api/owner/markets/preview", {
        method: "POST",
        headers: authHeaders(adminKey),
        body: JSON.stringify({ zipCode: zipCode.trim() }),
      });
      const json = (await response.json()) as {
        ok?: boolean;
        error?: string;
        zipCode?: string;
        alreadyActive?: boolean;
        stores?: OwnerMarketStorePreview[];
        warnings?: string[];
        location?: { city?: string; state?: string };
        admission?: { headline?: string; chainTools?: OwnerChainToolLine[] };
        zctaGeometry?: GeoJsonGeometry | null;
      };
      if (!response.ok || !json.ok) {
        setError(json.error ?? "That ZIP could not be checked.");
        return;
      }
      setPreview({
        zipCode: json.zipCode ?? zipCode.trim(),
        city: json.location?.city ?? "",
        state: json.location?.state ?? "",
        alreadyActive: Boolean(json.alreadyActive),
        stores: json.stores ?? [],
        warnings: json.warnings ?? [],
        headline: json.admission?.headline,
        chainTools: json.admission?.chainTools,
        zctaGeometry: json.zctaGeometry ?? null,
      });
    } catch {
      setError("That ZIP could not be checked.");
    } finally {
      setChecking(false);
    }
  }

  async function handleActivate() {
    if (!preview) {
      return;
    }
    setError(undefined);
    setStatus(undefined);
    setActivating(true);
    try {
      const response = await fetch("/api/owner/markets/activate", {
        method: "POST",
        headers: authHeaders(adminKey),
        body: JSON.stringify({ zipCode: preview.zipCode }),
      });
      const json = (await response.json()) as {
        ok?: boolean;
        error?: string;
        alreadyActive?: boolean;
        activatedNow?: boolean;
      };
      if (!response.ok || !json.ok) {
        setError(json.error ?? "That ZIP could not be activated.");
        return;
      }
      setStatus(
        json.activatedNow
          ? `${preview.zipCode} is active. The next ingest run will visit this ZIP.`
          : `${preview.zipCode} is on the ingest list.`,
      );
      setPreview(undefined);
      setZipCode("");
      await loadMarkets();
    } catch {
      setError("That ZIP could not be activated.");
    } finally {
      setActivating(false);
    }
  }

  async function handleLinkTwins() {
    if (!preview) {
      return;
    }
    setError(undefined);
    setTwinNotice(undefined);
    setLinkingTwins(true);
    try {
      const response = await fetch("/api/owner/store-identity/match", {
        method: "POST",
        headers: authHeaders(adminKey),
        body: JSON.stringify({ zipCode: preview.zipCode, apply: true }),
      });
      const json = (await response.json()) as {
        ok?: boolean;
        error?: string;
        aliasesEnsured?: number;
        writeCandidates?: number;
        review?: Array<{
          osmName: string;
          officialName: string;
          chainId: string;
          miles: number;
        }>;
      };
      if (!response.ok || !json.ok) {
        setError(json.error ?? "Same-building pins could not be linked.");
        return;
      }
      setTwinNotice(
        `Linked ${json.aliasesEnsured ?? 0} high-confidence same-building pair(s) as provisional (auto-confirm off). ${json.review?.length ?? 0} leftover pair(s) still need you.`,
      );
      setTwinReview(json.review ?? []);
    } catch {
      setError("Same-building pins could not be linked.");
    } finally {
      setLinkingTwins(false);
    }
  }

  return (
    <section
      aria-labelledby="owner-tab-markets"
      className="panel panel-padding"
      id="owner-panel-markets"
      role="tabpanel"
    >
      <h2>Markets</h2>
      <p className="panel-copy">
        Check first. Invalid ZIPs, failed geocode, and locations outside the
        lower 48 are refused. Check ZIP shows stores inside this ZIP’s shape
        versus grocery pins in the 8-mile shopper circle that sit in other
        ZIPs. Convenience, bakeries, specialty, and independent leftovers are
        omitted (same hide list as shopper Settings). Ranked banners are listed
        first. OSM pins without address tags show as near the ZIP city — not a
        street address. Activating books the ZIP for the next ingest run. ZIP
        23111 is allowed if you type it — it is not a hidden default. Operator
        checklist: <code>docs/owner-zip-intake.md</code> (repo file; shoppers
        never see it).
      </p>
      <p className="panel-copy">{overlayNotice}</p>
      <h3 className="owner-coverage-caption">Area readiness</h3>
      <p className="panel-copy">
        Read-only. Density and radius are the fence this ZIP already uses.
        Store counts are grocery-file pins inside that fence. Same ad as
        anchor comes from the latest same-ad check. Unconfirmed means that
        ZIP was not sampled or the check stopped.
      </p>
      <div className="action-row owner-coverage-search-row">
        <button
          className="secondary-button"
          disabled={queuingSameAd || !adminKey.trim()}
          onClick={() => {
            void (async () => {
              setQueuingSameAd(true);
              setError(undefined);
              try {
                const response = await fetch("/api/owner/same-ad-check", {
                  method: "POST",
                  headers: authHeaders(adminKey),
                });
                const json = (await response.json()) as { ok?: boolean; message?: string; error?: string };
                if (!response.ok || !json.ok) {
                  setError(json.error ?? "The same-ad check could not be queued.");
                  return;
                }
                setStatus(json.message ?? "Queued for the ingest worker.");
              } catch {
                setError("The same-ad check could not be queued.");
              } finally {
                setQueuingSameAd(false);
              }
            })();
          }}
          type="button"
        >
          {queuingSameAd ? "Queuing…" : "Check same ad"}
        </button>
      </div>
      {readinessNotice ? (
        <p className="panel-copy" role="status">
          {readinessNotice}
        </p>
      ) : null}
      {!loadingList && readinessAreas.length === 0 ? (
        <p className="panel-copy">No active ZIPs on the readiness report.</p>
      ) : null}
      {readinessAreas.map((area) => (
        <section key={area.zipCode} aria-label={`${area.zipCode} readiness`}>
          <h3>
            {area.zipCode} · {area.densityClass ?? "density not saved"} · {area.radiusMiles} mi
            {" · "}
            {area.groceryPinCount} grocery-file pins · {area.storeCount} stores rows · {area.cluster}
          </h3>
          <table className="owner-coverage-table">
            <thead>
              <tr>
                <th>Chain</th>
                <th>Grocery pins</th>
                <th>Stores rows</th>
                <th>Adapter</th>
                <th>Fresh price rows</th>
                <th>Same ad as anchor</th>
                <th>Ad group</th>
                <th>Gap</th>
              </tr>
            </thead>
            <tbody>
              {area.chains.map((chain) => (
                <tr key={`${area.zipCode}-${chain.chainId}`}>
                  <td>{chain.displayName}</td>
                  <td>{chain.pinCount}</td>
                  <td>{chain.storeCount}</td>
                  <td>{chain.adapter}</td>
                  <td>{chain.freshPriceRows}</td>
                  <td>{chain.sameAdAsAnchor}</td>
                  <td>{chain.adGroup ?? ""}</td>
                  <td>{chain.gap ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {listNotice ? (
        <p className="panel-copy" role="status">
          {listNotice}
        </p>
      ) : null}
      {error ? (
        <p className="panel-copy" role="alert">
          {error}
        </p>
      ) : null}
      {status ? (
        <p className="panel-copy" role="status">
          {status}
        </p>
      ) : null}

      <form className="owner-coverage-filters" onSubmit={handleCheck}>
        <label className="field" htmlFor="owner-market-zip">
          <span className="field-label">ZIP</span>
          <input
            autoComplete="postal-code"
            id="owner-market-zip"
            inputMode="numeric"
            name="owner-market-zip"
            onChange={(event) => setZipCode(event.target.value)}
            pattern="[0-9]{5}"
            placeholder="23220"
            value={zipCode}
          />
        </label>
        <div className="action-row owner-coverage-search-row">
          <button className="primary-button" disabled={checking} type="submit">
            {checking ? "Checking…" : "Check ZIP"}
          </button>
        </div>
      </form>

      {preview ? (
        <div className="owner-market-preview">
          <p className="panel-copy">
            {preview.headline ??
              `${preview.zipCode} · ${preview.city}, ${preview.state}${preview.alreadyActive ? " · already active" : ""}`}
          </p>
          {preview.warnings.map((warning) => (
            <p className="panel-copy" key={warning}>
              {warning}
            </p>
          ))}
          {preview.chainTools && preview.chainTools.length > 0 ? (
            <>
              <h3 className="owner-coverage-caption">Chain tools we already have</h3>
              <ul className="owner-market-store-list">
                {preview.chainTools.map((tool) => (
                  <li key={tool.chainId}>{formatOwnerChainToolLine(tool)}</li>
                ))}
              </ul>
            </>
          ) : null}
          {preview.stores.some((store) => store.inIngestFence !== false) ? (
            <>
              <h3 className="owner-coverage-caption">Tonight’s ZIP job</h3>
              <ul className="owner-market-store-list">
                {preview.stores
                  .filter((store) => store.inIngestFence !== false)
                  .map((store, index) => (
                    <li key={`ingest-${store.name}-${store.kind}-${index}`}>
                      {formatOwnerMarketPreviewLine(store)}
                      {store.group === "food-only"
                        ? " · food-only"
                        : store.group === "needs-you"
                          ? " · needs you"
                          : ""}
                    </li>
                  ))}
              </ul>
            </>
          ) : null}
          {preview.stores.some((store) => store.inIngestFence === false) ? (
            <>
              <h3 className="owner-coverage-caption">
                Shopper circle, other ZIPs
              </h3>
              <ul className="owner-market-store-list">
                {preview.stores
                  .filter((store) => store.inIngestFence === false)
                  .map((store, index) => (
                    <li key={`neighbor-${store.name}-${store.kind}-${index}`}>
                      {formatOwnerMarketPreviewLine(store)}
                      {store.group === "food-only"
                        ? " · food-only"
                        : store.group === "needs-you"
                          ? " · needs you"
                          : " · other ZIP"}
                    </li>
                  ))}
              </ul>
            </>
          ) : null}
          {preview.alreadyActive ? (
            <p className="panel-copy">This ZIP is already on the ingest list.</p>
          ) : (
            <div className="action-row">
              <button
                className="primary-button"
                disabled={activating}
                onClick={() => void handleActivate()}
                type="button"
              >
                {activating ? "Activating…" : `Activate ${preview.zipCode}`}
              </button>
            </div>
          )}
          <div className="action-row">
            <button
              className="secondary-button"
              disabled={linkingTwins}
              onClick={() => void handleLinkTwins()}
              type="button"
            >
              {linkingTwins ? "Linking…" : "Link obvious twins"}
            </button>
          </div>
          {twinNotice ? (
            <p className="panel-copy" role="status">
              {twinNotice}
            </p>
          ) : null}
          {twinReview.length > 0 ? (
            <ul className="owner-market-store-list">
              {twinReview.map((row) => (
                <li key={`${row.osmName}-${row.officialName}`}>
                  Unsure: {row.osmName} ↔ {row.officialName} ({row.chainId},{" "}
                  {row.miles.toFixed(2)} mi)
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <h3 className="owner-coverage-caption">Active and paused markets</h3>
      <p className="panel-copy">
        Pick a ZIP to see the 8-mile circle and which other ZIPs hold ranked
        stores inside it.
      </p>
      <OwnerMarketCoverageMap
        circle={reach?.circle ?? undefined}
        labelZipCodes={reach?.labelZipCodes}
        shades={reach ? reach.shades : mapShades}
      />
      {loadingReach ? <p className="panel-copy">Loading nearby stores…</p> : null}
      {reachError ? (
        <p className="panel-copy" role="alert">
          {reachError}
        </p>
      ) : null}
      {reach ? (
        <div className="owner-market-reach">
          <p className="panel-copy">{reach.sentence}</p>
          {reach.notice ? <p className="panel-copy">{reach.notice}</p> : null}
          {reach.offZips.map((group) => (
            <details key={group.zipCode}>
              <summary>
                {group.zipCode} · {group.storeCount}{" "}
                {group.storeCount === 1 ? "store" : "stores"}
              </summary>
              <p className="panel-copy">{group.reason}</p>
              {groupReachStoresByChain(group.stores).map((chain) => (
                <section key={`${group.zipCode}-${chain.chainLabel}`}>
                  <h4 className="owner-market-reach-chain">{chain.chainLabel}</h4>
                  <ul className="owner-market-store-list">
                    {chain.stores.map((store) => {
                      const title = reachStoreTitle(store);
                      const idLine = reachStoreIdLine(store);
                      return (
                        <li key={store.storeId}>
                          {title ? <span className="owner-market-reach-name">{title}</span> : null}
                          <span className="owner-market-reach-place">{reachStorePlace(store)}</span>
                          {idLine ? <span className="owner-market-reach-id">{idLine}</span> : null}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </details>
          ))}
        </div>
      ) : null}
      {loadingList ? (
        <p className="panel-copy">Loading markets…</p>
      ) : markets.length === 0 ? (
        <p className="panel-copy">No ingest markets yet.</p>
      ) : (
        <ul className="owner-coverage-list">
          {markets.map((market) => (
            <li className="owner-coverage-row" key={market.zipCode}>
              <p className="owner-coverage-title">
                <button
                  aria-pressed={reach?.zipCode === market.zipCode}
                  className="owner-coverage-banner-button"
                  disabled={loadingReach}
                  onClick={() => void loadReach(market.zipCode)}
                  type="button"
                >
                  {market.zipCode}
                </button>{" "}
                · {market.status} · {market.source}
                {market.densityClass
                  ? ` · ${market.densityClass} ${market.ingestMiles ?? ""} mi`
                  : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
