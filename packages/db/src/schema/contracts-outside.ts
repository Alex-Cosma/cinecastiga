import {bigint,index,integer,numeric,primaryKey,text} from 'drizzle-orm/pg-core';
import {martsSchema} from './marts.js';

/** Framework agreements and publications under review, one row per publication and winner: listed on an institution's
 * and a firm's page, outside every total (src/contracts-outside.ts buildContractsOutsideTotals, migration 0122).
 * Written again by every processing run. */
export const contractsOutsideTotals=martsSchema.table('contracts_outside_totals',{
 contractId:bigint('contract_id',{mode:'bigint'}).notNull(),
 supplierId:bigint('supplier_id',{mode:'bigint'}).notNull(),
 /** The publication's public id in SEAP (the address of its page on the site). */
 natId:bigint('nat_id',{mode:'bigint'}),
 caNoticeId:bigint('ca_notice_id',{mode:'bigint'}),noticeNo:text('notice_no'),
 authorityId:bigint('authority_id',{mode:'bigint'}).notNull(),
 authorityName:text('authority_name'),supplierName:text('supplier_name'),
 title:text('title'),cpvCode:text('cpv_code'),cpvName:text('cpv_name'),procedureType:text('procedure_type'),
 /** The value as declared, whole: never a winner's share. */
 valueRon:numeric('value_ron').notNull(),nWinners:integer('n_winners').notNull().default(1),
 /** 'YYYY-MM-DD', or null when the source date is not plausible. */
 contractDate:text('contract_date'),
 /** 'framework', or why the publication is under review (contractReviewReason). */
 kind:text('kind').notNull(),
},t=>[primaryKey({columns:[t.contractId,t.supplierId]}),
 index('cot_authority_idx').on(t.authorityId,t.contractDate),index('cot_supplier_idx').on(t.supplierId,t.contractDate)]);
