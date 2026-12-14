import {
  containerHealthStatus,
  dockerAvailable,
  isExternalPostgresMode,
  runNpmScript,
  waitUntilPostgresAcceptsMigrations,
} from "./lib/spawn-safe.mjs";
import { applySchemaMigrations } from "./lib/db-migrations.mjs";

async function main() {
  const databaseUrl =
    process.env.DATABASE_URL?.trim() ||
    "postgresql://postgres:postgres@localhost:5433/yum4less_dev";
  const databaseName =
    new URL(databaseUrl).pathname.replace(/^\//, "") || "yum4less_dev";

  if (isExternalPostgresMode()) {
    waitUntilPostgresAcceptsMigrations();
  } else {
    if (!dockerAvailable()) {
      throw new Error(
        "Docker is required. Start Docker Desktop and rerun `npm run db:migrate`, " +
          "or set YUM4LESS_EXTERNAL_POSTGRES=1 for TCP-only migrate.",
      );
    }

    if (containerHealthStatus() !== "healthy") {
      runNpmScript("db:up");
    }
    waitUntilPostgresAcceptsMigrations();
  }

  const summary = applySchemaMigrations(databaseName);
  console.log(`Applied pending migrations on ${databaseName}:`, summary);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
