import { JOINT_COLUMN_COMMENTS, JOINT_ROLLUP_COLUMNS, jointContractInputs, jointContractRows, jointDirectInputs, type DbSql } from "@seap/db";
type TransactionSql = Parameters<Parameters<DbSql["begin"]>[1]>[0];

/** How many entities of a role each order keeps. The web reads at most this many (apps/web/lib/ask/rollups.ts TOP_ENTITIES_KEPT). */
export const TOP_ENTITIES_KEPT = 2000;

/**
 * marts.agg_top_entities: the unfiltered national rankings of Ask, per role (both channels, closing_value > 0;
 * v_plaf/n_plaf with the 2M DA analysis ceiling, v_all/n_all without).
 *
 * County is the entity's own (entity_profile, as the live table path shows it), never derived from the transactions:
 * their county is the buying authority's, so max() over a supplier's rows picked whichever buyer county sorts last
 * (audit F16: Alliance Healthcare 2128212 shown as Vrancea instead of Bucuresti).
 *
 * Contracts with several winners (owner, 15 December 2026; packages/db/src/joint-contracts.ts): beside each sum of
 * shares the row carries vj_part, vj_full, nj and nc with the sum's suffix (a contract is never above the DA ceiling,
 * so the two suffixes differ only in nc). A firm's own total is what it won alone plus the whole value of what it won
 * with other winners (v - vj_part + vj_full), and firms are ranked by it, so the table keeps, per role, the first
 * TOP_ENTITIES_KEPT by that total (firms) and by the number of contracts and direct acquisitions (institutions: nc),
 * as well as the first by the sum of shares and by rows that it always kept: every earlier reader still finds its rows.
 */
export async function buildAggTopEntities(q: TransactionSql): Promise<number> {
  await q`drop table if exists marts.agg_top_entities`;
  const created = await q`
    create table marts.agg_top_entities as
    with base as (
      select authority_id eid, 'authority'::text role, authority_name nm,
             closing_value cv, (closing_value <= 2000000) plaf, ${jointDirectInputs(q)}
      from marts.da_transactions where closing_value > 0
      union all
      select ct.authority_id, 'authority', ct.authority_name, ct.closing_value, true, ${jointContractInputs(q)}
      from ${jointContractRows(q)} where ct.closing_value > 0
      union all
      select supplier_id, 'supplier', supplier_name, closing_value, (closing_value <= 2000000), ${jointDirectInputs(q)}
      from marts.da_transactions where closing_value > 0
      union all
      select ct.supplier_id, 'supplier', ct.supplier_name, ct.closing_value, true, ${jointContractInputs(q)}
      from ${jointContractRows(q)} where ct.closing_value > 0
    ), g as (
      select role, eid, max(nm) nm,
             coalesce(sum(cv) filter (where plaf), 0) v_plaf, count(*) filter (where plaf) n_plaf,
             coalesce(sum(cv), 0) v_all, count(*) n_all,
             coalesce(sum(jp), 0) vj_part, coalesce(sum(jf), 0) vj_full, count(jp) nj,
             count(*) filter (where plaf) - count(jp) + coalesce(sum(jw), 0) nc_plaf,
             count(*) - count(jp) + coalesce(sum(jw), 0) nc_all
      from base where eid is not null group by role, eid
    )
    select r.role, r.eid, r.nm, ep.county, r.v_plaf, r.n_plaf, r.v_all, r.n_all,
           r.vj_part vj_part_plaf, r.vj_full vj_full_plaf, r.nj nj_plaf, r.nc_plaf,
           r.vj_part vj_part_all, r.vj_full vj_full_all, r.nj nj_all, r.nc_all
    from (
      select g.*, row_number() over (partition by role order by v_plaf desc, eid) rv,
                  row_number() over (partition by role order by n_all desc, eid) rn,
                  row_number() over (partition by role order by v_plaf - vj_part + vj_full desc, eid) rw,
                  row_number() over (partition by role order by nc_all desc, eid) rc
      from g
    ) r
    left join marts.entity_profile ep on ep.entity_id = r.eid and ep.role = r.role
    where r.rv <= ${TOP_ENTITIES_KEPT}::int or r.rn <= ${TOP_ENTITIES_KEPT}::int
       or (r.role = 'supplier' and r.rw <= ${TOP_ENTITIES_KEPT}::int)
       or (r.role = 'authority' and r.rc <= ${TOP_ENTITIES_KEPT}::int)
  `;
  await q`alter table marts.agg_top_entities add primary key (role, eid)`;
  for (const column of JOINT_ROLLUP_COLUMNS) for (const suffix of ["_plaf", "_all"])
    await q.unsafe(`comment on column marts.agg_top_entities.${column}${suffix} is '${JOINT_COLUMN_COMMENTS[column].replace(/'/g, "''")}'`);
  return created.count;
}
