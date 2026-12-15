import { createDb, type DbSql } from "@seap/db";
import { COUNTIES } from "./counties";
import { domainName } from "./cpv-aliases";
import { COUNTY_POPULATION, PER_CAPITA_SOURCE, martsCounty, readPerCapitaPopulations } from "./ask/per-capita";
import { priceFactorSql } from "./price-index";
import catalog from "./reference/population-rpl2021.json" with { type: "json" };
import geo from "./reference/uat-geo.json" with { type: "json" };
import {
  areaOf, counted, countyKey, lei, MapError, mapMetric, perCapita, rowSelected, rowsAtBasePrices, sumByInstitution, withSubValue,
  type MapArea, type MapCounts, type MapInstitution, type MapKind, type MapOptions, type MapResponse, type MapRow, type MapSelection, type MapUatResponse,
} from "./map-capita-shared";
import { BEDS_SOURCE, countyHospitals, hospitalCounties, hospitalNames, loadHospitals, type HospitalData, type ReadRows } from "./map-hospitals";
import { INSTITUTIONS_SOURCE, localInstitutions } from "./map-institutions";
import { countySchools, loadSchools, PUPILS_SOURCE, schoolCounties, schoolNames, type SchoolData } from "./map-schools";

/*
 * /harta's data (owner, 6 November 2026): the value contracted per inhabitant of the local administrations, by county
 * and by UAT. The rows come from marts.agg_authority_cpv_year (packages/db map-rollup.ts), the institutions and their
 * population from the strict per-inhabitant list (lib/ask/per-capita.ts), the UATs from the ANCPI geometry's index
 * (lib/reference/uat-geo.json, scripts/map/build-map-geo.mjs). The kind's rows are read once per build and summed in
 * memory for every selection, so a click on a filter costs no query.
 */

const g = globalThis as unknown as { __seapSql?: DbSql };
function db(): DbSql {
  if (!g.__seapSql) g.__seapSql = createDb().sql;
  return g.__seapSql;
}

/** County key → display name (diacritics) and marts spelling ("Bistrita-Nasaud"), for the 42 counties. */
const COUNTY_BY_KEY = new Map(COUNTIES.map((name) => [countyKey(name), { name, marts: martsCounty(name) ?? name }]));
/** SIRUTA → resident population (INS RPL 2021). */
const UNIT_POPULATION = new Map((catalog.units as { siruta: number; population: number }[]).map((u) => [u.siruta, u.population]));
/** The UATs of the geometry: SIRUTA → name, county key, kind ("comună", "oraș", "municipiu", "sector"). */
const UATS = (geo.uats as [number, string, string, string][]).map(([siruta, name, county, kind]) => ({ siruta, name, county, kind }));
const UATS_BY_COUNTY = new Map<string, typeof UATS>();
for (const u of UATS) UATS_BY_COUNTY.set(u.county, [...(UATS_BY_COUNTY.get(u.county) ?? []), u]);
/** București as a whole (Primăria Municipiului București): no shape of its own, the six sectors are. */
export const BUCHAREST_SIRUTA = 179132;

interface KindData {
  institutions: MapInstitution[];
  rows: MapRow[];
  source: "rollup" | "live";
  councils: ReadonlySet<string>;
  /** How many the kind holds (UX audit Z4-30): administrations, and their institutions and companies (by CUI). */
  counts?: { admins: number; institutions: number; companies: number };
}

const CACHE_MS = 600_000;
let cached: { marker: string; at: number; data: Promise<KindData> } | null = null;
let cachedHospitals: { marker: string; at: number; data: Promise<HospitalData> } | null = null;
let cachedSchools: { marker: string; at: number; data: Promise<SchoolData> } | null = null;

/**
 * The build the rows belong to: the table's own file (a new one each night) and the profiles' (the list of
 * administrations follows them); empty parts while a table is missing. The rollup is used only when its comment names
 * today's agg_cpv_year, as Întreabă's map probes agg_map_year.
 */
