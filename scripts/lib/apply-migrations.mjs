import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const LEDGER_TABLE = "schema_migrations";
const INIT_DIR = join(process.cwd(), "db", "init");

export function parseMigrationVersion(fileName) {
  const match = fileName.match(/^(\d{3})_/);
  if (!match) {
    throw new Error(`Migration filename must start with NNN_: ${fileName}`);
  }
  return match[1];
}

export function listInitMigrationFiles(initDir = INIT_DIR) {
  return readdirSync(initDir)
    .filter((fileName) => fileName.endsWith(".sql"))
    .sort();
}

export function computeMigrationChecksum(filePathOrContent, { isPath = true } = {}) {
  const content = isPath ? readFileSync(filePathOrContent, "utf8") : filePathOrContent;
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function escapeSqlLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function buildLedgerInsertSql(version, fileName, checksum) {
  return `insert into schema_migrations (version, filename, checksum)
values (${escapeSqlLiteral(version)}, ${escapeSqlLiteral(fileName)}, ${escapeSqlLiteral(checksum)})
on conflict (version) do nothing;`;
}

export function readAppliedMigrations(db) {
  if (!db.tableExists(LEDGER_TABLE)) {
    return new Map();
  }

  const rows = db.queryRows(
    "select version, filename, checksum, applied_at from schema_migrations order by version;",
  );
  return new Map(rows.map((row) => [row.version, row]));
}

function isCiStrictChecksum() {
  const ci = process.env.CI?.trim().toLowerCase();
  return ci === "true" || ci === "1" || process.env.GITHUB_ACTIONS === "true";
}

function verifyStoredChecksum(version, storedChecksum, filePath, db) {
  const currentChecksum = computeMigrationChecksum(filePath);
  if (storedChecksum === currentChecksum) {
    return;
  }

  const message = `Migration ${version} checksum mismatch: ledger has ${storedChecksum}, disk has ${currentChecksum}.`;
  if (isCiStrictChecksum() || process.env.YUM4LESS_STRICT_MIGRATION_CHECKSUM === "1") {
    throw new Error(message);
  }

  console.warn(`Warning: ${message}`);
}

function ensureLedgerTable(db, initDir) {
  if (db.tableExists(LEDGER_TABLE)) {
    return false;
  }

  const ledgerFile = "000_schema_migrations.sql";
  const ledgerPath = join(initDir, ledgerFile);
  console.log(`Applying db/init/${ledgerFile} to ${db.databaseName}...`);
  db.applySqlFile(ledgerFile, readFileSync(ledgerPath, "utf8"));
  return true;
}

function recordMigration(db, version, fileName, checksum, mode) {
  db.applySqlContent(buildLedgerInsertSql(version, fileName, checksum));
  if (mode === "backfill") {
    return { kind: "backfilled", version };
  }
  return { kind: "applied", version };
}

export function migrationEffectPresent(version, db) {
  switch (version) {
    case "000":
      return db.tableExists(LEDGER_TABLE);
    case "001":
      return db.tableExists("recipes");
    case "002":
      return Number(db.queryScalar("select count(*) from recipes where source_name = 'yum4less-internal-catalog';")) >= 3;
    case "003":
      return db.tableExists("provider_store_search_snapshots");
    case "004":
      return db.tableExists("provider_product_pricing_snapshots");
    case "005":
      return (
        Number(
          db.queryScalar(
            "select count(*) from information_schema.columns where table_name = 'price_observations' and column_name in ('last_verified_at', 'source_kind', 'valid_through');",
          ),
        ) === 3
      );
    case "006":
      return db.tableExists("analytics_events");
    case "007":
      return db.tableExists("customer_feedback");
    case "008":
      return Number(db.queryScalar("select count(*) from ingredients where id = 'cumin';")) >= 1;
    case "009":
      return (
        db.tableExists("ingredient_aliases") &&
        db.columnExists("recipes", "eligible_for_ranking")
      );
    case "010":
      return db.tableExists("snap_retailer_locations");
    case "011":
      return db.tableExists("provider_search_terms");
    case "012":
      return db.columnExists("provider_search_terms", "notes");
    case "013":
      return (
        db.tableExists("provider_search_terms") &&
        Number(db.queryScalar("select count(*) from provider_search_terms where provider = 'kroger';")) >= 101
      );
    case "015":
      return (
        db.tableExists("stores") &&
        Number(db.queryScalar("select count(*) from stores where id = 'publix-atlee';")) === 0
      );
    case "016":
      return db.tableExists("stores") && Number(countPublixOsmLocatorPairsWithin015Mi(db)) === 0;
    case "017":
      return (
        !db.tableExists("stores") ||
        Number(db.queryScalar("select count(*) from stores where id = 'osm-node-900007';")) === 0
      );
    case "018":
      return Number(countSyntheticOsmFixtureBand(db)) === 0;
    case "019":
      return (
        !db.tableExists("stores") ||
        Number(db.queryScalar("select count(*) from stores where id = 'aldi-23111';")) === 0
      );
    case "020":
      return (
        db.tableExists("provider_search_terms") &&
        Number(countKrogerP2GapTerms(db)) >= 6
      );
    case "021":
      return (
        db.tableExists("store_identities") &&
        db.tableExists("store_identity_aliases")
      );
    case "022":
      // Vacuous no-op when either Kroger member is missing; otherwise require
      // the full seeded cross-link (not merely that an identity id exists).
      return (
        countIdentitySeedMemberStores(db, IDENTITY_SEED_SPECS["022"]) < 2 ||
        identitySeedEffectPresent(db, IDENTITY_SEED_SPECS["022"])
      );
    case "023":
      return (
        countIdentitySeedMemberStores(db, IDENTITY_SEED_SPECS["023"]) < 2 ||
        identitySeedEffectPresent(db, IDENTITY_SEED_SPECS["023"])
      );
    case "024":
      return db.tableExists("ingredient_match_skips") && db.tableExists("ingredient_match_reviews");
    case "025":
      return db.tableExists("active_markets") && db.tableExists("zip_geocode_cache");
    case "026":
      return db.tableExists("chain_registry") && db.tableExists("store_coverage");
    case "027":
      // 030 demotes Lidl after 027 promoted it. Treat either state as 027-applied
      // so docker-style full init does not re-run 027 and undo 030.
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'lidl'
               and (
                 (shopper_ranked = true and settings_selectable = true and rollout_stage = 'ranked')
                 or (shopper_ranked = false and settings_selectable = false and rollout_stage = 'map_context')
               )`,
          ),
        ) === 1
      );
    case "028":
      // 048 parks Walmart after 028 promoted it. Treat either state as 028-applied
      // so docker-style full init does not re-run 028 and undo 048.
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'walmart'
               and (
                 (shopper_ranked = true
                   and settings_selectable = true
                   and promotion_blocked = false
                   and rollout_stage = 'ranked')
                 or (shopper_ranked = false
                   and settings_selectable = false
                   and promotion_blocked = true
                   and weekly_ad_eligible = true
                   and sale_discovery_strategy = 'hybrid'
                   and rollout_stage = 'map_context')
               )`,
          ),
        ) === 1
      );
    case "029":
      return (
        db.columnExists("active_markets", "density_class") &&
        db.columnExists("active_markets", "ingest_miles") &&
        db.tableExists("ingest_jobs") &&
        db.tableExists("weekly_ad_flyer_hashes")
      );
    case "030":
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'lidl'
               and (
                 (shopper_ranked = false and settings_selectable = false and rollout_stage = 'map_context')
                 or (shopper_ranked = true and settings_selectable = true and rollout_stage = 'ranked')
               )`,
          ),
        ) === 1
      );
    case "031":
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'dollar-general'
               and shopper_ranked = true
               and settings_selectable = true
               and rollout_stage = 'ranked'`,
          ),
        ) === 1
      );
    case "032":
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'target'
               and weekly_ad_eligible = true
               and weekly_ad_adapter = 'target-weekly-ad'
               and (
                 (shopper_ranked = false and rollout_stage = 'ingest_only')
                 or (shopper_ranked = true and rollout_stage = 'ranked')
                 or (shopper_ranked = false
                   and settings_selectable = false
                   and promotion_blocked = true
                   and rollout_stage = 'map_context')
               )`,
          ),
        ) === 1
      );
    case "033":
      return db.columnExists("recipes", "cuisine_tags");
    case "034":
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'whole-foods'
               and weekly_ad_eligible = true
               and weekly_ad_adapter = 'whole-foods-weekly-ad'
               and (
                 (shopper_ranked = false and rollout_stage = 'ingest_only')
                 or (shopper_ranked = true and rollout_stage = 'ranked')
               )`,
          ),
        ) === 1
      );
    case "035":
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'whole-foods'
               and shopper_ranked = true
               and settings_selectable = true
               and rollout_stage = 'ranked'`,
          ),
        ) === 1
      );
    case "036":
      // 052 parks Target after 036 promoted it. Treat the parked row as 036-applied
      // so a full init does not re-run 036 and undo 052. Lidl stays ranked.
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where (
               chain_id = 'lidl'
               and shopper_ranked = true
               and settings_selectable = true
               and rollout_stage = 'ranked'
             ) or (
               chain_id = 'target'
               and (
                 (shopper_ranked = true
                   and settings_selectable = true
                   and rollout_stage = 'ranked')
                 or (shopper_ranked = false
                   and settings_selectable = false
                   and promotion_blocked = true
                   and weekly_ad_eligible = true
                   and rollout_stage = 'map_context')
               )
             )`,
          ),
        ) === 2
      );
    case "052":
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'target'
               and shopper_ranked = false
               and settings_selectable = false
               and promotion_blocked = true
               and weekly_ad_eligible = true
               and rollout_stage = 'map_context'`,
          ),
        ) === 1
      );
    case "053":
      return (
        db.columnExists("active_markets", "owner_price_approved") &&
        db.columnExists("weekly_ad_flyer_hashes", "group_key") &&
        db.tableExists("weekly_ad_fetch_caps") &&
        db.tableExists("weekly_ad_group_graduation") &&
        db.tableExists("weekly_ad_group_runs")
      );
    case "054":
      return db.columnExists("stores", "out_of_scope_at");
    case "055":
      return (
        db.tableExists("active_zip_scope_settings") &&
        db.tableExists("active_zip_scope_guard_events")
      );
    case "056":
      return (
        db.tableExists("chain_registry") &&
        db.tableExists("weekly_ad_group_graduation") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'walmart'
               and shopper_ranked = true
               and settings_selectable = true
               and promotion_blocked = false
               and weekly_ad_eligible = true
               and sale_discovery_strategy = 'hybrid'
               and rollout_stage = 'ranked'`,
          ),
        ) === 1 &&
        Number(
          db.queryScalar(
            `select count(*) from weekly_ad_group_graduation
             where chain = 'walmart' and group_key = 'anchor'`,
          ),
        ) === 1
      );
    case "057":
      return (
        db.columnExists("same_ad_settings", "sample_per_run") &&
        db.columnExists("same_ad_settings", "page_retry_limit") &&
        db.columnExists("same_ad_settings", "page_retry_budget_ms")
      );
    case "058":
      return db.columnExists("same_ad_settings", "rotation_started_on");
    case "059":
      return (
        db.tableExists("runtime_timeout_settings") &&
        Number(
          db.queryScalar(
            `select count(*) from runtime_timeout_settings where id = 'default'`,
          ),
        ) === 1
      );
    case "060":
      return (
        db.tableExists("runtime_timeout_settings") &&
        Number(
          db.queryScalar(
            `select shopper_statement_timeout_ms from runtime_timeout_settings where id = 'default'`,
          ),
        ) >= 12000
      );
    case "037":
      // Table columns alone are not enough: a failed view rebuild can leave
      // address_line on stores while store_coverage still omits it.
      return (
        db.columnExists("stores", "address_line") &&
        db.columnExists("stores", "postal_code") &&
        db.columnExists("store_coverage", "address_line") &&
        db.columnExists("store_coverage", "postal_code")
      );
    case "038":
      return (
        db.tableExists("customer_feedback") &&
        Number(
          db.queryScalar(
            `select count(*) from pg_constraint
             where conname = 'customer_feedback_issue_type_check'
               and pg_get_constraintdef(oid) like '%missing_store%'`,
          ),
        ) === 1
      );
    case "039":
      return (
        db.tableExists("morning_reports") &&
        db.tableExists("morning_external_checks") &&
        db.tableExists("morning_zip_adds")
      );
    case "040":
      return (
        db.columnExists("zip_geocode_cache", "touching_zips") &&
        db.columnExists("zip_geocode_cache", "touching_zips_fetched_at")
      );
    case "041":
      return (
        db.columnExists("zip_geocode_cache", "touching_zips") &&
        Number(
          db.queryScalar(
            `select count(*) from zip_geocode_cache
             where touching_zips is not null
               and cardinality(touching_zips) = 0`,
          ),
        ) === 0
      );
    case "042":
      return (
        db.columnExists("price_observations", "valid_from") &&
        db.columnExists("weekly_ad_flyer_hashes", "raw_card_count")
      );
    case "043":
      return db.columnExists("weekly_ad_flyer_hashes", "price_miss_reason");
    case "044":
      return db.columnExists("morning_reports", "coverage_baseline");
    case "045":
      return db.tableExists("weekly_ad_run_stats");
    case "046":
      return db.tableExists("area_interest");
    case "047":
      return db.tableExists("osm_grocery_places");
    case "048":
      // 056 unparks Walmart after 048 parked it. Treat either state as 048-applied
      // so a full init does not re-run 048 and park Walmart again.
      return (
        db.tableExists("chain_registry") &&
        Number(
          db.queryScalar(
            `select count(*) from chain_registry
             where chain_id = 'walmart'
               and weekly_ad_eligible = true
               and sale_discovery_strategy = 'hybrid'
               and (
                 (shopper_ranked = false
                   and settings_selectable = false
                   and promotion_blocked = true
                   and rollout_stage = 'map_context')
                 or (shopper_ranked = true
                   and settings_selectable = true
                   and promotion_blocked = false
                   and rollout_stage = 'ranked')
               )`,
          ),
        ) === 1
      );
    case "049":
      return (
        db.columnExists("chain_registry", "priced_good_nights") &&
        db.columnExists("chain_registry", "price_graduated")
      );
    case "050":
      return db.tableExists("same_ad_checks") && db.tableExists("same_ad_runs");
    case "051":
      return (
        db.tableExists("same_ad_settings") &&
        Number(
          db.queryScalar(
            `select count(*) from same_ad_settings where id = 'default'`,
          ),
        ) === 1
      );
    default:
      return false;
  }
}

