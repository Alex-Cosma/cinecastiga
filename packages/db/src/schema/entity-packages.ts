import {bigint,integer,numeric,primaryKey,text} from 'drizzle-orm/pg-core';
import {martsSchema} from './marts.js';

/** Per institution and per firm, by year: the counted direct purchases of goods and the packages among them
 * (src/opaque-packages.ts buildEntityPackages, migration 0121). Written again by every processing run. */
export const entityPackages=martsSchema.table('entity_packages',{
 entityId:bigint('entity_id',{mode:'bigint'}).notNull(),
 role:text('role').notNull(),year:integer('year').notNull(),
 goodsN:integer('goods_n').notNull(),goodsValue:numeric('goods_value').notNull(),
 packageN:integer('package_n').notNull(),packageValue:numeric('package_value').notNull(),
},t=>[primaryKey({columns:[t.entityId,t.role,t.year]})]);
