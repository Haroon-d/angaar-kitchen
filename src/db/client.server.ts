import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required for the PostgreSQL database client.");
}

if (process.env.NODE_ENV !== "production" && process.env.DATABASE_ALLOW_LIVE_DEV !== "true") {
  try {
    const databaseUrl = new URL(connectionString);
    const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\//, ""));
    if (databaseName === "angaar_kitchen") {
      throw new Error(
        "Local development is blocked from connecting to angaar_kitchen. Use an isolated database, or set DATABASE_ALLOW_LIVE_DEV=true for an explicitly approved session.",
      );
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("Local development is blocked")) throw error;
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
  }
}

const globalForDb = globalThis as typeof globalThis & {
  __angaarPgPool?: Pool;
  __angaarPgPoolErrorHandlerAttached?: boolean;
};

function shouldUseSsl(url: string) {
  if (process.env.DATABASE_SSL === "true") return true;
  if (process.env.DATABASE_SSL === "false") return false;

  try {
    return new URL(url).searchParams.get("sslmode") === "require";
  } catch {
    return false;
  }
}

function poolMax() {
  const value = Number.parseInt(process.env.DATABASE_POOL_MAX ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : 10;
}

export const pgPool =
  globalForDb.__angaarPgPool ??
  new Pool({
    connectionString,
    max: poolMax(),
    ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : undefined,
  });

if (!globalForDb.__angaarPgPoolErrorHandlerAttached) {
  pgPool.on("error", (error) => {
    console.warn("PostgreSQL idle connection error:", error.message);
  });
  globalForDb.__angaarPgPoolErrorHandlerAttached = true;
}

if (process.env.NODE_ENV !== "production") {
  globalForDb.__angaarPgPool = pgPool;
}

export const db = drizzle(pgPool, { schema });
