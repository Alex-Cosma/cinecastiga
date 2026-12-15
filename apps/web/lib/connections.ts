import { canonicalConnectionSelection } from "./canonical-connections";
import { createHash } from "node:crypto";
import { createDb, withMonitoringSnapshot, MonitoringRefreshUnavailableError, type DbSql } from "@seap/db";
import { DA_PLAFOND_RON } from "./ask/compile";
import { adjustedValueSql } from "./price-adjusted-sql";
import { CONNECTION_UNION_MAX, connectionPairSpec, connectionUnion, type ConnectionEntity, type ConnectionInput, type ConnectionRole, type ConnectionTotals, type ConnectionUnionInput, type ConnectionUnionResult, type ConnectionUnionRow, type ConnectionsResult } from "./connections-shared";

export class ConnectionError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); this.name = "ConnectionError"; }
}
const database = globalThis as typeof globalThis & { __connectionSql?: DbSql };
const connectionDatabase = () => database.__connectionSql ??= createDb().sql;
/** Ten partners a page (owner, 19 November 2026; twenty before). The drawing above the lists reads the first page: it names at most six. */
export const CONNECTION_PAGE_SIZE = 10;
const idIsValid = (value: string) => /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
export function parseConnectionInput(params: URLSearchParams): ConnectionInput {
  const allowed = new Set(["entityId", "role", "dataset", "yearFrom", "yearTo", "search", "page", "identity", "checkpointId", "excludeEntityId", "partnerId", "sume"]);
  for (const [key] of params) if (!allowed.has(key) || params.getAll(key).length > 1) throw new ConnectionError("Filtru necunoscut sau repetat. Selecția nu a fost extinsă.");
  const entityId = params.get("entityId") ?? "", role = params.get("role"), dataset = params.get("dataset") ?? "all";
  if (!idIsValid(entityId)) throw new ConnectionError("Alege o instituție sau o firmă validă.");
  if (role !== "authority" && role !== "supplier") throw new ConnectionError("Alege rolul instituției sau al firmei.");
  if (dataset !== "all" && dataset !== "da" && dataset !== "contracts") throw new ConnectionError("Canal de achiziții invalid.");
  const year = (key: string) => {
    const value = params.get(key); if (value === null || value === "") return undefined;
    if (!/^20\d{2}$/.test(value)) throw new ConnectionError("Alege un an între 2000 și 2099.");
    return Number(value);
  };
  const yearFrom = year("yearFrom"), yearTo = year("yearTo");
  if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) throw new ConnectionError("Anul de început trebuie să fie înaintea anului de sfârșit.");
  const search = (params.get("search") ?? "").trim();
  if (search.length > 150) throw new ConnectionError("Caută după un nume sau un CUI de cel mult 150 de caractere.");
  const pageText = params.get("page") ?? "1";
  if (!/^[1-9]\d{0,5}$/.test(pageText)) throw new ConnectionError("Pagină invalidă.");
  const identity = params.get("identity") ?? undefined, checkpointId = params.get("checkpointId") ?? undefined,
    excludeEntityId = params.get("excludeEntityId") ?? undefined, partnerId = params.get("partnerId") ?? undefined;
  if (identity !== undefined && !/^[a-f0-9]{64}$/.test(identity)) throw new ConnectionError("Identitate invalidă. Redeschide entitatea.");
  if (checkpointId !== undefined && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(checkpointId)) throw new ConnectionError("Versiune de date invalidă.");
  if (excludeEntityId !== undefined && !idIsValid(excludeEntityId)) throw new ConnectionError("Entitate exclusă invalidă.");
  if (partnerId !== undefined && !idIsValid(partnerId)) throw new ConnectionError("Partener invalid.");
  const sume = params.get("sume") ?? undefined;
  if (sume !== undefined && sume !== "ajustat") throw new ConnectionError("Filtru necunoscut sau repetat. Selecția nu a fost extinsă.");
  return { entityId, role, dataset, search, page: Number(pageText), ...(sume ? { sume } : {}),
    ...(yearFrom !== undefined ? { yearFrom } : {}), ...(yearTo !== undefined ? { yearTo } : {}),
    ...(identity !== undefined ? { identity } : {}), ...(checkpointId !== undefined ? { checkpointId } : {}),
    ...(excludeEntityId !== undefined ? { excludeEntityId } : {}), ...(partnerId !== undefined ? { partnerId } : {}) };
}

