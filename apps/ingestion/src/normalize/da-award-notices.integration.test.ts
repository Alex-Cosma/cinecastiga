import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildDaOutsideTotals, buildDaValueReview, countedDa, createDb } from '@seap/db';
import { runNormalize } from './pipeline.js';
import { linkDaAwardCatalogTwins, linkDaAwardContractTwins } from './da-award-notices.js';
import { buildTransactionMarts } from './transaction-marts.js';

// Award notices of direct acquisitions (owner, 17 December 2026): a page of SEAP's list becomes one row per notice,
// keyed apart from the catalogue; a repeat of a catalogue acquisition stays out of the totals.
const url = process.env.TEST_DATABASE_URL;
if (url && !/^seap_test_[a-z0-9_]+$/.test(new URL(url).pathname.slice(1))) throw Error('Dedicated test database required');
const connection = url ? createDb(url) : null;
const clean = async () => { if (connection) await connection.sql`truncate core.quarantine,core.normalize_watermarks,core.da_items,core.direct_acquisitions,core.da_award_online,core.entity_sicap_ids,core.entities,raw.raw_documents restart identity cascade`; };
// Leave nothing behind: other suites of the same database read these tables.
afterAll(async () => { await clean(); await connection?.sql.end(); });

// Checksum-valid fiscal codes (fixtures only).
const AUTHORITY = '4305857', SUPPLIER = '14399840', OTHER = '18547290';
const item = (id: number, extra: Record<string, unknown> = {}) => ({
  daAwardNoticeId: id, noticeNo: `DAN${id}`, contractingAuthority: `${AUTHORITY} Primaria Exemplu`,
  supplier: `RO ${SUPPLIER} Firma Exemplu SRL`, awardedValue: 100, cpvCode: '15511000-3 - Lapte (Rev.2)',
  cpvCategory: 'AGRICULTURA SI ALIMENTATIE', contractObject: `Obiect ${id}`, publicationDate: '2025-06-12T10:00:00+03:00',
  sysNoticeState: { id: 2, text: 'Publicat' }, ...extra,
});
const page = (items: unknown[], online = false) => ({
  request: { pageIndex: 0, pageSize: 100, publicationDateStart: '2025-06-12', publicationDateEnd: '2025-06-12', isOnline: online ? true : null },
  answer: { items, total: items.length, searchTooLong: false },
});

