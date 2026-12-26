import {sql} from 'drizzle-orm';
import {bigint,boolean,check,integer,numeric,text,timestamp} from 'drizzle-orm/pg-core';
import {appSchema} from './app.js';
import {martsSchema} from './marts.js';

/** An administrator's decision, or a proposal waiting for one, on the value of a direct acquisition, by its public id
 * (the one in /achizitii/<id>; migration 0132). */
export const daValueDecisions=appSchema.table('da_value_decisions',{
 sicapDaId:bigint('sicap_da_id',{mode:'bigint'}).primaryKey(),
 proposal:text('proposal'),decision:text('decision'),
 /** Why it is out: 'corrected', 'republished', 'aberrant' or 'contract_repeat'. */
 reason:text('reason'),
 /** The written reason, shown on the site. */
 note:text('note').notNull(),
 /** The public id of the acquisition that corrects or repeats this one. */
 evidenceDaId:bigint('evidence_da_id',{mode:'bigint'}),
 sourceUrl:text('source_url'),
 proposedBy:text('proposed_by'),decidedBy:text('decided_by'),
 decidedAt:timestamp('decided_at',{withTimezone:true}),
},t=>[
 check('da_value_decision',sql`${t.decision} in ('exclude','keep')`),
 check('da_value_proposal',sql`${t.proposal} in ('exclude','keep')`),
 check('da_value_reason',sql`${t.reason} in ('corrected','republished','aberrant','contract_repeat')`),
 check('da_value_some_answer',sql`${t.decision} is not null or ${t.proposal} is not null`),
 check('da_value_excluded_reason',sql`coalesce(${t.decision}, ${t.proposal}) <> 'exclude' or ${t.reason} is not null`),
]);

/** Every otherwise counted direct acquisition above the review floor and every one with a decision or a proposal, as
 * the last processing run saw it, with the evidence about its value (src/da-value-review.ts). */
export const daValueReview=martsSchema.table('da_value_review',{
 sicapDaId:bigint('sicap_da_id',{mode:'bigint'}).primaryKey(),
 valueRon:numeric('value_ron').notNull(),
 /** Out of the totals by this run's reading of the decisions. */
 held:boolean('held').notNull(),
 decision:text('decision'),reason:text('reason'),
 /** The pair's other counted records at or under the floor, and the largest of them or of the pair's contracts. */
 pairN:integer('pair_n').notNull().default(0),pairMax:numeric('pair_max'),
 authorityBestYear:numeric('authority_best_year'),supplierBestTurnover:numeric('supplier_best_turnover'),
 estimateRon:numeric('estimate_ron'),
 /** The same pair's record at a value `twinFactor` times smaller. */
 twinDaId:bigint('twin_da_id',{mode:'bigint'}),twinFactor:integer('twin_factor'),
 /** A notice of the same institution whose object names this acquisition's number. */
 correctionDaId:bigint('correction_da_id',{mode:'bigint'}),
 /** For a published notice: the nearest counted contract of the pair with exactly this value (its public id) and the
  * days between the two (migration 0136). */
 contractTwinNatId:bigint('contract_twin_nat_id',{mode:'bigint'}),contractTwinDays:integer('contract_twin_days'),
 firstSeenAt:timestamp('first_seen_at',{withTimezone:true}).notNull().defaultNow(),
},t=>[
 check('da_value_review_decision',sql`${t.decision} in ('exclude','keep')`),
 check('da_value_review_reason',sql`${t.reason} in ('corrected','republished','aberrant','contract_repeat')`),
 check('da_value_review_held',sql`${t.held} = coalesce(${t.decision} = 'exclude', false)`),
]);