interface EntityRow { id: string; name: string; cui: string | null; county: string | null; countryCode: string | null;
  foreign: string | null; sicap: string[]; fallback: string }
export function connectionIdentity(row: Pick<EntityRow, "id" | "cui" | "foreign" | "sicap" | "fallback">): string {
  const identity = row.cui ? ["cui", row.cui] : row.foreign ? ["foreign", row.foreign]
    : row.sicap.length ? ["sicap", ...[...row.sicap].sort()] : ["fallback", row.fallback];
  return createHash("sha256").update(JSON.stringify([row.id, ...identity])).digest("hex");
}
function entityFromRow(row: EntityRow, role: ConnectionRole): ConnectionEntity {
  return { id: row.id, name: row.name, cui: row.cui, county: row.county, countryCode: row.countryCode, role, identity: connectionIdentity(row) };
}
export async function readConnectionEntities(q: DbSql, ids: string[], role: ConnectionRole): Promise<ConnectionEntity[]> {
  if (!ids.length) return [];
  const rows = await q`select e.id::text id, e.name_display name, case when e.cui_valid then e.cui_canonical else null end cui,
    e.county, e.country_code "countryCode",
    case when e.foreign_id_norm is not null and e.country_code is not null then e.country_code||':'||e.foreign_id_norm else null end "foreign",
    coalesce((select jsonb_agg(s.namespace||':'||s.sicap_id::text order by s.namespace,s.sicap_id) from core.entity_sicap_ids s where s.entity_id=e.id),'[]'::jsonb) sicap,
    md5(concat_ws('|',e.name_normalized,e.country_code,e.county)) fallback from core.entities e where e.id=any(${ids}::bigint[])`;
  return (rows as unknown as EntityRow[]).map(row => entityFromRow(row, role));
}
export async function readConnectionEntity(q: DbSql, id: string, role: ConnectionRole): Promise<ConnectionEntity> {
  if (!idIsValid(id) || (role !== "authority" && role !== "supplier")) throw new ConnectionError("Identitate invalidă.");
  const entity = (await readConnectionEntities(q, [id], role))[0];
  if (!entity) throw new ConnectionError("Entitatea nu mai este disponibilă. Caută din nou instituția sau firma.", 404);
  return entity;
}
export function assertConnectionIdentity(entity: ConnectionEntity, expected?: string): void {
  if (expected !== undefined && expected !== entity.identity) throw new ConnectionError("Identitatea acestei entități s-a schimbat după actualizarea datelor. Redeschide instituția sau firma înainte de a continua.", 409);
}

function totals(row: Record<string, unknown>): ConnectionTotals {
  return { totalExact: String(row.total_exact ?? "0"), jointPartExact: String(row.joint_part_exact ?? "0"), jointFullExact: String(row.joint_full_exact ?? "0"), daRows: Number(row.da_rows ?? 0), contractRows: Number(row.contract_rows ?? 0),
    distinctContracts: Number(row.distinct_contracts ?? 0), firstDate: row.first_date == null ? null : String(row.first_date).slice(0, 10),
    lastDate: row.last_date == null ? null : String(row.last_date).slice(0, 10), undatedRows: Number(row.undated_rows ?? 0) };
}
function aggregate(q: DbSql) {
  return q`trim_scale(coalesce(sum(closing_value),0))::text total_exact,
    trim_scale(coalesce(sum(joint_part),0))::text joint_part_exact, trim_scale(coalesce(sum(joint_full),0))::text joint_full_exact,
    count(*) filter(where src='da')::int da_rows, count(*) filter(where src='contracts')::int contract_rows,
    count(distinct contract_id)::int distinct_contracts,
    min(finalization_date) first_date, max(finalization_date) last_date,
    count(*) filter(where finalization_date is null)::int undated_rows`;
}