async function buildMarker(sql: DbSql): Promise<{ marker: string; ready: boolean }> {
  const [row] = (await sql`
    select coalesce((select c.oid::text || '.' || c.relfilenode::text from pg_class c where c.oid = to_regclass('marts.agg_authority_cpv_year')), '')
             || '/' || coalesce((select c.relfilenode::text from pg_class c where c.oid = to_regclass('marts.entity_profile')), '') marker,
           coalesce(obj_description(to_regclass('marts.agg_authority_cpv_year'), 'pg_class') = 'agg_cpv_year ' || to_regclass('marts.agg_cpv_year')::oid::text, false) ready
  `) as unknown as { marker: string; ready: boolean }[];
  return { marker: String(row?.marker ?? ""), ready: Boolean(row?.ready) };
}

/** A set of institutions' rows, grouped by year, channel and division (every kind reads them the same way). */
const readRows: ReadRows = async (sql, list, ready) => {
  const ids = sql.array(list);
  // Without the nightly table (its first build after this code), the same grouping read live from the marts, once per build.
  return (ready
    ? await sql`select authority_id::text a, y, src, cpv2 c, v::float8 v, n::float8 n
        from marts.agg_authority_cpv_year where authority_id = any(${ids}::bigint[])`
    : await sql`select x.authority_id::text a, substr(x.finalization_date, 1, 4) y, x.src, substr(x.cpv_code, 1, 2) c,
          sum(x.closing_value)::float8 v, count(*)::float8 n
        from (
          select authority_id, cpv_code, finalization_date, closing_value, 'da'::text src
          from marts.da_transactions where authority_id = any(${ids}::bigint[]) and closing_value > 0 and closing_value <= 2000000
          union all
          select authority_id, cpv_code, finalization_date, closing_value, 'contracts'
          from marts.contract_transactions where authority_id = any(${ids}::bigint[]) and closing_value > 0
        ) x group by 1, 2, 3, 4`) as unknown as { a: string; y: string | null; src: "da" | "contracts"; c: string | null; v: number; n: number }[];
};

