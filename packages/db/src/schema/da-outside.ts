import {sql} from 'drizzle-orm';
import {bigint,boolean,check,index,numeric,text} from 'drizzle-orm/pg-core';
import {martsSchema} from './marts.js';

/** Direct acquisitions outside the totals, one row each: listed on an institution's and a firm's page with the reason
 * (src/da-outside.ts buildDaOutsideTotals, migration 0134). Written again by every processing run. */
export const daOutsideTotals=martsSchema.table('da_outside_totals',{
 /** The public id (/achizitii/<id>); negative for an award notice. */
 sicapDaId:bigint('sicap_da_id',{mode:'bigint'}).primaryKey(),
 authorityId:bigint('authority_id',{mode:'bigint'}).notNull(),supplierId:bigint('supplier_id',{mode:'bigint'}),
 authorityName:text('authority_name'),supplierName:text('supplier_name'),
 title:text('title'),cpvCode:text('cpv_code'),cpvName:text('cpv_name'),acquisitionType:text('acquisition_type'),
 valueRon:numeric('value_ron'),
 /** 'YYYY-MM-DD' in Romanian time: the catalogue's finalization or the notice's publication. */
 recordDate:text('record_date'),
 offline:boolean('offline').notNull(),
 /** Why it is out: DA_OUTSIDE_REASONS. */
 reason:text('reason').notNull(),
 /** The public id of the acquisition it repeats or that corrects it. */
 refDaId:bigint('ref_da_id',{mode:'bigint'}),
 /** The public id of the contract it repeats (/contracte/<id>). */
 refContractNatId:bigint('ref_contract_nat_id',{mode:'bigint'}),
 /** The administrator's written reason. */
 note:text('note'),
},t=>[
 check('da_outside_totals_reason',sql`${t.reason} in ('no_value','over_bound','corrected','republished','aberrant','contract_repeat','catalog_twin','catalog_list','contract_twin')`),
 index('dot_authority_idx').on(t.authorityId,t.recordDate),index('dot_supplier_idx').on(t.supplierId,t.recordDate),
]);