/** @typedef {{
 *   version: string;
 *   identityId: string;
 *   canonicalStoreId: string;
 *   aliasStoreId: string;
 *   memberStoreIds: [string, string];
 * }} IdentitySeedSpec */

/** @type {Record<string, IdentitySeedSpec>} */
export const IDENTITY_SEED_SPECS = {
  "022": {
    version: "022",
    identityId: "kroger-02900529",
    canonicalStoreId: "kroger-02900529",
    aliasStoreId: "kroger-mechanicsville",
    memberStoreIds: ["kroger-02900529", "kroger-mechanicsville"],
  },
  "023": {
    version: "023",
    identityId: "aldi-mechanicsville",
    canonicalStoreId: "aldi-mechanicsville",
    aliasStoreId: "osm-node-6531578976",
    memberStoreIds: ["aldi-mechanicsville", "osm-node-6531578976"],
  },
};

export function countIdentitySeedMemberStores(db, spec) {
  if (!db.tableExists("stores")) {
    return 0;
  }
  const [leftId, rightId] = spec.memberStoreIds;
  return Number(
    db.queryScalar(
      `select count(*) from stores where id in ('${leftId}', '${rightId}')`,
    ),
  );
}

/**
 * True only when the seeded twin link is fully present: one identity with
 * matching canonical id, exactly two confirmed seeded aliases, correct roles.
 */