export async function getConnections(input: ConnectionInput, sql = connectionDatabase()): Promise<ConnectionsResult> {
  // Internal callers receive the same strict checks as the public endpoint.
  input = parseConnectionInput(new URLSearchParams(Object.entries(input).map(([key, value]) => [key, String(value)])));
  try {
    return await withMonitoringSnapshot(sql, async (q, checkpoint) => {
      await q`set local statement_timeout = '20s'`;
      input=await canonicalConnectionSelection(q,input);
      const entity = await readConnectionEntity(q, input.entityId, input.role);
      assertConnectionIdentity(entity, input.identity);
      const partnerRole = input.role === "authority" ? "supplier" : "authority";
      const focalColumn = q(input.role === "authority" ? "authority_id" : "supplier_id");
      const partnerColumn = q(input.role === "authority" ? "supplier_id" : "authority_id");
      const bounds = q`${input.yearFrom !== undefined ? q`substr(finalization_date,1,4) >= ${String(input.yearFrom)}` : q`true`}
        and ${input.yearTo !== undefined ? q`substr(finalization_date,1,4) <= ${String(input.yearTo)}` : q`true`}`;
      // With `sume=ajustat` each record's value is brought to the base year's prices by its own year (lib/price-index.ts),
      // so every sum below, and the partners' order, reads the adjusted value; which records count is decided on the source's value.
      // `other_value` is the same record in the other reading: the summary's total is given in both, so the page can lay
      // out its headline sum once for the two (owner, 10 December 2026: the page must not move when the reading turns).
      const seapValue = q`closing_value`, realValue = adjustedValueSql(q, q`closing_value`, q`substr(finalization_date,1,4)`);
      const value = input.sume === "ajustat" ? q`${realValue} closing_value, ${seapValue} other_value` : q`closing_value, ${realValue} other_value`;
      // A contract with several winners (owner, 15 December 2026): beside its row's share (closing_value, as before),
      // the share again as `joint_part` and the contract's whole value as `joint_full`, both in the two readings; 0 on
      // every other row. A firm's own sums are read from them (connectionOwn); the shares keep adding up to a whole.
      const share = q`closing_value`, whole = q`coalesce(contract_value_full,closing_value)`;
      const joint = (column: typeof share, asked: boolean) => q`case when n_winners>1 then ${(input.sume === "ajustat") === asked
        ? adjustedValueSql(q, column, q`substr(finalization_date,1,4)`) : column} else 0 end`;
      const da = q`select ${partnerColumn} partner_id, ${value}, nullif(finalization_date,'') finalization_date,
          'da'::text src, null::bigint contract_id, 0::numeric joint_part, 0::numeric joint_full, 0::numeric other_joint_part, 0::numeric other_joint_full
        from marts.da_transactions
        where ${focalColumn}=${input.entityId} and closing_value>0 and closing_value<=${DA_PLAFOND_RON} and ${bounds}`;
      const contracts = q`select ${partnerColumn} partner_id, ${value}, nullif(finalization_date,'') finalization_date,
          'contracts'::text src, contract_id, ${joint(share, true)} joint_part, ${joint(whole, true)} joint_full,
          ${joint(share, false)} other_joint_part, ${joint(whole, false)} other_joint_full
        from marts.contract_transactions
        where ${focalColumn}=${input.entityId} and closing_value>0 and ${bounds}`;
      const source = input.dataset === "da" ? da : input.dataset === "contracts" ? contracts : q`${da} union all ${contracts}`;
      const search = input.search.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const population = q`with sources as (${source}), eligible as (
        select s.* from sources s join core.entities e on e.id=s.partner_id and e.id<=9007199254740991
        where e.id<>${input.entityId} and ${input.excludeEntityId ? q`e.id<>${input.excludeEntityId}` : q`true`}
          and ${input.partnerId ? q`e.id=${input.partnerId}` : q`true`}
          and ${search ? q`(position(${search} in lower(unaccent(e.name_display)))>0 or position(${search} in lower(coalesce(e.cui_canonical,'')))>0)` : q`true`}
      )`;
      const [summaryRow] = await q`${population} select ${aggregate(q)},count(distinct partner_id)::int partner_count,
        trim_scale(coalesce(sum(other_value),0))::text other_exact,
        trim_scale(coalesce(sum(other_joint_part),0))::text other_joint_part, trim_scale(coalesce(sum(other_joint_full),0))::text other_joint_full from eligible`;
      // An institution's records count a contract once, also when several of its winners are unidentified.
      const [excludedRow] = await q`with sources as (${source}) select (count(*) filter(where s.src='da') + count(distinct s.contract_id))::int row_count,trim_scale(coalesce(sum(s.closing_value),0))::text total_exact,
          count(*) filter(where s.partner_id=${input.entityId})::int self_rows
        from sources s left join core.entities e on e.id=s.partner_id and e.id<=9007199254740991
        where e.id is null or s.partner_id=${input.entityId}`;
      // An institution's firms by their part of its money; a firm's institutions by the firm's own number at each:
      // what it won there alone plus the whole value of what it won there with other winners.
      const rank = input.role === "supplier" ? q`sum(closing_value - joint_part + joint_full)` : q`sum(closing_value)`;
      const partners = await q`${population} select partner_id::text, ${aggregate(q)} from eligible group by partner_id
        order by ${rank} desc, partner_id asc limit ${CONNECTION_PAGE_SIZE} offset ${(input.page-1)*CONNECTION_PAGE_SIZE}`;
      const identities = await readConnectionEntities(q, partners.map(row => String(row.partner_id)), partnerRole);
      const totalPartners = Number(summaryRow?.partner_count ?? 0);
      const { dataset, yearFrom, yearTo, search: searchText, page, excludeEntityId, partnerId } = input;
      const filters = { dataset, search: searchText, page, ...(yearFrom !== undefined ? { yearFrom } : {}),
        ...(yearTo !== undefined ? { yearTo } : {}), ...(excludeEntityId ? { excludeEntityId } : {}), ...(partnerId ? { partnerId } : {}) };
      const asked = String(summaryRow?.total_exact ?? "0"), other = String(summaryRow?.other_exact ?? asked);
      const askedJoint = { part: String(summaryRow?.joint_part_exact ?? "0"), full: String(summaryRow?.joint_full_exact ?? "0") },
        otherJoint = { part: String(summaryRow?.other_joint_part ?? askedJoint.part), full: String(summaryRow?.other_joint_full ?? askedJoint.full) };
      const [seapJoint, realJoint] = input.sume === "ajustat" ? [otherJoint, askedJoint] : [askedJoint, otherJoint];
      return { entity, filters, summary: { ...totals(summaryRow ?? {}), partnerCount: totalPartners },
        totals: { ...(input.sume === "ajustat" ? { seapExact: other, realExact: asked } : { seapExact: asked, realExact: other }),
          seapJointPart: seapJoint.part, seapJointFull: seapJoint.full, realJointPart: realJoint.part, realJointFull: realJoint.full },
        excluded: { rowCount: Number(excludedRow?.row_count ?? 0), totalExact: String(excludedRow?.total_exact ?? "0"), selfRows: Number(excludedRow?.self_rows ?? 0) },
        items: partners.map(row => {
          const partner = identities.find(candidate => candidate.id === String(row.partner_id))!;
          return { entity: partner, ...totals(row), spec: connectionPairSpec(input.role === "authority" ? entity : partner,
            input.role === "authority" ? partner : entity, filters) };
        }),
        pagination: { page, pageSize: CONNECTION_PAGE_SIZE, totalPages: Math.ceil(totalPartners/CONNECTION_PAGE_SIZE), totalPartners,
          hasNext: page*CONNECTION_PAGE_SIZE<totalPartners },
        checkpoint: { id: checkpoint.id, version: checkpoint.version, validatedAt: checkpoint.completedAt, sourceCoverage: checkpoint.sourceCoverage } };
    }, input.checkpointId);
  } catch (error) {
    if (error instanceof MonitoringRefreshUnavailableError) throw unavailable(error);
    throw error;
  }
}

