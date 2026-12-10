import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

// Small and short-lived on purpose. Production connects through the Supabase
// transaction pooler (port 6543), and every warm function instance holds its
// own pool, so the pg default of 10 per instance multiplies fast. Nothing here
// needs a session: no LISTEN/NOTIFY, no session SET, no temp tables, no named
// prepared statements, and the one advisory lock is transaction-scoped.
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
});
export const db = drizzle(pool, { schema });

export * from "./schema";
