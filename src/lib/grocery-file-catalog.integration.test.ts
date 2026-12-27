import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDbPool, resetDbPoolForTests } from "@/lib/db";
import { fillActiveZipFromGroceryFile } from "@/lib/grocery-file-catalog";
import { OSM_EXTRACT_SOURCE } from "@/lib/osm-grocery-file";

const CENTER = { latitude: 35.22, longitude: -80.84 };
const IDS = [
  "osm-node-881501",
  "osm-node-881502",
  "osm-node-881503",
  "osm-node-881504",
  "osm-node-881505",
  "osm-node-881506",
  "kroger-see-area-test",
  "publix-see-area-test",
];

describe("grocery file catalog fill", () => {
  const originalOverpass = process.env.YUM4LESS_OSM_OVERPASS_DISABLED;

  async function clearRows() {
    const pool = getDbPool();
    await pool.query(
      `delete from store_identity_aliases where store_id = any($1::text[]) or identity_id = any($1::text[])`,
      [IDS],
    );
    await pool.query(`delete from store_identities where id = any($1::text[])`, [IDS]);
    await pool.query(`delete from stores where id = any($1::text[])`, [IDS]);
    await pool.query(
      `delete from osm_grocery_places where osm_id between 881501 and 881506`,
    );
    await pool.query(`delete from active_markets where zip_code = '28202'`);
  }

  beforeEach(async () => {
    process.env.YUM4LESS_OSM_OVERPASS_DISABLED = "1";
    await clearRows();
    const pool = getDbPool();
    await pool.query(
      `
        insert into osm_grocery_places (
          id, osm_type, osm_id, name, kind, city, state, latitude, longitude, shop_tag, source_name, closed_at
        )
        values
          ('osm-node-881501', 'node', 881501, 'Food Lion', 'grocery', 'Charlotte', 'NC', 35.220000, -80.840000, 'supermarket', $1, null),
          ('osm-node-881502', 'node', 881502, 'Corner Bakery', 'specialty', 'Charlotte', 'NC', 35.221000, -80.841000, 'bakery', $1, null),
          ('osm-node-881503', 'node', 881503, 'Food Lion', 'grocery', 'Charlotte', 'NC', 35.222000, -80.842000, 'supermarket', $1, now()),
          ('osm-node-881504', 'node', 881504, 'Food Lion', 'grocery', 'Charlotte', 'NC', 36.500000, -80.840000, 'supermarket', $1, null),
          ('osm-node-881505', 'node', 881505, 'Kroger', 'grocery', 'Charlotte', 'NC', 35.230000, -80.850000, 'supermarket', $1, null),
          ('osm-node-881506', 'node', 881506, 'Publix', 'grocery', 'Charlotte', 'NC', 35.240000, -80.860000, 'supermarket', $1, null)
      `,
      [OSM_EXTRACT_SOURCE],
    );
    await pool.query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude, source_name, source_store_id, last_verified_at
        )
        values
          ('kroger-see-area-test', 'Kroger', 'grocery', 'Charlotte', 'NC', 35.230000, -80.850000, 'kroger-official-api', '01400999', now()),
          ('publix-see-area-test', 'Publix', 'grocery', 'Charlotte', 'NC', 35.240000, -80.860000, 'publix-store-locator', '1234', now())
      `,
    );
  });

  afterEach(async () => {
    await clearRows();
    await resetDbPoolForTests();
    if (originalOverpass === undefined) {
      delete process.env.YUM4LESS_OSM_OVERPASS_DISABLED;
    } else {
      process.env.YUM4LESS_OSM_OVERPASS_DISABLED = originalOverpass;
    }
  });

  it("upserts an open pin inside the fence, skips a bakery and a closed place, and keeps one row for a locator pin", async () => {
    await getDbPool().query(
      `
        insert into active_markets (zip_code, status, source, latitude, longitude)
        values ('28202', 'active', 'ops', 35.22, -80.84)
        on conflict (zip_code) do update set status = 'active'
      `,
    );
    const filled = await fillActiveZipFromGroceryFile({
      zipCode: "28202",
      center: CENTER,
      fence: {
        ingestMiles: 26,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [-80.95, 35.1],
              [-80.7, 35.1],
              [-80.7, 35.35],
              [-80.95, 35.35],
              [-80.95, 35.1],
            ],
          ],
        },
      },
    });

    expect(filled.inserted).toBe(1);
    expect(filled.merged).toBe(2);
    expect(filled.considered).toBe(3);

    const pool = getDbPool();
    const rows = await pool.query<{ id: string; source_name: string | null }>(
      `select id, source_name from stores where id = any($1::text[]) order by id`,
      [IDS],
    );
    const ids = rows.rows.map((row) => row.id);
    expect(ids).toContain("osm-node-881501");
    expect(ids).not.toContain("osm-node-881502");
    expect(ids).not.toContain("osm-node-881503");
    expect(ids).not.toContain("osm-node-881504");
    expect(ids).not.toContain("osm-node-881505");
    expect(ids).not.toContain("osm-node-881506");
    expect(ids).toContain("kroger-see-area-test");
    expect(ids).toContain("publix-see-area-test");
    expect(rows.rows.find((row) => row.id === "osm-node-881501")?.source_name).toBe(
      OSM_EXTRACT_SOURCE,
    );
  });
});