const unavailable = (error: MonitoringRefreshUnavailableError) => new ConnectionError(error.reason === "superseded"
  ? "Datele s-au schimbat. Reia explorarea pentru a păstra toate legăturile pe aceeași versiune."
  : "Datele sunt în curs de verificare. Reîncearcă după finalizarea actualizării.", error.reason === "superseded" ? 409 : 503);

/** `members` is `id.identity,id.identity`: the firms read together, each with the identity receipt the page holds. */
export function parseConnectionUnionInput(params: URLSearchParams): ConnectionUnionInput {
  const allowed = new Set(["entityId", "identity", "members", "dataset", "yearFrom", "yearTo", "checkpointId"]);
  for (const [key] of params) if (!allowed.has(key) || params.getAll(key).length > 1) throw new ConnectionError("Filtru necunoscut sau repetat. Selecția nu a fost extinsă.");
  const scope = new URLSearchParams(params); scope.delete("members"); scope.set("role", "authority");
  const { entityId, dataset, yearFrom, yearTo, identity, checkpointId } = parseConnectionInput(scope);
  const members = (params.get("members") ?? "").split(",").map((text) => {
    const [id = "", receipt = "", ...more] = text.split(".");
    if (more.length || !idIsValid(id) || !/^[a-f0-9]{64}$/.test(receipt)) throw new ConnectionError("Firmă invalidă. Alege din nou firmele.");
    return { id, identity: receipt };
  });
  if (members.length < 2 || members.length > CONNECTION_UNION_MAX || new Set(members.map((m) => m.id)).size !== members.length || members.some((m) => m.id === entityId))
    throw new ConnectionError("Alege între două și șase firme diferite.");
  return { entityId, dataset, members, ...(yearFrom !== undefined ? { yearFrom } : {}), ...(yearTo !== undefined ? { yearTo } : {}),
    ...(identity !== undefined ? { identity } : {}), ...(checkpointId !== undefined ? { checkpointId } : {}) };
}