export function identitySeedEffectPresent(db, spec) {
  if (!db.tableExists("store_identities") || !db.tableExists("store_identity_aliases")) {
    return false;
  }

  const identityCount = Number(
    db.queryScalar(
      `select count(*) from store_identities
       where id = '${spec.identityId}'
         and canonical_store_id = '${spec.canonicalStoreId}'`,
    ),
  );
  if (identityCount !== 1) {
    return false;
  }

  const aliasTotal = Number(
    db.queryScalar(
      `select count(*) from store_identity_aliases
       where identity_id = '${spec.identityId}'`,
    ),
  );
  if (aliasTotal !== 2) {
    return false;
  }

  const canonicalAliasCount = Number(
    db.queryScalar(
      `select count(*) from store_identity_aliases
       where identity_id = '${spec.identityId}'
         and store_id = '${spec.canonicalStoreId}'
         and member_role = 'canonical'
         and link_status = 'confirmed'
         and match_method = 'seeded'`,
    ),
  );
  if (canonicalAliasCount !== 1) {
    return false;
  }

  const twinAliasCount = Number(
    db.queryScalar(
      `select count(*) from store_identity_aliases
       where identity_id = '${spec.identityId}'
         and store_id = '${spec.aliasStoreId}'
         and member_role = 'alias'
         and link_status = 'confirmed'
         and match_method = 'seeded'`,
    ),
  );
  return twinAliasCount === 1;
}

