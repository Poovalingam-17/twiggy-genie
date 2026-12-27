import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import ws from "ws";
import * as schema from "./schema";

neonConfig.webSocketConstructor = ws;

export type Database = NeonDatabase<typeof schema>;

let cachedPool: Pool | null = null;
let cachedDb: Database | null = null;

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

/**
 * Uses Neon's WebSocket-backed Pool driver so interactive `db.transaction()`
 * works for atomic order confirmation consumption on Vercel and in Node scripts.
 * Lazily initialized so `next build` works even before DATABASE_URL is configured.
 */
export function getDb(): Database {
  if (cachedDb) return cachedDb;
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured. Add it to .env.local or Vercel env vars.");
  }
  cachedPool = new Pool({ connectionString });
  cachedPool.on("error", (err: Error) => {
    console.warn("Neon pool idle client error:", err.message);
  });
  cachedDb = drizzle({ client: cachedPool, schema });
  return cachedDb;
}

export async function closeDb(): Promise<void> {
  if (cachedPool) {
    await cachedPool.end();
    cachedPool = null;
    cachedDb = null;
  }
}
