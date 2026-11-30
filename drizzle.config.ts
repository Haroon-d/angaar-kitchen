import { defineConfig } from "drizzle-kit";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error(
    "DATABASE_URL must be set explicitly before using Drizzle. Refusing to fall back to a local database target.",
  );
}

let databaseName: string;
try {
  const parsedUrl = new URL(databaseUrl);
  databaseName = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ""));
} catch {
  throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
}

if (
  databaseName === "angaar_kitchen" &&
  process.env.DATABASE_MIGRATION_TARGET_CONFIRMATION !== databaseName
) {
  throw new Error(
    "Drizzle operations against angaar_kitchen are blocked by default. Use an isolated database; an explicitly reviewed production operation must set DATABASE_MIGRATION_TARGET_CONFIRMATION=angaar_kitchen.",
  );
}

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  dialect: "postgresql",
  dbCredentials: {
    url: databaseUrl,
  },
  strict: true,
  verbose: true,
});
