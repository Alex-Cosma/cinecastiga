import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { countedDa, createDb } from '@seap/db';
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

  it('the transactions mart holds the counted notices, on their publication day, under their negative key', async () => {
    await insert('da-award-list:v1', page([item(501), item(502), item(503, { awardedValue: 2500000 })]));
    await insert('da-award-list:v1', page([item(502)], true));
    await runNormalize(connection!.db, q(), { only: 'da-award-list:v1' });
    const rollback = Error('rollback mart fixture');
    await expect(q().begin(async (tx) => {
      await buildTransactionMarts(tx);
      expect(await tx`select sicap_da_id::int sid, award_notice_id::int id, da_code, finalization_date, closing_value::float v, value_suspect, da_flags
        from marts.da_transactions where award_notice_id is not null order by 2`).toEqual([
        { sid: -501, id: 501, da_code: 'DAN501', finalization_date: '2025-06-12 10:00', v: 100, value_suspect: false, da_flags: null },
        { sid: -503, id: 503, da_code: 'DAN503', finalization_date: '2025-06-12 10:00', v: 2500000, value_suspect: true, da_flags: null },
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
