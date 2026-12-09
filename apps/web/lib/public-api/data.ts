import { createDb, type DbSql } from "@seap/db";
import { createGate, type Gate } from "./gate";

/*
 * Where the API's data reads go. They have a pool of their own, three connections, and a gate of the same width: the
 * site's pages use another pool, so an API read never takes a connection a page waits for. Every read is a read-only
 * transaction with its own time limit.
 */

export const API_DB_CONNECTIONS = 3;
/** A read asked for by a request. */
export const API_READ_MS = 5_000;
/** The one larger read a day: every institution, once per data version. */
export const API_SNAPSHOT_MS = 30_000;

const g = globalThis as unknown as { __seapApiDataSql?: DbSql; __seapApiGate?: Gate };
export const apiDataDb = (): DbSql => g.__seapApiDataSql ??= createDb(undefined, { max: API_DB_CONNECTIONS }).sql;
/** Three reads at once, twelve more may wait up to two seconds; past that the request is told to come back. */
export const apiGate = (): Gate => g.__seapApiGate ??= createGate(API_DB_CONNECTIONS, 12, 2_000);

/** Runs `read` in a read-only transaction that the database stops after `ms`. */
export function readOnly<T>(sql: DbSql, ms: number, read: (q: DbSql) => Promise<T>): Promise<T> {
  return sql.begin("read only", async (tx) => {
    const q = tx as unknown as DbSql;
    await q.unsafe(`set local statement_timeout = ${Math.round(ms)}`);
    return read(q);
  }) as Promise<T>;
}

/** Which data an answer was read from: the last finished processing run. It changes once a day, after the morning run. */
export interface DataVersion { version: string; updatedAt: string | null }

export async function readDataVersion(sql: DbSql): Promise<DataVersion> {
  const [row] = await sql`select id::text id, completed_at from app.processing_runs where status = 'ready' order by completed_at desc limit 1`;
  if (!row) return { version: "0", updatedAt: null };
  const at = new Date(row.completed_at as string).toISOString();
  return { version: `${at.slice(0, 10).replaceAll("-", "")}-${String(row.id).slice(0, 8)}`, updatedAt: at };
}

export const VERSION_TTL_MS = 30_000;
/** One reading of the version serves every request for half a minute; concurrent requests share the read in flight. */
export function versionReader(read: () => Promise<DataVersion>, now: () => number = Date.now) {
  let last: { at: number; value: Promise<DataVersion> } | null = null;
  return (): Promise<DataVersion> => {
    if (last && now() - last.at < VERSION_TTL_MS) return last.value;
    const value = read();
    const mine = { at: now(), value };
    last = mine;
    value.catch(() => { if (last === mine) last = null; });
    return value;
  };
}