async function loadKind(sql: DbSql, ready: boolean): Promise<KindData> {
  const p = await readPerCapitaPopulations(sql);
  const admins: MapInstitution[] = p.ids.map((id, i) => ({
    id, county: p.counties[i]!, siruta: p.sirutas[i] ?? null, level: p.levels.get(id) === "county" ? "county" : "local",
  }));
  // Their institutions (owner, 8 November 2026), after them, each where its administration sits; counted only on demand.
  const subs = await localInstitutions(sql, p.ids);
  const institutions: MapInstitution[] = [...admins, ...subs.map((x) => ({ ...admins[x.parent]!, id: x.id, parent: x.parent }))];
  const ids = institutions.map((inst) => inst.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const raw = await readRows(sql, ids, ready);
  const rows: MapRow[] = [];
  for (const r of raw) {
    const a = index.get(String(r.a));
    if (a !== undefined) rows.push({ a, y: r.y, src: r.src, c: r.c, v: Number(r.v), n: Number(r.n) });
  }
  const counts = { admins: admins.length, institutions: new Set(subs.filter((x) => !x.company).map((x) => x.cui)).size, companies: new Set(subs.filter((x) => x.company).map((x) => x.cui)).size };
  return { institutions, rows, source: ready ? "rollup" : "live", councils: p.councils, counts };
}

/** The kind's institutions and rows of the current build, read once per build and per 10 minutes. */
export async function readMapKind(sql: DbSql = db()): Promise<KindData> {
  const { marker, ready } = await buildMarker(sql);
  const key = `${marker}:${ready}`;
  if (cached && cached.marker === key && Date.now() - cached.at < CACHE_MS) return cached.data;
  const data = loadKind(sql, ready);
  cached = { marker: key, at: Date.now(), data };
  data.catch(() => { if (cached?.data === data) cached = null; });
  return data;
}
/** The hospitals of the current build (map-hospitals.ts), read once per build and per 10 minutes. */
export async function readMapHospitals(sql: DbSql = db()): Promise<HospitalData> {
  const { marker, ready } = await buildMarker(sql);
  const key = `${marker}:${ready}`;
  if (cachedHospitals && cachedHospitals.marker === key && Date.now() - cachedHospitals.at < CACHE_MS) return cachedHospitals.data;
  const data = loadHospitals(sql, ready, readRows);
  cachedHospitals = { marker: key, at: Date.now(), data };
  data.catch(() => { if (cachedHospitals?.data === data) cachedHospitals = null; });
  return data;
}
/** The schools of the current build (map-schools.ts), read once per build and per 10 minutes. */
export async function readMapSchools(sql: DbSql = db()): Promise<SchoolData> {
  const { marker, ready } = await buildMarker(sql);
  const key = `${marker}:${ready}`;
  if (cachedSchools && cachedSchools.marker === key && Date.now() - cachedSchools.at < CACHE_MS) return cachedSchools.data;
  const data = loadSchools(sql, ready, readRows);
  cachedSchools = { marker: key, at: Date.now(), data };
  data.catch(() => { if (cachedSchools?.data === data) cachedSchools = null; });
  return data;
}
/** Tests: read again. */
export function forgetMapKind(): void { cached = null; cachedHospitals = null; cachedSchools = null; }

/**
 * A kind's data with its rows at the base year's prices when the selection asks for them (owner, 10 December 2026;
 * lib/price-index.ts): every sum of the map, its panel and its filters is made of these rows, so all of them follow.
 * Computed once for each build's rows.
 */
const adjustedRows = new WeakMap<object, MapRow[]>();
function priced<T extends { rows: MapRow[] }>(data: T, s: Pick<MapSelection, "adjusted">): T {
  if (!s.adjusted) return data;
  let rows = adjustedRows.get(data);
  if (!rows) adjustedRows.set(data, rows = rowsAtBasePrices(data.rows));
  return { ...data, rows };
}

const NOTES = {
  population: `Populația: ${PER_CAPITA_SOURCE}.`,
  geometry: "Limitele UAT: ANCPI, 07.03.2024, și denumirile INS SIRUTA s1 2026 (data.gov.ro, CC BY 4.0), simplificate.",
  kind: "Primăriile și consiliile județene identificate strict (nume, județ și cod SIRUTA concordante, CUI valid). Un județ adună primăriile lui și consiliul județean; un UAT, primăria lui. Valori contractate, nu plăți.",
};
const INSTITUTION_NOTES = {
  ...NOTES,
  kind: "Primăriile și consiliile județene, fiecare cu instituțiile și companiile ei: instituțiile consiliului județean la județ, ale unei primării în UAT-ul ei, ale primăriei capitalei la tot orașul. Școlile, spitalele, operatorii regionali de apă și asociațiile de UAT-uri nu intră. Valori contractate, nu plăți.",
  institutions: INSTITUTIONS_SOURCE,
};
const HOSPITAL_NOTES = {
  ...NOTES,
  kind: "Spitalele publice din lista CNAS pe 2025, legate de mână de instituțiile care cumpără, și celelalte instituții numite spital. Fiecare e desenat în orașul lui, nu la adresă. Valori contractate, nu plăți.",
  beds: BEDS_SOURCE,
};
const SCHOOL_NOTES = {
  ...NOTES,
  kind: "Școlile și grădinițele publice cu personalitate juridică din rețeaua Ministerului Educației 2025–2026, legate prin CIF (și al școlilor comasate în ele), fără universități, creșe, palate și cluburi ale copiilor sau inspectorate. Ce cumpără școala însăși: renovările și școlile noi le cumpără de obicei primăria sau consiliul județean. Fiecare e desenată în UAT-ul ei. Valori contractate, nu plăți.",
  pupils: PUPILS_SOURCE,
};
const COUNTY_LIST = [...COUNTY_BY_KEY].map(([key, c]) => ({ key, name: c.name }));

/**
 * The county level: each of the 42 counties, its town halls and council summed, divided by the population of the UATs
 * whose town hall the list holds (owner, 6 November 2026: the covered population; the council stays in the sum).
 * București: the city hall and the six sector town halls over the whole city (sectors are inside it).
 */
export function countyAreas(data: KindData, s: MapSelection): MapArea[] {
  const sums = sumByInstitution(data.rows, data.institutions.length, s);
  const members = new Map<string, number[]>();
  const covered = new Map<string, number>();
  data.institutions.forEach((inst, i) => {
    if (!counted(inst, s)) return;
    members.set(inst.county, [...(members.get(inst.county) ?? []), i]);
    // Population living in UATs whose administration is in the list (București: the city hall's is the whole city's).
    if (inst.parent === undefined && inst.level === "local" && inst.siruta !== null) covered.set(inst.county, (covered.get(inst.county) ?? 0) + (UNIT_POPULATION.get(inst.siruta) ?? 0));
  });
  return [...COUNTY_BY_KEY].map(([key, c]) => {
    const population = COUNTY_POPULATION.get(c.marts) ?? null;
    const gap = c.marts !== "Bucuresti" && !data.councils.has(c.marts) ? "no_council" as const : null;
    // București's city hall serves the whole city, which holds the six sectors: its denominator is the city's population.
    const people = c.marts === "Bucuresti" ? population : covered.get(c.marts) ?? null;
    const mine = members.get(c.marts) ?? [];
    const area = areaOf(key, c.name, population, mine, sums, gap, people);
    return withSubValue({ ...area, coverage: population && people ? Math.min(1, people / population) : 0 }, mine, data.institutions, sums, s);
  });
}

/**
 * A county's town halls as one average (owner, 16 November 2026, UX audit Z4-09): the value of the UATs' own town halls
 * (with their institutions when the selection has them) over the population of the UATs whose town hall the list
 * holds, each UAT once, without the county council; in București the six sectors, without the city hall. What a UAT's
 * figure is set against in its panel, so the council's purchases for the whole county do not push every UAT under it.
 */
export function townHallsPerCapita(data: KindData, s: MapSelection, county: string, sums = sumByInstitution(data.rows, data.institutions.length, s)): number | null {
  const c = COUNTY_BY_KEY.get(county);
  if (!c) return null;
  let value = 0;
  const served = new Set<number>();
  data.institutions.forEach((inst, i) => {
    if (!counted(inst, s) || inst.county !== c.marts || inst.level !== "local" || inst.siruta === null || inst.siruta === BUCHAREST_SIRUTA) return;
    value += sums.v[i]!;
    if (inst.parent === undefined) served.add(inst.siruta);
  });
  let people = 0;
  for (const siruta of served) people += UNIT_POPULATION.get(siruta) ?? 0;
  return perCapita(lei(value), people);
}

/** The UAT level of one county: each UAT of the geometry with its own town hall, divided by the UAT's population. */
export function uatAreas(data: KindData, s: MapSelection, county: string): { areas: MapArea[]; city: MapArea | null; council: MapArea | null } {
  const sums = sumByInstitution(data.rows, data.institutions.length, s);
  const bySiruta = new Map<number, number[]>();
  data.institutions.forEach((inst, i) => {
    if (counted(inst, s) && inst.level === "local" && inst.siruta !== null) bySiruta.set(inst.siruta, [...(bySiruta.get(inst.siruta) ?? []), i]);
  });
  // A UAT without its own town hall has no figure, whatever institution sits there.
  const hasAdmin = (members: readonly number[]) => members.some((i) => data.institutions[i]!.parent === undefined);
  const areas = (UATS_BY_COUNTY.get(county) ?? []).map((u) => {
    const members = bySiruta.get(u.siruta) ?? [];
    return withSubValue(areaOf(String(u.siruta), u.name, UNIT_POPULATION.get(u.siruta) ?? null, members, sums, hasAdmin(members) ? null : "no_admin"), members, data.institutions, sums, s);
  });
  const cityMembers = county === "bucuresti" ? bySiruta.get(BUCHAREST_SIRUTA) ?? [] : null;
  // The city hall's and the council's own identity (UX audit Z4-11): their box links to its page.
  const own = (members: readonly number[]) => members.find((i) => data.institutions[i]!.parent === undefined);
  const idOf = (members: readonly number[]) => { const i = own(members); return i === undefined ? null : data.institutions[i]!.id; };
  const city = cityMembers ? { ...withSubValue(areaOf(String(BUCHAREST_SIRUTA), "Primăria Municipiului București", UNIT_POPULATION.get(BUCHAREST_SIRUTA) ?? null, cityMembers, sums, hasAdmin(cityMembers) ? null : "no_admin"), cityMembers, data.institutions, sums, s), entityId: idOf(cityMembers) } : null;
  // The county council (UX audit Z4-11): its purchases serve the whole county, so it is apart from the UATs, over the
  // county's population, as the city hall is in București; the county's figure on the map holds it.
  const c = COUNTY_BY_KEY.get(county);
  const councilMembers = c && c.marts !== "Bucuresti" ? data.institutions.flatMap((inst, i) => (counted(inst, s) && inst.county === c.marts && inst.level === "county" ? [i] : [])) : [];
  const council = c && councilMembers.some((i) => data.institutions[i]!.parent === undefined)
    ? { ...withSubValue(areaOf(`cj-${county}`, `Consiliul Județean ${c.name}`, COUNTY_POPULATION.get(c.marts) ?? null, councilMembers, sums, null), councilMembers, data.institutions, sums, s), entityId: idOf(councilMembers) }
    : null;
  return { areas, city, council };
}

export async function getMap(s: MapSelection): Promise<MapResponse> {
  const county = s.level === "uat" ? COUNTY_BY_KEY.get(s.county ?? "") : null;
  if (s.level === "uat" && !county) throw new MapError("Județul nu există.", 404);
  const metric = mapMetric(s);
  if (s.kind === "hospitals") {
    const sql = db();
    const data = priced(await readMapHospitals(sql), s);
    // Inside a county: its hospitals, with their current names (owner, 8 November 2026: the list beside the map).
    const areas = s.level === "county" ? hospitalCounties(data, s, COUNTY_LIST, metric === "perBed")
      : countyHospitals(data, s, s.county!, metric === "perBed", await hospitalNames(sql, data));
    return {
      selection: s, county: county ? { key: s.county!, name: county.name } : null, areas, city: null, council: null,
      totals: { value: lei(areas.reduce((a, x) => a + (x.value ?? 0), 0)), records: areas.reduce((a, x) => a + x.records, 0), buyers: areas.reduce((a, x) => a + x.buyers, 0) },
      source: data.source, metric, notes: HOSPITAL_NOTES,
    };
  }
  if (s.kind === "schools") {
    const sql = db();
    const data = priced(await readMapSchools(sql), s);
    // Inside a county: its schools, with their current names (owner, 8 November 2026: as the hospitals).
    const areas = s.level === "county" ? schoolCounties(data, s, COUNTY_LIST, metric === "perPupil")
      : countySchools(data, s, s.county!, metric === "perPupil", await schoolNames(sql, data, s.county!));
    return {
      selection: s, county: county ? { key: s.county!, name: county.name } : null, areas, city: null, council: null,
      totals: { value: lei(areas.reduce((a, x) => a + (x.value ?? 0), 0)), records: areas.reduce((a, x) => a + x.records, 0), buyers: areas.reduce((a, x) => a + x.buyers, 0) },
      source: data.source, metric, notes: SCHOOL_NOTES,
    };
  }
  const data = priced(await readMapKind(), s);
  const { areas, city, council } = s.level === "county" ? { areas: countyAreas(data, s), city: null, council: null } : uatAreas(data, s, s.county!);
  const all = city ? [...areas, city] : areas;
  return {
    selection: s,
    county: county ? { key: s.county!, name: county.name } : null,
    areas, city, council,
    totals: { value: lei(all.reduce((a, x) => a + (x.value ?? 0), 0)), records: all.reduce((a, x) => a + x.records, 0), buyers: all.reduce((a, x) => a + x.buyers, 0) },
    source: data.source,
    metric,
    notes: s.withInstitutions ? INSTITUTION_NOTES : NOTES,
  };
}

let names: { at: number; rows: Promise<Map<string, string | null>> } | null = null;
/** The official names of the CPV divisions (marts.cpv_tree, level 1), read once per hour. */
function divisionNames(sql: DbSql): Promise<Map<string, string | null>> {
  if (names && Date.now() - names.at < 3_600_000) return names.rows;
  const rows = (async () => {
    const r = (await sql`select left(code, 2) c, name_ro from marts.cpv_tree where level = 1`) as unknown as { c: string; name_ro: string | null }[];
    return new Map(r.map((x) => [x.c, x.name_ro]));
  })();
  names = { at: Date.now(), rows };
  rows.catch(() => { if (names?.rows === rows) names = null; });
  return rows;
}

/**
 * How many institutions each layer holds (UX audit Z4-30, the „Instituții” window): the administrations of the strict
 * list, their institutions and companies, the hospitals of CNAS's list and the schools of the network that the data has.
 */
export async function getMapCounts(): Promise<MapCounts> {
  const sql = db();
  const [kind, hospitals, schools] = await Promise.all([readMapKind(sql), readMapHospitals(sql), readMapSchools(sql)]);
  return {
    local_admin: kind.counts?.admins ?? kind.institutions.filter((inst) => inst.parent === undefined).length,
    institutions: kind.counts?.institutions ?? 0, companies: kind.counts?.companies ?? 0,
    // The hospitals of CNAS's list; the other institutions named a hospital (codes "e…") are counted, not drawn.
    hospitals: hospitals.hospitals.filter((h) => !h.code.startsWith("e")).length,
    schools: schools.schools.length,
  };
}

/** The kinds the map offers (the page's "Instituții" filter). */
const KINDS: MapOptions["kinds"] = [
  { key: "local_admin", label: "Primării și consilii județene", levels: ["county", "uat"] },
  { key: "hospitals", label: "Spitale publice", levels: ["county", "uat"] },
  { key: "schools", label: "Școli și grădinițe publice", levels: ["county", "uat"] },
];

/**
 * The filters' choices for a kind (the administrations with their institutions or without): its years and CPV divisions
 * with their totals, at the base year's prices when `adjusted`.
 */
export async function getMapOptions(kind: MapKind = "local_admin", withInstitutions = false, adjusted = false): Promise<MapOptions> {
  const sql = db();
  const [read, official] = await Promise.all([kind === "hospitals" ? readMapHospitals(sql) : kind === "schools" ? readMapSchools(sql) : readMapKind(sql), divisionNames(sql)]);
  const data = priced(read, { adjusted });
  const years = new Map<string, { value: number; records: number }>(), cpv = new Map<string, { value: number; records: number }>();
  const undated = { value: 0, records: 0 };
  const kept = kind === "local_admin" ? (data as KindData).institutions.map((inst) => counted(inst, { withInstitutions })) : null;
  for (const r of data.rows) {
    if (kept && !kept[r.a]) continue;
    const y = r.y === null ? undated : years.get(r.y) ?? years.set(r.y, { value: 0, records: 0 }).get(r.y)!;
    y.value += r.v; y.records += r.n;
    if (r.c !== null) { const c = cpv.get(r.c) ?? cpv.set(r.c, { value: 0, records: 0 }).get(r.c)!; c.value += r.v; c.records += r.n; }
  }
  return {
    kinds: KINDS,
    years: [...years].sort((a, b) => a[0].localeCompare(b[0])).map(([year, t]) => ({ year, value: lei(t.value), records: t.records })),
    undated: { value: lei(undated.value), records: undated.records },
    cpv: [...cpv].sort((a, b) => b[1].value - a[1].value).map(([code, t]) => ({ code, name: domainName(code, official.get(code)), official: official.get(code) ?? null, value: lei(t.value), records: t.records })),
    datasets: ["all", "da", "contracts"],
  };
}

/**
 * One UAT's panel: its figures in the selection beside the county's, its years (all of them, the selection's CPV and
 * channel), divisions and channels (the selection's years), its largest suppliers (read live from the transaction marts,
 * the same population as the map's rows: DAs up to 2,000,000 lei, contract allocations) and the county's other UATs.
 */
export async function getMapUat(s: MapSelection, siruta: number): Promise<MapUatResponse> {
  if (s.kind !== "local_admin") throw new MapError("Fișa unui UAT e doar pentru primării.");
  const unit = UATS.find((u) => u.siruta === siruta);
  if (!unit) throw new MapError("UAT-ul nu există.", 404);
  const county = COUNTY_BY_KEY.get(unit.county)!;
  const sql = db();
  const [read, official] = await Promise.all([readMapKind(sql), divisionNames(sql)]);
  const data = priced(read, s);
  const { areas } = uatAreas(data, s, unit.county);
  const area = areas.find((a) => a.key === String(siruta))!;
  const ranked = areas.filter((a) => a.perCapita !== null).sort((a, b) => b.perCapita! - a.perCapita!);
  const countyArea = countyAreas(data, s).find((a) => a.key === unit.county) ?? null;
  const members = data.institutions.map((inst, i) => (counted(inst, s) && inst.level === "local" && inst.siruta === siruta ? i : -1)).filter((i) => i >= 0);
  const mine = new Set(members);
  const ids = members.map((i) => data.institutions[i]!.id);
  // The panel's numbers of records count a contract once (owner, 15 December 2026): the stored rows count a contract
  // with several winners once per winner, so the UAT's own contracts are counted again here, a keyed read of a few
  // institutions, by the stored rows' year and division. The sums stay the stored ones.
  const once = ids.length ? (await sql`
    select authority_id::text a, substr(finalization_date, 1, 4) y, substr(cpv_code, 1, 2) c, count(distinct contract_id)::float8 n
    from marts.contract_transactions where authority_id = any(${sql.array(ids)}::bigint[]) and closing_value > 0 group by 1, 2, 3
  `) as unknown as { a: string; y: string | null; c: string | null; n: number }[] : [];
  const contractsOnce = new Map(once.map((r) => [`${r.a}|${r.y}|${r.c}`, r.n]));
  const own = data.rows.filter((r) => mine.has(r.a))
    .map((r) => (r.src === "contracts" ? { ...r, n: contractsOnce.get(`${data.institutions[r.a]!.id}|${r.y}|${r.c}`) ?? r.n } : r));
  const yearsSet = s.years === "all" ? null : new Set(s.years), cpvSet = s.cpv === "all" ? null : new Set(s.cpv);
  const population = UNIT_POPULATION.get(siruta) ?? null;
  // Every year with rows anywhere in the kind, so a year without purchases shows as one.
  const allYears = [...new Set(data.rows.map((r) => r.y).filter((y): y is string => y !== null))].sort();
  const years = allYears.map((year) => {
    const one = { ...s, years: [year] }, ys = new Set([year]);
    const picked = own.filter((r) => rowSelected(r, one, ys, cpvSet));
    const value = picked.reduce((a, r) => a + r.v, 0), records = picked.reduce((a, r) => a + r.n, 0);
    const c = countyAreas(data, one).find((a) => a.key === unit.county);
    return { year, value: lei(value), records, perCapita: area.gap ? null : perCapita(value, population), countyPerCapita: c?.perCapita ?? null,
      hallsPerCapita: townHallsPerCapita(data, one, unit.county), selected: !yearsSet || yearsSet.has(year) };
  });
  const byCpv = new Map<string | null, { value: number; records: number }>(), channels = { da: 0, contracts: 0 };
  for (const r of own) {
    if (rowSelected(r, { ...s, dataset: "all" }, yearsSet, cpvSet)) channels[r.src] += r.v;
    if (rowSelected(r, s, yearsSet, cpvSet)) {
      const c = byCpv.get(r.c) ?? byCpv.set(r.c, { value: 0, records: 0 }).get(r.c)!;
      c.value += r.v; c.records += r.n;
    }
  }
  const named = ids.length ? (await sql`select id::text id, name_display name from core.entities where id = any(${sql.array(ids)}::bigint[])`) as unknown as { id: string; name: string }[] : [];
  const valueOf = (i: number) => own.filter((r) => r.a === i && rowSelected(r, s, yearsSet, cpvSet)).reduce((a, r) => a + r.v, 0);
  const listed = (keep: (i: number) => boolean) => members.filter(keep)
    .map((i) => ({ id: data.institutions[i]!.id, name: named.find((n) => n.id === data.institutions[i]!.id)?.name ?? "", value: lei(valueOf(i)) }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, "ro"));
  const townHalls = listed((i) => data.institutions[i]!.parent === undefined);
  // With the institutions: the town hall's own, those with a value in the selection (owner, 8 November 2026).
  const institutions = listed((i) => data.institutions[i]!.parent !== undefined).filter((x) => x.value > 0);
  // At the base year's prices the largest suppliers are those of the adjusted sums: each record by its year's factor.
  const supplierValue = s.adjusted ? sql`x.v * ${priceFactorSql(sql, sql`substr(x.d, 1, 4)`)}` : sql`x.v`;
  const suppliers = ids.length ? (await sql`
    select x.supplier_id::text id, e.name_display name, sum(${supplierValue})::float8 value, count(*)::int records, bool_or(x.j) estimated from (
      select supplier_id, closing_value v, finalization_date d, cpv_code c, false j from marts.da_transactions
        where authority_id = any(${sql.array(ids)}::bigint[]) and closing_value > 0 and closing_value <= 2000000 and supplier_id is not null and ${s.dataset !== "contracts"}
      union all
      -- The firms of a UAT divide its total, so a contract with several winners stays split equally between them, and
      -- a firm whose sum includes such a share says it is an estimate (j).
      select supplier_id, closing_value, finalization_date, cpv_code, n_winners > 1 from marts.contract_transactions
        where authority_id = any(${sql.array(ids)}::bigint[]) and closing_value > 0 and supplier_id is not null and ${s.dataset !== "da"}
    ) x join core.entities e on e.id = x.supplier_id
    where ${yearsSet ? sql`substr(x.d, 1, 4) = any(${sql.array([...yearsSet])}::text[])` : sql`true`}
      and ${cpvSet ? sql`substr(x.c, 1, 2) = any(${sql.array([...cpvSet])}::text[])` : sql`true`}
    group by 1, 2 order by value desc limit 5`) as unknown as { id: string; name: string; value: number; records: number; estimated: boolean }[] : [];
  return {
    selection: s,
    county: { key: unit.county, name: county.name, perCapita: countyArea?.perCapita ?? null, hallsPerCapita: townHallsPerCapita(data, s, unit.county) },
    uat: { ...area, kind: unit.kind },
    townHalls,
    institutions,
    place: area.perCapita === null ? null : ranked.findIndex((a) => a.key === area.key) + 1,
    ranked: ranked.length,
    years,
    cpv: [...byCpv].sort((a, b) => b[1].value - a[1].value).map(([code, t]) => ({ code, name: code === null ? "fără cod CPV" : domainName(code, official.get(code)), value: lei(t.value), records: t.records })),
    channels: { da: lei(channels.da), contracts: lei(channels.contracts) },
    suppliers: suppliers.map((x) => ({ ...x, value: lei(Number(x.value)) })),
    neighbours: areas.map((a) => ({ key: a.key, name: a.name, perCapita: a.perCapita })),
  };
}