/**
 * Fail-closed after applying 022/023: if both member stores exist, the seed
 * must have produced the full structural effect. Vacuous (members < 2) is OK.
 */
export function assertIdentitySeedEffectAfterApply(version, db) {
  const spec = IDENTITY_SEED_SPECS[version];
  if (!spec) {
    return;
  }
  if (countIdentitySeedMemberStores(db, spec) < 2) {
    return;
  }
  if (identitySeedEffectPresent(db, spec)) {
    return;
  }
  throw new Error(
    `Migration ${version} applied but identity seed effect is incomplete: ` +
      `expected identity ${spec.identityId} (canonical=${spec.canonicalStoreId}) ` +
      `with exactly two confirmed seeded aliases ` +
      `(${spec.canonicalStoreId} canonical + ${spec.aliasStoreId} alias). ` +
      `Refusing to record ledger success.`,
  );
}

function countKrogerP2GapTerms(db) {
  return db.queryScalar(
    `select count(*) from provider_search_terms
     where provider = 'kroger'
       and priority = 2
       and ingredient_id in (
         'chickpeas',
         'dried-oregano',
         'cornstarch',
         'jalapeno',
         'shredded-cheese-blend',
         'bread-loaf'
       )`,
  );
}

function countSyntheticOsmFixtureBand(db) {
  if (!db.tableExists("stores")) {
    return 0;
  }

  return db.queryScalar(
    `select count(*) from stores
     where id ~ '^osm-(node|way)-90000[0-9]+$'
        or id like 'fixture-osm-%'
        or source_name = 'yum4less-map-fixture'
        or (
          id ~ '^osm-(node|way)-[0-9]+$'
          and id !~ '^osm-(node|way)-90000[0-9]+$'
          and (source_name like '%-weekly-ad-scrape' or source_name is null)
        )`,
  );
}

