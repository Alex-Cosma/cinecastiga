import type { DbSql } from "@seap/db";
import { countyName } from "../counties";
import { cleanName } from "../format";
import { SITE_ORIGIN } from "../site";
import geoRef from "../reference/uat-geo.json" with { type: "json" };
import populationRef from "../reference/population-rpl2021.json" with { type: "json" };
import institutionsRef from "../reference/local-institutions-2026.json" with { type: "json" };
import schoolsRef from "../reference/schools-me-2025.json" with { type: "json" };
import hospitalsRef from "../reference/hospitals-cnas-2025.json" with { type: "json" };
import { API_SIGNAL_CODES } from "./signal-types";

/*
 * The institutions the API gives: every buyer with a profile, read once per data version and then kept in memory
 * (about 19.500 rows with their yearly totals), so a request for institutions never reaches the database. The
 * locality comes only from lists that place an institution by its CUI, the ones /harta uses: the town hall's own
 * UAT, the hospitals (CNAS), the schools (Ministry of Education) and the town halls' institutions and companies
 * (Ministry of Finance). Nothing is placed by its name.
 */

export type InstitutionKind = "town_hall" | "hospital" | "school" | "local_institution" | "local_company" | "other";
export interface ApiLocality { siruta: number; name: string }
/*
 * An institution's sums hold every contract once, at its whole value, whoever and however many its winners
 * (`totals.contracts.value_ron`, `years[].contracts_value_ron`, inside `totals.value_ron`), and `totals.contracts.count`
 * counts contracts. Nothing here is a winner's estimated part, so the change of 15 December 2026 (a firm's own totals
 * at the contracts' whole value) moves no field of the API: it gives no firm totals and no lists of contracts.
 */
export interface ApiYear { year: number; contracts_value_ron: number; direct_acquisitions_value_ron: number; direct_acquisitions_count: number }
export interface ApiInstitution {
  id: string;
  cui: string | null;
  name: string;
  county: string | null;
  locality: ApiLocality | null;
  kind: InstitutionKind;
  first_activity: string | null;
  last_activity: string | null;
  totals: { value_ron: number; contracts: { count: number; value_ron: number }; direct_acquisitions: { count: number; value_ron: number } };
  years: ApiYear[];
  risk_score: number | null;
  signals_count: number;
  signal_types: string[];
  url: string;
}

type GeoUat = [siruta: number, name: string, county: string, kind: string];
const GEO = (geoRef as unknown as { uats: GeoUat[] }).uats;
const POPULATION = new Map((populationRef as unknown as { units: { siruta: number; population: number }[] }).units.map((u) => [u.siruta, u.population]));
/** A locality's name as the site writes it. Bucharest as a whole has no outline on the map, so it is added here. */
const LOCALITY_NAME = new Map<number, string>([...GEO.map((u) => [u[0], u[1]] as [number, string]), [179132, "București"]]);
export const localityOf = (siruta: number | null | undefined): ApiLocality | null => {
  const name = siruta == null ? undefined : LOCALITY_NAME.get(siruta);
  return name ? { siruta: siruta!, name } : null;
};

export interface ApiLocalityRow { siruta: number; name: string; kind: string; county: string; population: number | null }
/** Every UAT of the map, with its county as the site names it and the 2021 census population. */
export const LOCALITIES: readonly ApiLocalityRow[] = GEO.map(([siruta, name, county, kind]) => ({
  siruta, name, kind, county: countyName(county.replaceAll("-", " ")), population: POPULATION.get(siruta) ?? null,
})).sort((a, b) => a.siruta - b.siruta);

interface RefInstitution { cui: string; parent: string }
interface RefHospital { siruta: number | null; cuis: string[] }
type RefSchool = [code: string, name: string, county: string, siruta: number, pupils: number, cuis: string[]];

export interface InstitutionSnapshot {
  list: ApiInstitution[];
  byCui: Map<string, ApiInstitution>;
  byId: Map<string, ApiInstitution>;
}

interface ProfileRow { id: string; cui: string | null; name: string | null; county: string | null; uat_siruta: number | null; n_contracts: number; n_das: number;
  total: number | null; first_activity: string | null; last_activity: string | null; score: number | null; n_flags: number | null; flags: string[] | null }
