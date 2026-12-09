import { apiKeyDb, apiKeyStore } from "./keys";
import { API_READ_MS, API_SNAPSHOT_MS, apiDataDb, apiGate, readDataVersion, readOnly, versionReader, type DataVersion } from "./data";
import { endpoints } from "./endpoints";
import type { ApiDeps } from "./http";
import { readInstitutions, snapshotKeeper, type InstitutionSnapshot } from "./institutions";
import { readSignals } from "./signals";

/*
 * The public API wired to the server: the keys' store, the data's version and the reads, each behind the gate. Kept
 * on globalThis so a reloaded module (development) keeps the same pool, snapshot and counters.
 */
const g = globalThis as unknown as { __seapApiServer?: { version: () => Promise<DataVersion>; snapshot: (version: string) => Promise<InstitutionSnapshot> } };
const wired = () => g.__seapApiServer ??= {
  version: versionReader(() => readDataVersion(apiKeyDb())),
  snapshot: snapshotKeeper(() => apiGate().run(() => readOnly(apiDataDb(), API_SNAPSHOT_MS, readInstitutions))),
};

export const apiDeps = (): ApiDeps => ({
  store: apiKeyStore(), version: wired().version, now: () => new Date(),
  // The key and the address are not logged: only what failed.
  log: (error) => console.error("[api]", error instanceof Error ? error.message : String(error)),
});

export const apiEndpoints = endpoints({
  institutions: (version) => wired().snapshot(version),
  signals: (filter, snapshot) => apiGate().run(() => readOnly(apiDataDb(), API_READ_MS, (q) => readSignals(q, filter, snapshot))),
});