/**
 * The records several firms won at one institution, each contract once at its whole value (connectionUnion), in the
 * scope the page applies to each pair: the same channels, years and limit on direct acquisitions as getConnections.
 * Read live for the firms picked: a rollup per pair cannot tell which contracts two firms share. Both readings come
 * at once, so the page lays the sum out once for the two.
 */
export async function getConnectionUnion(input: ConnectionUnionInput, sql = connectionDatabase()): Promise<ConnectionUnionResult> {
  // Internal callers receive the same strict checks as the public endpoint.
  input = parseConnectionUnionInput(new URLSearchParams(Object.entries({ ...input, members: input.members.map((m) => `${m.id}.${m.identity}`).join(",") })
    .filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])));
  try {
    return await withMonitoringSnapshot(sql, async (q, checkpoint) => {
      await q`set local statement_timeout = '20s'`;
      const selection = await canonicalConnectionSelection(q, { ...input, role: "authority" as const });
      assertConnectionIdentity(await readConnectionEntity(q, selection.entityId, "authority"), selection.identity);
      const firms = await readConnectionEntities(q, selection.members.map((m) => m.id), "supplier");
      for (const member of selection.members) {
        const firm = firms.find((candidate) => candidate.id === member.id);
        if (!firm) throw new ConnectionError("Entitatea nu mai este disponibilă. Caută din nou instituția sau firma.", 404);
        assertConnectionIdentity(firm, member.identity);
      }
      const ids = selection.members.map((m) => m.id), year = q`substr(finalization_date,1,4)`;
      const mine = q`authority_id=${selection.entityId} and supplier_id=any(${ids}::bigint[]) and closing_value>0
        and ${input.yearFrom !== undefined ? q`${year} >= ${String(input.yearFrom)}` : q`true`}
        and ${input.yearTo !== undefined ? q`${year} <= ${String(input.yearTo)}` : q`true`}`;
      const sums = (value: ReturnType<DbSql>) => q`trim_scale(coalesce(sum(${value}),0))::text "seapExact", trim_scale(coalesce(sum(${adjustedValueSql(q, value, year)}),0))::text "realExact"`;
      const whole = q`coalesce(contract_value_full,closing_value)`;
      const da = q`select 'da'::text src, null::text "contractId", count(*)::int "rows", ${sums(q`closing_value`)}
        from marts.da_transactions where ${mine} and closing_value<=${DA_PLAFOND_RON}`;
      // A contract with one winner is one firm's alone; one with several winners comes once per winner among the firms.
      const contracts = q`select 'contracts'::text src, null::text "contractId", count(*)::int "rows", ${sums(q`closing_value`)}
        from marts.contract_transactions where ${mine} and n_winners<=1
        union all select 'contracts'::text, contract_id::text, 1, trim_scale(${whole})::text, trim_scale(${adjustedValueSql(q, whole, year)})::text
        from marts.contract_transactions where ${mine} and n_winners>1`;
      const rows = await (input.dataset === "da" ? q`${da}` : input.dataset === "contracts" ? q`${contracts}` : q`${da} union all ${contracts}`);
      return { ...connectionUnion(rows as unknown as ConnectionUnionRow[]), checkpoint: { id: checkpoint.id } };
    }, input.checkpointId);
  } catch (error) {
    if (error instanceof MonitoringRefreshUnavailableError) throw unavailable(error);
    throw error;
  }
}