interface YearRow { id: string; y: string; src: string; v: number | null; n: number | null }

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Builds the snapshot from the profile rows and the yearly rows. Pure: the lists that place institutions are static. */
export function buildInstitutions(profiles: readonly ProfileRow[], years: readonly YearRow[]): InstitutionSnapshot {
  const yearsOf = new Map<string, Map<number, ApiYear>>();
  for (const r of years) {
    const year = Number(r.y);
    if (!Number.isInteger(year)) continue;
    const mine = yearsOf.get(r.id) ?? new Map<number, ApiYear>();
    const y = mine.get(year) ?? { year, contracts_value_ron: 0, direct_acquisitions_value_ron: 0, direct_acquisitions_count: 0 };
    if (r.src === "contracts") y.contracts_value_ron = round2(y.contracts_value_ron + Number(r.v ?? 0));
    else if (r.src === "da") { y.direct_acquisitions_value_ron = round2(y.direct_acquisitions_value_ron + Number(r.v ?? 0)); y.direct_acquisitions_count += Number(r.n ?? 0); }
    mine.set(year, y);
    yearsOf.set(r.id, mine);
  }
  const list = profiles.map((p): ApiInstitution => {
    const mine = [...(yearsOf.get(p.id)?.values() ?? [])].sort((a, b) => a.year - b.year);
    const sum = (key: "contracts_value_ron" | "direct_acquisitions_value_ron") => round2(mine.reduce((n, y) => n + y[key], 0));
    return {
      id: p.id, cui: p.cui, name: cleanName(p.name), county: p.county ? countyName(p.county) : null,
      locality: localityOf(p.uat_siruta), kind: p.uat_siruta != null ? "town_hall" : "other",
      first_activity: p.first_activity, last_activity: p.last_activity,
      totals: { value_ron: round2(Number(p.total ?? 0)), contracts: { count: Number(p.n_contracts), value_ron: sum("contracts_value_ron") },
        direct_acquisitions: { count: Number(p.n_das), value_ron: sum("direct_acquisitions_value_ron") } },
      years: mine,
      risk_score: p.score == null ? null : Number(p.score),
      signals_count: Number(p.n_flags ?? 0),
      signal_types: (p.flags ?? []).filter((code) => API_SIGNAL_CODES.has(code)),
      url: `${SITE_ORIGIN}/entitati/${p.id}`,
    };
  }).sort((a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const byCui = new Map<string, ApiInstitution>(), byId = new Map<string, ApiInstitution>();
  for (const i of list) { byId.set(i.id, i); if (i.cui) byCui.set(i.cui, i); }

  // Placed by CUI, the most specific list first: a town hall stays a town hall, a hospital is not also „an institution”.
  const place = (cui: string, kind: InstitutionKind, siruta: number | null | undefined) => {
    const i = byCui.get(cui);
    if (!i || i.kind !== "other") return;
    i.kind = kind;
    i.locality = localityOf(siruta) ?? i.locality;
  };
  for (const h of (hospitalsRef as unknown as { hospitals: RefHospital[] }).hospitals) for (const cui of h.cuis) place(cui, "hospital", h.siruta);
  for (const s of (schoolsRef as unknown as { schools: RefSchool[] }).schools) for (const cui of s[5]) place(cui, "school", s[3]);
  const local = institutionsRef as unknown as { institutions: RefInstitution[]; companies: RefInstitution[] };
  const parentPlace = (parent: string) => { const p = byCui.get(parent); return p?.kind === "town_hall" ? p.locality?.siruta : null; };
  for (const x of local.institutions) place(x.cui, "local_institution", parentPlace(x.parent));
  for (const x of local.companies) place(x.cui, "local_company", parentPlace(x.parent));
  return { list, byCui, byId };
}

/** Reads every institution with a profile. One larger read per data version; the yearly table has no index, so it is read whole for the role. */
export async function readInstitutions(q: DbSql): Promise<InstitutionSnapshot> {
  const profiles = await q`
    select p.entity_id::text id, case when e.cui_valid then e.cui_canonical end cui, p.name_display name, p.county, p.uat_siruta,
      p.n_contracts, p.n_das, p.total_ron_split::float8 total, left(p.first_activity, 10) first_activity, left(p.last_activity, 10) last_activity,
      f.score, f.n_flags, f.flags
    from marts.entity_profile p
    join core.entities e on e.id = p.entity_id
    left join marts.entity_flags f on f.entity_id = p.entity_id and f.role = 'authority'
    where p.role = 'authority'` as unknown as ProfileRow[];
  const years = await q`select eid::text id, y, src, v::float8 v, n::int n from marts.agg_entity_year where role = 'authority'` as unknown as YearRow[];
  return buildInstitutions(profiles, years);
}

/** The snapshot of one data version, read once: every caller of the same version shares the read, a failed one is tried again. */
export function snapshotKeeper(read: () => Promise<InstitutionSnapshot>) {
  let kept: { version: string; value: Promise<InstitutionSnapshot> } | null = null;
  return (version: string): Promise<InstitutionSnapshot> => {
    if (kept?.version === version) return kept.value;
    const value = read();
    const mine = { version, value };
    kept = mine;
    value.catch(() => { if (kept === mine) kept = null; });
    return value;
  };
}

export interface InstitutionFilter { counties: readonly string[]; locality: number | null; cursor: string | null; limit: number }
const after = (id: string, cursor: string) => id.length > cursor.length || (id.length === cursor.length && id > cursor);

/** One page of institutions, in the order of their ids. `total`: how many pass the filters in all. */
export function institutionsPage(snapshot: InstitutionSnapshot, f: InstitutionFilter): { total: number; data: ApiInstitution[]; next_cursor: string | null } {
  const counties = new Set(f.counties);
  const matching = snapshot.list.filter((i) => (!counties.size || (i.county !== null && counties.has(i.county))) && (f.locality === null || i.locality?.siruta === f.locality));
  const start = f.cursor === null ? 0 : matching.findIndex((i) => after(i.id, f.cursor!));
  const data = start < 0 ? [] : matching.slice(start, start + f.limit);
  const more = start >= 0 && start + f.limit < matching.length;
  return { total: matching.length, data, next_cursor: more ? data.at(-1)!.id : null };
}
