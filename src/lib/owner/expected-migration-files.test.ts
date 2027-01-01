import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXPECTED_MIGRATION_FILENAMES } from "@/lib/owner/expected-migration-files";

describe("expected migration files", () => {
  it("matches every db/init sql file", () => {
    const onDisk = readdirSync(join(process.cwd(), "db/init"))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    expect([...EXPECTED_MIGRATION_FILENAMES]).toEqual(onDisk);
  });

  it("lists every db/init migration in the README", () => {
    const readme = readFileSync(join(process.cwd(), "README.md"), "utf8");
    const onDisk = readdirSync(join(process.cwd(), "db/init"))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    const lastId = onDisk.at(-1)?.slice(0, 3);
    expect(lastId).toBeTruthy();
    expect(readme).toContain(`Live ledger is **000–013, 015–${lastId}**`);
    const listed = new Set<string>();
    for (const match of readme.matchAll(/(\d{3})–(\d{3})/g)) {
      const start = Number(match[1]);
      const end = Number(match[2]);
      for (let id = start; id <= end; id += 1) {
        listed.add(String(id).padStart(3, "0"));
      }
    }
    for (const filename of onDisk) {
      expect(listed.has(filename.slice(0, 3))).toBe(true);
    }
  });
});