function countPublixOsmLocatorPairsWithin015Mi(db) {
  return db.queryScalar(
    `with locator_stores as (
       select id, latitude, longitude
       from stores
       where source_name = 'publix-store-locator'
     ),
     osm_duplicates as (
       select
         osm.id as osm_store_id,
         locator.id as locator_store_id,
         (
           3958.8 * acos(
             least(
               1.0,
               greatest(
                 -1.0,
                 cos(radians(osm.latitude)) * cos(radians(locator.latitude))
                   * cos(radians(locator.longitude) - radians(osm.longitude))
                   + sin(radians(osm.latitude)) * sin(radians(locator.latitude))
               )
             )
           )
         ) as distance_miles
       from stores osm
       cross join locator_stores locator
       where osm.id like 'osm-%'
         and lower(osm.name) like '%publix%'
     )
     select count(*)
     from (
       select distinct on (osm_store_id)
         osm_store_id,
         locator_store_id
       from osm_duplicates
       where distance_miles <= 0.15
       order by osm_store_id, distance_miles
     ) pairs`,
  );
}

export function applyPendingMigrations(db, options = {}) {
  const initDir = options.initDir ?? INIT_DIR;
  const stopAfterVersion = options.stopAfterVersion;
  const files = listInitMigrationFiles(initDir);
  const ledgerBootstrapped = ensureLedgerTable(db, initDir);
  const appliedLedger = readAppliedMigrations(db);

  const summary = {
    ledgerBootstrapped,
    skipped: [],
    backfilled: [],
    applied: [],
  };

  for (const fileName of files) {
    const version = parseMigrationVersion(fileName);
    if (stopAfterVersion && version > stopAfterVersion) {
      break;
    }
    const filePath = join(initDir, fileName);
    const checksum = computeMigrationChecksum(filePath);
    const existing = appliedLedger.get(version);

    if (existing) {
      verifyStoredChecksum(version, existing.checksum, filePath, db);
      summary.skipped.push(version);
      continue;
    }

    if (migrationEffectPresent(version, db)) {
      const result = recordMigration(db, version, fileName, checksum, "backfill");
      summary.backfilled.push(result.version);
      appliedLedger.set(version, { version, filename: fileName, checksum });
      continue;
    }

    console.log(`Applying db/init/${fileName} to ${db.databaseName}...`);
    db.applySqlFile(fileName, readFileSync(filePath, "utf8"));
    // Fail closed for identity seeds: never ledger-success when both members
    // exist but the seeded cross-link is still missing after apply.
    assertIdentitySeedEffectAfterApply(version, db);
    const result = recordMigration(db, version, fileName, checksum, "apply");
    summary.applied.push(result.version);
    appliedLedger.set(version, { version, filename: fileName, checksum });
  }

  return summary;
}