describe.skipIf(!connection)('da-award-list:v1', () => {
  const q = () => connection!.sql;
  beforeEach(clean);
  let n = 0;
  const insert = async (version: string, payload: unknown) => {
    n++;
    await q()`insert into raw.raw_documents(source,external_id,endpoint_version,content_hash,payload) values('fixture',${`fixture:${n}`},${version},${`fixture:${n}`},${JSON.stringify(payload)}::jsonb)`;
  };
  const counted = async () => (await q()`select award_notice_id::int id from core.direct_acquisitions da
    where award_notice_id is not null and ${countedDa(q())} order by 1`).map((r) => r.id);

  it('loads one row per notice, keyed apart from the catalogue, the latest page winning', async () => {
    await insert('da-award-list:v1', page([item(101, { awardedValue: 50 }), item(102)]));
    await insert('da-award-list:v1', page([item(101, { awardedValue: 70 }), item(101, { awardedValue: 75 })]));
    const report = await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    expect(report.quarantined).toBe(0);
    const rows = await q()`select sicap_da_id::int sid, award_notice_id::int id, da_code, closing_value::float v, state,
      contract_object, cpv_raw cpv_code, finalization_date, a.cui_canonical a_cui, s.cui_canonical s_cui
      from core.direct_acquisitions d join core.entities a on a.id=d.authority_entity_id join core.entities s on s.id=d.supplier_entity_id order by 2`;
    expect(rows).toEqual([
      { sid: -101, id: 101, da_code: 'DAN101', v: 75, state: 'Publicat', contract_object: 'Obiect 101', cpv_code: '15511000-3 - Lapte (Rev.2)', finalization_date: null, a_cui: AUTHORITY, s_cui: SUPPLIER },
      { sid: -102, id: 102, da_code: 'DAN102', v: 100, state: 'Publicat', contract_object: 'Obiect 102', cpv_code: '15511000-3 - Lapte (Rev.2)', finalization_date: null, a_cui: AUTHORITY, s_cui: SUPPLIER },
    ]);
    expect(await q()`select count(*)::int n from core.entities`).toEqual([{ n: 2 }]);
    expect(await counted()).toEqual([101, 102]);
  });

  it('a notice SEAP lists under its catalogue filter stays out of the totals', async () => {
    await insert('da-award-list:v1', page([item(201), item(202)]));
    await insert('da-award-list:v1', page([item(202)], true));
    await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    expect(await q()`select notice_id::int id, publication_day::text pday from core.da_award_online`).toEqual([{ id: 202, pday: '2025-06-12' }]);
    expect(await counted()).toEqual([201]);
  });

  it('a notice repeating an accepted catalogue record of the same parties and value is linked one to one', async () => {
    await insert('da-award-list:v1', page([item(301, { awardedValue: 688 }), item(302, { awardedValue: 688 }), item(303, { awardedValue: 999 }),
      item(304, { awardedValue: 688, supplier: `RO ${OTHER} Alta Firma SRL` })]));
    await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    const [ids] = await q()`select (select id from core.entities where cui_canonical=${AUTHORITY}) a, (select id from core.entities where cui_canonical=${SUPPLIER}) s`;
    const catalog = async (sid: number, value: number, finalized: string, state = 'Oferta acceptata') =>
      q()`insert into core.direct_acquisitions(sicap_da_id,authority_entity_id,supplier_entity_id,closing_value,finalization_date,state)
        values(${sid},${ids!.a},${ids!.s},${value},${finalized},${state})`;
    await catalog(9001, 688, '2025-04-28T10:00:00+03:00');
    await catalog(9002, 999, '2025-01-01T10:00:00+02:00'); // more than 60 days before
    await catalog(9003, 999, '2025-06-10T10:00:00+03:00', 'Oferta refuzata');
    expect(await linkDaAwardCatalogTwins(q())).toBe(1);
    expect(await q()`select award_notice_id::int id, catalog_twin_da_id::int twin from core.direct_acquisitions
      where award_notice_id is not null order by 1`).toEqual([
      { id: 301, twin: 9001 }, { id: 302, twin: null }, { id: 303, twin: null }, { id: 304, twin: null },
    ]);
    expect(await counted()).toEqual([302, 303, 304]);
    // Idempotent; and a link that no longer holds is cleared.
    expect(await linkDaAwardCatalogTwins(q())).toBe(0);
    await q()`update core.direct_acquisitions set closing_value=687 where sicap_da_id=9001`;
    expect(await linkDaAwardCatalogTwins(q())).toBe(1);
    expect(await counted()).toEqual([301, 302, 303, 304]);
  });

  // Owner, 20 December 2026: a notice that repeats a contract published under its procedure is not counted.
  it('a notice repeating a counted contract of the same parties and value, days apart, is linked one to one', async () => {
    await insert('da-award-list:v1', page([item(601, { awardedValue: 5000 }), item(602, { awardedValue: 5000 }), item(603, { awardedValue: 900 }),
      item(604, { awardedValue: 7000 }), item(605, { awardedValue: 5000, supplier: `RO ${OTHER} Alta Firma SRL` }), item(606, { awardedValue: 8000 })]));
    await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    const [ids] = await q()`select (select id from core.entities where cui_canonical=${AUTHORITY}) a, (select id from core.entities where cui_canonical=${SUPPLIER}) s`;
    const rollback = Error('rollback contract fixture');
    await expect(q().begin(async (tx) => {
      await tx`truncate marts.contract_transactions`;
      // The notices were published on 12 June 2025.
      await tx`insert into marts.contract_transactions(contract_id,supplier_id,authority_id,closing_value,contract_value_full,n_winners,finalization_date) values
        (71,${ids!.s},${ids!.a},5000,5000,1,'2025-06-05'),
        (72,${ids!.s},${ids!.a},900,900,1,'2025-06-05'),
        (73,${ids!.s},${ids!.a},3500,7000,2,'2025-06-20'),
        (74,${ids!.s},${ids!.a},5000,5000,1,'2025-04-01'),
        (75,${ids!.s},${ids!.a},8000,8000,1,null)`;
      const links = () => tx`select award_notice_id::int id, contract_twin_id::int twin from core.direct_acquisitions where award_notice_id is not null order by 1`;
      const countedIds = async () => (await tx`select award_notice_id::int id from core.direct_acquisitions da
        where award_notice_id is not null and ${countedDa(tx)} order by 1`).map((r) => r.id);
      // 601 and 602 both equal contract 71: one of them is it. 603 is under 1,000 lei. 604 equals the whole value of a
      // contract with two winners. 605 is another firm's. 606 equals a contract without a date. 74 is 72 days before.
      expect(await linkDaAwardContractTwins(tx)).toBe(2);
      expect(await links()).toEqual([{ id: 601, twin: 71 }, { id: 602, twin: null }, { id: 603, twin: null }, { id: 604, twin: 73 },
        { id: 605, twin: null }, { id: 606, twin: null }]);
      expect(await countedIds()).toEqual([602, 603, 605, 606]);
      // Idempotent; and a link that no longer holds is cleared.
      expect(await linkDaAwardContractTwins(tx)).toBe(0);
      await tx`update marts.contract_transactions set closing_value=4999, contract_value_full=4999 where contract_id=71`;
      expect(await linkDaAwardContractTwins(tx)).toBe(1);
      expect(await countedIds()).toEqual([601, 602, 603, 605, 606]);
      // A notice that already repeats a catalogue record is not compared with contracts.
      await tx`update core.direct_acquisitions set catalog_twin_da_id=1 where award_notice_id=604`;
      expect(await linkDaAwardContractTwins(tx)).toBe(1);
      expect((await links()).find((r) => r.id === 604)).toEqual({ id: 604, twin: null });
      throw rollback;
    })).rejects.toBe(rollback);
  });

  // Owner, 21 December 2026: a direct acquisition of any size counts unless an administrator takes it out; the review
  // gathers what speaks for or against the value of the ones worth a look.
  it('the value review holds what an administrator excluded and gathers the evidence for the rest', async () => {
    await insert('da-award-list:v1', page([item(701, { awardedValue: 3_000_000 }), item(702, { awardedValue: 289_000_000 }),
      item(703, { awardedValue: 289_000 }), item(70004, { awardedValue: 5_000_000 }),
      item(705, { awardedValue: 5000, contractObject: 'Becuri - anulare a notificarii nr dan70004 la care a fost trecuta eronat valoarea' }),
      item(706, { awardedValue: 900 }), item(707, { awardedValue: 4_000_000 })]));
    await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    const [ids] = await q()`select (select id from core.entities where cui_canonical=${AUTHORITY}) a, (select id from core.entities where cui_canonical=${SUPPLIER}) s`;
    const rollback = Error('rollback value review fixture');
    await expect(q().begin(async (tx) => {
      await tx`set local time zone 'Europe/Bucharest'`;
      await tx`truncate marts.contract_transactions, marts.da_value_review`;
      await tx`delete from app.da_value_decisions`;
      await tx`delete from reference.company_financials where cui=${SUPPLIER}`;
      await tx`insert into marts.contract_transactions(contract_id,supplier_id,authority_id,closing_value,contract_value_full,n_winners,finalization_date) values
        (81,${ids!.s},${ids!.a},1500000,1500000,1,'2024-05-01')`;
      await tx`insert into reference.company_financials(cui,year,category,source_vintage,net_turnover) values (${SUPPLIER},2023,'fixture',2024,100000),(${SUPPLIER},2024,'fixture',2025,123456)`;
      // 706 carries only a proposal; 707 is excluded.
      await tx`insert into app.da_value_decisions(sicap_da_id,proposal,decision,reason,note,decided_by) values
        (-706,'keep',null,null,'Sumă mică, de văzut.',null),
        (-707,'exclude','exclude','aberrant','Suma nu poate fi reală pentru obiect.','test')`;
      const review = () => tx`select sicap_da_id::int id, value_ron::float v, held, decision, reason, pair_n, pair_max::float pair_max,
        authority_best_year::float best_year, supplier_best_turnover::float turnover, estimate_ron::float estimate, twin_da_id::int twin,
        twin_factor factor, correction_da_id::int correction, first_seen_at = 'epoch'::timestamptz known
        from marts.da_value_review order by sicap_da_id desc`;
      expect(await buildDaValueReview(tx)).toEqual({ reviewed: 5, held: 1, added: 5 });
      // The pair's other records at or under 2,000,000 lei are 703, 705 and 706; its contract is the largest (1.5 mil).
      // The institution's best year is 2024 (the contract) against 294,900 lei of 2025.
      const evidence = { pair_n: 3, pair_max: 1500000, best_year: 1500000, turnover: 123456, estimate: null, known: true };
      expect(await review()).toEqual([
        { id: -701, v: 3000000, held: false, decision: null, reason: null, twin: null, factor: null, correction: null, ...evidence },
        { id: -702, v: 289000000, held: false, decision: null, reason: null, twin: -703, factor: 1000, correction: null, ...evidence },
        { id: -706, v: 900, held: false, decision: null, reason: null, twin: null, factor: null, correction: null, ...evidence, pair_n: 2 },
        { id: -707, v: 4000000, held: true, decision: 'exclude', reason: 'aberrant', twin: null, factor: null, correction: null, ...evidence },
        // Its number (DAN70004) is named by notice 705, which also carries the value a thousand times smaller.
        { id: -70004, v: 5000000, held: false, decision: null, reason: null, twin: -705, factor: 1000, correction: -705, ...evidence },
      ]);
      // The next run reads the decisions again: a kept one is not held, a withdrawn proposal leaves the review, and an
      // acquisition seen for the first time after the first review is dated.
      await tx`update app.da_value_decisions set decision='keep', reason=null where sicap_da_id=-707`;
      await tx`delete from app.da_value_decisions where sicap_da_id=-706`;
      await tx`insert into app.da_value_decisions(sicap_da_id,proposal,reason,note) values (-703,'exclude','republished','De probă.')`;
      expect(await buildDaValueReview(tx)).toEqual({ reviewed: 5, held: 0, added: 1 });
      const again = await review();
      expect(again.map((r) => [r.id, r.held, r.decision, r.known])).toEqual([
        [-701, false, null, true], [-702, false, null, true], [-703, false, null, false], [-707, false, 'keep', true], [-70004, false, null, true]]);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  // Owner, 24 December 2026: a notice with the value of a procedure contract of the same pair, further away than the
  // automatic rule links, is read by an administrator; taken out, it is listed with the contract it repeats.
  it('a notice equal to a procedure contract comes to the review and leaves the totals only by a decision', async () => {
    await insert('da-award-list:v1', page([item(901, { awardedValue: 250_000 }), item(902, { awardedValue: 99_000 }),
      item(903, { awardedValue: 300_000 }), item(904, { awardedValue: 180_000 })]));
    await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    const [ids] = await q()`select (select id from core.entities where cui_canonical=${AUTHORITY}) a, (select id from core.entities where cui_canonical=${SUPPLIER}) s`;
    const rollback = Error('rollback contract repeat fixture');
    await expect(q().begin(async (tx) => {
      await tx`set local time zone 'Europe/Bucharest'`;
      await tx`truncate marts.contract_transactions, marts.da_value_review`;
      await tx`delete from app.da_value_decisions`;
      const contracts = await tx`insert into core.contracts(raw_id, ca_notice_contract_id)
        select (select min(id) from raw.raw_documents), nat from unnest(array[990901, 990902, 990903, 990904, 990905]::bigint[]) nat
        returning id, ca_notice_contract_id::int nat`;
      const id = (nat: number) => contracts.find((c) => c.nat === nat)!.id;
      // The notices are published on 12 June 2025. 901 has two contracts of its value: 131 days before (the nearest,
      // the one shown) and 357 days before. 902 is under 100,000 lei, the contract of 903 is 407 days away and the
      // contract beside 904 differs by half a leu: none of the three is in the review.
      await tx`insert into marts.contract_transactions(contract_id,supplier_id,authority_id,closing_value,contract_value_full,n_winners,finalization_date) values
        (${id(990901)},${ids!.s},${ids!.a},250000,250000,1,'2025-02-01'), (${id(990902)},${ids!.s},${ids!.a},250000,250000,1,'2024-06-20'),
        (${id(990903)},${ids!.s},${ids!.a},99000,99000,1,'2025-06-01'), (${id(990904)},${ids!.s},${ids!.a},300000,300000,1,'2024-05-01'),
        (${id(990905)},${ids!.s},${ids!.a},180000.5,180000.5,1,'2025-06-01')`;
      const review = () => tx`select sicap_da_id::int id, held, reason, contract_twin_nat_id::int contract, contract_twin_days days
        from marts.da_value_review order by sicap_da_id desc`;
      expect(await buildDaValueReview(tx)).toEqual({ reviewed: 1, held: 0, added: 1 });
      expect(await review()).toEqual([{ id: -901, held: false, reason: null, contract: 990901, days: 131 }]);
      expect(await buildDaOutsideTotals(tx)).toEqual({ rows: 0, byValue: 0, twins: 0 });
      // Decided: the notice is held, and the list outside the totals points at the contract.
      await tx`insert into app.da_value_decisions(sicap_da_id,decision,reason,note,decided_by) values
        (-901,'exclude','contract_repeat','Același contract, anunțat a doua oară.','test')`;
      expect(await buildDaValueReview(tx)).toEqual({ reviewed: 1, held: 1, added: 0 });
      expect(await review()).toEqual([{ id: -901, held: true, reason: 'contract_repeat', contract: 990901, days: 131 }]);
      expect(await buildDaOutsideTotals(tx)).toEqual({ rows: 1, byValue: 1, twins: 0 });
      expect(await tx`select sicap_da_id::int id, reason, ref_contract_nat_id::int ref_contract, ref_da_id, note from marts.da_outside_totals`).toEqual([
        { id: -901, reason: 'contract_repeat', ref_contract: 990901, ref_da_id: null, note: 'Același contract, anunțat a doua oară.' }]);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  // Owner, 21 December 2026: what stays out of the totals is listed on the institution's and the firm's page, each
  // with its reason in a column of its own.
  it('the list outside the totals holds every acquisition no total counts, with its reason', async () => {
    await insert('da-award-list:v1', page([item(801), item(802, { awardedValue: 0 }), item(803, { awardedValue: 3_000_000 }),
      item(804, { awardedValue: 4_000_000, contractObject: '  Becuri\n  de   iluminat ' }), item(805), item(806), item(807, { awardedValue: 5000 }),
      item(808, { awardedValue: 2_500_000 }), item(809, { sysNoticeState: { id: 5, text: 'Anulat' }, awardedValue: 0 })]));
    await insert('da-award-list:v1', page([item(805)], true));
    await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    const [ids] = await q()`select (select id from core.entities where cui_canonical=${AUTHORITY}) a, (select id from core.entities where cui_canonical=${SUPPLIER}) s`;
    const rollback = Error('rollback outside fixture');
    await expect(q().begin(async (tx) => {
      await tx`set local time zone 'Europe/Bucharest'`;
      await tx`truncate marts.contract_transactions, marts.da_value_review`;
      await tx`delete from app.da_value_decisions`;
      // 804 is taken out by an administrator; 808 carries only a proposal and 803 nothing: both count, at any size.
      await tx`insert into app.da_value_decisions(sicap_da_id,proposal,decision,reason,note,evidence_da_id,decided_by) values
        (-804,'exclude','exclude','republished','Aceeași achiziție apare și la 4.000 lei.',-807,'test'),
        (-808,'exclude',null,'aberrant','De văzut.',null,null)`;
      // 806 repeats a catalogue acquisition; 807 a contract whose row is gone (no public id to point at).
      await tx`update core.direct_acquisitions set catalog_twin_da_id=4242 where award_notice_id=806`;
      await tx`update core.direct_acquisitions set contract_twin_id=999999 where award_notice_id=807`;
      await buildDaValueReview(tx);
      expect(await buildDaOutsideTotals(tx)).toEqual({ rows: 5, byValue: 2, twins: 3 });
      const listed = await tx`select sicap_da_id::int id, reason, value_ron::float v, record_date, offline, title, cpv_code, cpv_name is null no_cpv_name,
        authority_id = ${ids!.a} own_authority, supplier_id = ${ids!.s} own_supplier, authority_name, supplier_name, ref_da_id::int ref_da,
        ref_contract_nat_id::int ref_contract, note from marts.da_outside_totals order by sicap_da_id desc`;
      // The fixture database has no CPV catalogue, so a notice's code is not kept.
      const row = { record_date: '2025-06-12', offline: true, cpv_code: null, own_authority: true, own_supplier: true,
        ref_da: null, ref_contract: null, note: null };
      expect(listed.map(({ authority_name: _a, supplier_name: _s, no_cpv_name: _c, ...r }) => r)).toEqual([
        { ...row, id: -802, reason: 'no_value', v: 0, title: 'Obiect 802' },
        // The decision's kind of evidence, its written reason and the acquisition it points at; the title on one line.
        { ...row, id: -804, reason: 'republished', v: 4000000, title: 'Becuri de iluminat', ref_da: -807, note: 'Aceeași achiziție apare și la 4.000 lei.' },
        { ...row, id: -805, reason: 'catalog_list', v: 100, title: 'Obiect 805' },
        { ...row, id: -806, reason: 'catalog_twin', v: 100, title: 'Obiect 806', ref_da: 4242 },
        { ...row, id: -807, reason: 'contract_twin', v: 5000, title: 'Obiect 807' },
      ]);
      expect(listed.every((r) => typeof r.authority_name === 'string' && typeof r.supplier_name === 'string')).toBe(true);
      // Written again by every run: a withdrawn decision gives the acquisition back to the totals.
      await tx`delete from app.da_value_decisions where sicap_da_id=-804`;
      await buildDaValueReview(tx);
      expect(await buildDaOutsideTotals(tx)).toEqual({ rows: 4, byValue: 1, twins: 3 });
      expect(await tx`select reason from marts.da_outside_totals where sicap_da_id=-804`).toEqual([]);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it('the transactions mart holds the counted notices, on their publication day, under their negative key', async () => {
    await insert('da-award-list:v1', page([item(501), item(502), item(503, { awardedValue: 2500000 }), item(504, { awardedValue: 7000000 })]));
    await insert('da-award-list:v1', page([item(502)], true));
    await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    const rollback = Error('rollback mart fixture');
    await expect(q().begin(async (tx) => {
      // One of any size is in the mart (the bound of 2,000,000 lei is lifted); 504, taken out by a decision on its
      // value, is not written: marts.da_outside_totals lists it.
      await tx`truncate marts.da_value_review`;
      await tx`delete from app.da_value_decisions`;
      await tx`insert into app.da_value_decisions(sicap_da_id,proposal,decision,reason,note,decided_by) values (-504,'exclude','exclude','aberrant','De probă.','test')`;
      await tx`set local time zone 'Europe/Bucharest'`;
      expect(await buildDaValueReview(tx)).toMatchObject({ held: 1 });
      await buildTransactionMarts(tx);
      expect(await tx`select sicap_da_id::int sid, award_notice_id::int id, da_code, finalization_date, closing_value::float v, value_suspect, da_flags
        from marts.da_transactions where award_notice_id is not null order by 2`).toEqual([
        { sid: -501, id: 501, da_code: 'DAN501', finalization_date: '2025-06-12 10:00', v: 100, value_suspect: false, da_flags: null },
        { sid: -503, id: 503, da_code: 'DAN503', finalization_date: '2025-06-12 10:00', v: 2500000, value_suspect: false, da_flags: null },
      ]);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it('a page whose shape is not the list is quarantined, the cursor passing it', async () => {
    await insert('da-award-list:v1', { request: {}, answer: { items: [{ daAwardNoticeId: 'x' }], total: 1 } });
    await insert('da-award-list:v1', page([item(401)]));
    const report = await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    expect([report.processed, report.quarantined]).toEqual([1, 1]);
    expect(await counted()).toEqual([401]);
  });
});
