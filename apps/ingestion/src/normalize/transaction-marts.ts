import {buildAskRollups,buildEntityPackages,buildMapCpvRollup,createTransactionMartBuildIndexes,dropTransactionMartBuildIndexes,ensureTransactionMartIndexes,goodsPurchase,packagePurchases,type DbSql} from '@seap/db';
import {buildAggMapCounty} from './agg-map-county.js';
type TransactionSql=Parameters<Parameters<DbSql['begin']>[1]>[0];

/** Daily procurement read models; uses the retained flags without recomputing CRI. */
export async function buildTransactionMarts(q:TransactionSql){
    // Calendar days/years must match SEAP detail pages in Romanian time.
    await q`set local time zone 'Europe/Bucharest'`;
    // ── da_transactions (per-DA investigative read model) ───────────────────
    // The covering twins are built after the load, not maintained row by row.
    await dropTransactionMartBuildIndexes(q);
    // Every other secondary index too (14 November 2026: on the local copy the 20.3M-row insert took 617 s with ~10
    // indexes kept row by row, while its SELECT reads everything in 24 s): each is rebuilt after the load and the
    // da_split stamp from its own definition (pg_get_indexdef), so nothing changes but the time. The primary key stays.
    const secondary=await q`select c.relname::text name,pg_get_indexdef(i.indexrelid) definition from pg_index i join pg_class c on c.oid=i.indexrelid
      where i.indrelid=to_regclass('marts.da_transactions') and not i.indisprimary
        and not exists(select 1 from pg_constraint k where k.conindid=i.indexrelid) order by c.relname`;
    for(const index of secondary)await q.unsafe(`drop index marts.${String(index.name)}`);
    await q`truncate marts.da_transactions`;
    await q`
      insert into marts.da_transactions
        (sicap_da_id, da_code, authority_id, authority_name, supplier_id, supplier_name,
         county, cpv_code, cpv_name, acquisition_type, estimated_value_ron, closing_value,
         publication_date, finalization_date, da_flags, value_suspect, package)
      -- A recorded supplier equal to the authority (audit F12) is not a supplier:
      -- no supplier id, so no supplier total, partner or pattern; the source name stays.
      select da.sicap_da_id, da.da_code,
        da.authority_entity_id, a.name_display, nullif(da.supplier_entity_id, da.authority_entity_id), s.name_display,
        a.county, da.cpv_code, cpv.name_ro, da.acquisition_type,
        da.estimated_value_ron, da.closing_value,
        to_char(da.publication_date, 'YYYY-MM-DD HH24:MI'),
        to_char(da.finalization_date, 'YYYY-MM-DD HH24:MI'),
        fl.codes,
        -- implausible recorded value, both directions: over the 2M cap /
        -- ≥100× the estimate (thousand-separator typos: 400.000 instead of
        -- 400), or ≤1% of the estimate (symbolic 1-leu entries: a unit price
        -- or placeholder typed as the total)
        (da.closing_value is not null and (
          da.closing_value > 2000000
          or (da.estimated_value_ron is not null and da.estimated_value_ron > 0
              and (da.closing_value >= 100 * da.estimated_value_ron
                   or da.closing_value <= da.estimated_value_ron / 100))
        )),
        -- „Pachet fără detalii” (owner, 3 December 2026): goods whose every line is one package (opaque-packages.ts).
        pk.da_id is not null and ${goodsPurchase(q,q`da.acquisition_type`,q`da.cpv_code`)}
      from core.direct_acquisitions da
      left join core.entities a on a.id = da.authority_entity_id
      left join core.entities s on s.id = da.supplier_entity_id
      left join core.cpv_codes cpv on cpv.code = da.cpv_code
      left join (
        select subject_id, array_agg(flag_code) codes
        from core.flags where subject_type = 'da' group by subject_id
      ) fl on fl.subject_id = da.id
      left join (${packagePurchases(q)}) pk on pk.da_id = da.id
      where da.state = 'Oferta acceptata'
    `;
    // Pair-level flags stamped onto their constituent rows: the entity page's
    // "Fracționare sub prag" table filter must surface the acquisitions that
    // make up the flagged pattern, excluding unknown types, other CPV classes
    // and purchases at/above their own applicable ceiling.
    await q`
      update marts.da_transactions dt
      set da_flags = array_append(coalesce(dt.da_flags, '{}'), 'da_split')
      from core.flags f
      where f.flag_code = 'da_split' and f.subject_type = 'pair'
        and f.subject_id = dt.authority_id and f.partner_id = dt.supplier_id
        and left(dt.finalization_date, 4) = f.period
        and f.evidence->'source_ids' ? dt.sicap_da_id::text
        and not ('da_split' = any(coalesce(dt.da_flags, '{}')))
    `;
    const rebuildStarted=Date.now();
    for(const index of secondary)await q.unsafe(String(index.definition));
    const rebuildIndexesMs=Date.now()-rebuildStarted;
    // Ask's county/CPV answers read these index-only; recreated here if lost.
    const createdIndexes=await ensureTransactionMartIndexes(q,'da_transactions');
    // Timed: the CPV twin (S5 PRE-trend) is a third sorted build of the 19.6M rows each night.
    const indexStarted=Date.now();
    const buildIndexes=await createTransactionMartBuildIndexes(q);
    const buildIndexesMs=Date.now()-indexStarted;

    // ── agg_* (bare-query shortcuts for the ask engine) ─────────────────────
    // Precomputed answers for completely unfiltered national questions (map,
    // top entities, total, per-year) over BOTH channels. Must mirror the ask
    // engine's live semantics exactly: closing_value > 0, and the 2M DA
    // plausibility plafond as the _plaf variants (contracts always count).
    // Runs here (not in normalize/marts) because da_transactions is final
    // only after this stage.
    await q`
      drop table if exists marts.agg_map_county, marts.agg_top_entities,
                          marts.agg_national, marts.agg_years
    `;
    // Per buyer county, with the split by the winning firm's seat. Timed: the
    // seat split is the part of this stage that reads the seats the marts
    // stage wrote (plan F5). The county card reads agg_map_year (the Ask
    // rollups): the unfiltered card's table of before, which nothing read
    // (8.9–13.4 s a night), is dropped where an earlier build left it (S5 review).
    const mapStarted=Date.now();
    await buildAggMapCounty(q);
    const mapCountyMs=Date.now()-mapStarted;
    await q`drop table if exists marts.agg_map_county_top`;
    await q`
      create table marts.agg_national as
      select src,
             coalesce(sum(cv) filter (where plaf), 0) v_plaf, count(*) filter (where plaf) n_plaf,
             coalesce(sum(cv), 0) v_all, count(*) n_all
      from (
        select 'da'::text src, closing_value cv, (closing_value <= 2000000) plaf
        from marts.da_transactions where closing_value > 0
        union all
        select 'contracts', closing_value, true from marts.contract_transactions where closing_value > 0
      ) x group by src
    `;
    await q`alter table marts.agg_national add primary key (src)`;
    await q`
      create table marts.agg_years as
      select y,
             coalesce(sum(cv) filter (where plaf), 0) v_plaf, count(*) filter (where plaf) n_plaf,
             coalesce(sum(cv), 0) v_all, count(*) n_all
      from (
        select substr(finalization_date, 1, 4) y, closing_value cv, (closing_value <= 2000000) plaf
        from marts.da_transactions where closing_value > 0
        union all
        select substr(finalization_date, 1, 4), closing_value, true
        from marts.contract_transactions where closing_value > 0
      ) x where y is not null group by y
    `;
    await q`alter table marts.agg_years add primary key (y)`;
    // County is the entity's own (entity_profile, as the live table path
    // shows it), never derived from the transactions: their county is the
    // buying authority's, so max() over a supplier's rows picked whichever
    // buyer county sorts last (audit F16: Alliance Healthcare 2128212 shown
    // as Vrancea instead of Bucuresti).
    await q`
      create table marts.agg_top_entities as
      with base as (
        select authority_id eid, 'authority'::text role, authority_name nm,
               closing_value cv, (closing_value <= 2000000) plaf
        from marts.da_transactions where closing_value > 0
        union all
        select authority_id, 'authority', authority_name, closing_value, true
        from marts.contract_transactions where closing_value > 0
        union all
        select supplier_id, 'supplier', supplier_name, closing_value, (closing_value <= 2000000)
        from marts.da_transactions where closing_value > 0
        union all
        select supplier_id, 'supplier', supplier_name, closing_value, true
        from marts.contract_transactions where closing_value > 0
      ), g as (
        select role, eid, max(nm) nm,
               coalesce(sum(cv) filter (where plaf), 0) v_plaf, count(*) filter (where plaf) n_plaf,
               coalesce(sum(cv), 0) v_all, count(*) n_all
        from base where eid is not null group by role, eid
      )
      select r.role, r.eid, r.nm, ep.county, r.v_plaf, r.n_plaf, r.v_all, r.n_all from (
        select g.*, row_number() over (partition by role order by v_plaf desc, eid) rv,
                    row_number() over (partition by role order by n_all desc, eid) rn
        from g
      ) r
      left join marts.entity_profile ep on ep.entity_id = r.eid and ep.role = r.role
      where r.rv <= 2000 or r.rn <= 2000
    `;
    await q`alter table marts.agg_top_entities add primary key (role, eid)`;
    // Rollups for the filtered national questions (same population, exact sums).
    const rollups=await buildAskRollups(q);
    // /harta (owner, 6 November 2026): every institution's rows by year, channel and CPV division; after the rollups,
    // whose agg_cpv_year oid it records for the web's probe (map-rollup.ts).
    const mapCpvStarted=Date.now();
    const mapCpvRows=await buildMapCpvRollup(q);
    const mapCpvMs=Date.now()-mapCpvStarted;

    // The packages by institution and firm (owner, 3 December 2026), from the rows just written.
    const packagesStarted=Date.now();
    const entityPackages=await buildEntityPackages(q);
    const entityPackagesMs=Date.now()-packagesStarted;

    // Same publication transaction as the daily sources; retained risk is not recalculated.
    await q`refresh materialized view marts.signal_lookup`;
    await q`analyze marts.signal_lookup`;
    const [row]=await q`select count(*)::int n from marts.da_transactions`;
    return {daTransactions:Number(row!.n),createdIndexes,buildIndexes,buildIndexesMs,rebuildIndexes:secondary.length,rebuildIndexesMs,rollups:rollups.rows,mapCountyMs,mapYearMs:rollups.mapYearMs,yearKeysMs:rollups.yearKeysMs,kindYearMs:rollups.kindYearMs,kindMonthMs:rollups.kindMonthMs,mapCpvRows,mapCpvMs,entityPackages,entityPackagesMs};
}
export async function runTransactionMarts(sql:DbSql,opts:{log?:(message:string)=>void}={}){
 const report=await sql.begin(q=>buildTransactionMarts(q));
 opts.log?.(`transaction marts: da_transactions=${report.daTransactions} agg_entity_year=${report.rollups.agg_entity_year} agg_pair_year=${report.rollups.agg_pair_year} agg_cpv_year=${report.rollups.agg_cpv_year} agg_entity_month=${report.rollups.agg_entity_month} agg_county_month=${report.rollups.agg_county_month} agg_months=${report.rollups.agg_months} agg_national_mix=${report.rollups.agg_national_mix} agg_map_year=${report.rollups.agg_map_year} agg_da_year_keys=${report.rollups.agg_da_year_keys} agg_entity_kind_year=${report.rollups.agg_entity_kind_year} agg_entity_kind_month=${report.rollups.agg_entity_kind_month} agg_pair_kind_year=${report.rollups.agg_pair_kind_year} agg_mix_employees=${report.rollups.agg_mix_employees} build indexes ${report.buildIndexesMs} ms, rebuilt ${report.rebuildIndexes} indexes ${report.rebuildIndexesMs} ms, agg_map_county ${report.mapCountyMs} ms, agg_map_year ${report.mapYearMs} ms, agg_da_year_keys ${report.yearKeysMs} ms, agg_entity_kind_year ${report.kindYearMs} ms, agg_entity_kind_month + agg_pair_kind_year ${report.kindMonthMs} ms, agg_authority_cpv_year=${report.mapCpvRows} ${report.mapCpvMs} ms, entity_packages=${report.entityPackages} ${report.entityPackagesMs} ms`);
 if(report.createdIndexes.length)opts.log?.(`transaction marts: recreated missing indexes ${report.createdIndexes.join(', ')}`);
 // After the commit (VACUUM cannot run in a transaction), before the site
 // reopens: the reload leaves no page all-visible, so until autovacuum (cost
 // limited, minutes later) every index-only answer (the covering county/CPV
 // indexes, the twins of named entities) reads the heap for each entry, and
 // the da_split UPDATE leaves its old rows behind. Also fresh statistics.
 // Local copy of 4.8 GB (24 October 2026): 15 s, 98.4% of the pages
 // all-visible after; the index pass is skipped while the old rows sit on
 // fewer than 2% of the pages (1.6%), and the next VACUUM removes them.
 const started=Date.now();
 await sql.unsafe('vacuum (analyze) marts.da_transactions');
 const vacuumMs=Date.now()-started;
 opts.log?.(`transaction marts: vacuum analyze da_transactions ${vacuumMs} ms`);
 return {...report,vacuumMs};
}