export function assertNoResidualCollocatedCatalogTwins(db) {
  if (!db.tableExists("stores")) {
    return;
  }

  const collocatedCatalogTwins = db.queryScalar(
    `
    with catalog as (
      select
        id,
        latitude::float8 as lat,
        longitude::float8 as lng,
        case
          when id like 'aldi-%' then 'aldi'
          when id like 'publix-%' then 'publix'
          when id like 'food-lion-%' then 'food-lion'
          when id like 'lidl-%' then 'lidl'
          else null
        end as chain
      from stores
      where id not like 'osm-%'
        and id not like 'fixture-osm-%'
        and id not like 'snap-%'
        and id not like 'kroger-%'
        and coalesce(source_name, '') not in (
          'openstreetmap-overpass',
          'yum4less-map-fixture',
          'usda-snap-retailer-locator'
        )
    ),
    pairs as (
      select a.id as left_id, b.id as right_id
      from catalog a
      join catalog b
        on a.chain is not null
       and a.chain = b.chain
       and a.id < b.id
       and (
         3959 * 2 * asin(sqrt(
           power(sin(radians(b.lat - a.lat) / 2), 2) +
           cos(radians(a.lat)) * cos(radians(b.lat)) *
           power(sin(radians(b.lng - a.lng) / 2), 2)
         ))
       ) < 0.05
    )
    select count(*) from pairs
    `,
  );

  if (Number(collocatedCatalogTwins) > 0) {
    throw new Error(
      `Residual same-chain collocated catalog twins within 0.05 mi after migrations: count=${collocatedCatalogTwins}. Apply/verify 019 and ingest prefer-colocate before tests.`,
    );
  }
}

export function createPostgresMigrationDb(databaseName, helpers) {
  return {
    databaseName,
    tableExists: (tableName) => helpers.tableExists(tableName, databaseName),
    columnExists: (tableName, columnName) =>
      helpers.columnExists(tableName, columnName, databaseName),
    queryScalar: (sql) => helpers.psqlQueryScalar(databaseName, sql),
    queryRows: (sql) => helpers.psqlQueryRows(databaseName, sql),
    applySqlContent: (sql) => helpers.psqlApplySqlContent(databaseName, sql),
    applySqlFile: (_fileName, sql) => helpers.psqlApplySqlContent(databaseName, sql),
  };
}
