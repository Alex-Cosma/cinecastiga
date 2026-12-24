import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  jsonb,
  index,
  integer,
  numeric,
  pgSchema,
  primaryKey,
  real,
  smallint,
  text,
} from "drizzle-orm/pg-core";

/**
 * Gold layer: precomputed aggregates over `core`, rebuilt by the marts job
 * (truncate + recompute — marts-layer DEC-001). Written only by the ingestion
 * batch build, read by the web app. All money columns are `numeric` RON
 * (DEC-003); time grain is calendar year + overall (DEC-004).
 */
export const martsSchema = pgSchema("marts");

/** Award rows sort and display the value the signal recorded (evidence.value):
 * the notice value, or for award_single_bid with a missing notice value the
 * cited contracts' sum (audit F23). Older signals recorded the notice value.
 * A DA whose recorded supplier is its own authority has no partner (audit F12):
 * the authority is not its own supplier. */
export const SIGNAL_LOOKUP_QUERY = `
  select f.id, f.flag_code, f.subject_type, f.subject_id entity_id, f.partner_id,
    f.severity severity,
    coalesce(nullif(f.evidence->>'total',''), nullif(f.evidence->>'public_total',''), nullif(f.evidence->>'combined',''))::numeric total_ron,
    null::bigint source_id
  from core.flags f where f.triggered and f.subject_type in ('authority','supplier','pair')
  union all
  select f.id, f.flag_code, f.subject_type, da.authority_entity_id, nullif(da.supplier_entity_id, da.authority_entity_id),
    f.severity, da.closing_value, da.sicap_da_id
  from core.flags f join core.direct_acquisitions da on da.id=f.subject_id
  where f.triggered and f.subject_type='da'
  union all
  select f.id, f.flag_code, f.subject_type, aw.authority_entity_id, null::bigint,
    f.severity, coalesce(nullif(f.evidence->>'value','')::numeric, aw.ron_contract_value), aw.ca_notice_id
  from core.flags f join core.awards aw on aw.id=f.subject_id
  where f.triggered and f.subject_type='award'
`;

/** Complete lightweight signal population. Refreshed with daily transaction marts;
 * evidence stays in core.flags and is joined only after selecting a page. */
export const signalLookup = martsSchema.materializedView("signal_lookup", {
  id: bigint("id", { mode: "bigint" }),
  flagCode: text("flag_code"),
  subjectType: text("subject_type"),
  entityId: bigint("entity_id", { mode: "bigint" }),
  partnerId: bigint("partner_id", { mode: "bigint" }),
  severity: real("severity"),
  totalRon: numeric("total_ron"),
  sourceId: bigint("source_id", { mode: "bigint" }),
}).as(sql.raw(SIGNAL_LOOKUP_QUERY));

/** Headline counts + spend, per stream, per year (year NULL = overall). */
export const nationalStats = martsSchema.table(
  "national_stats",
  {
    /** 'notice' | 'award' | 'da' */
    kind: text("kind").notNull(),
    /** Calendar year (Europe/Bucharest); NULL row = all-time total. */
    year: integer("year"),
    n: integer("n").notNull(),
    totalRon: numeric("total_ron"),
  },
  // year is nullable (NULL = all-time), so it can't sit in a PK. The build
  // truncates + recomputes and emits exactly one row per (kind, year), so a
  // plain index suffices for lookups (no uniqueness enforcement needed).
  (t) => [index("national_stats_kind_year_idx").on(t.kind, t.year)],
);

/**
 * Spend by acquisition type (Furnizare/Servicii/Lucrari) per stream — the cut
 * the user's 2020 build used (contractsTotalSpendingByType). NULL type = unknown.
 */
export const spendByType = martsSchema.table(
  "spend_by_type",
  {
    /** 'award' | 'da' */
    kind: text("kind").notNull(),
    acquisitionType: text("acquisition_type"),
    n: integer("n").notNull(),
    totalRon: numeric("total_ron"),
  },
  (t) => [index("spend_by_type_idx").on(t.kind, t.acquisitionType)],
);

/** Spend by CPV division (2-digit), per stream. Treemap source. */
export const spendByCpv = martsSchema.table(
  "spend_by_cpv",
  {
    division: text("division").notNull(),
    nameRo: text("name_ro"),
    /** 'contract' | 'da' */
    kind: text("kind").notNull(),
    n: integer("n").notNull(),
    totalRon: numeric("total_ron"),
  },
  (t) => [
    primaryKey({ columns: [t.division, t.kind] }),
    index("spend_by_cpv_total_idx").on(t.totalRon),
  ],
);

/**
 * Full CPV hierarchy with rolled-up spend per node — the drill-down treemap
 * source. `level` 1 = division (2-digit root, parent NULL) → 5 = category.
 * Query `where parent_code is null` for the top ring, then by `parent_code` to
 * drill. Populated from the 2020 dump's nested nationalCpvDataSimplified; the
 * live build derives it from core CPV rollups (TODO).
 */
export const cpvTree = martsSchema.table(
  "cpv_tree",
  {
    code: text("code").primaryKey(),
    parentCode: text("parent_code"),
    level: integer("level").notNull(),
    nameRo: text("name_ro"),
    totalRon: numeric("total_ron"),
    nChildren: integer("n_children").notNull().default(0),
  },
  (t) => [
    index("cpv_tree_parent_idx").on(t.parentCode),
    index("cpv_tree_level_total_idx").on(t.level, t.totalRon),
  ],
);

/**
 * Spend by Romanian county, per role — the choropleth source. Authority-side
 * shows where public money is contracted from; supplier-side where it is won.
 * County is the denormalized `entity_profile.county` (diacritic-free SICAP form).
 */
export const spendByCounty = martsSchema.table(
  "spend_by_county",
  {
    county: text("county").notNull(),
    /** 'supplier' | 'authority' */
    role: text("role").notNull(),
    n: integer("n").notNull(),
    totalRon: numeric("total_ron"),
  },
  (t) => [primaryKey({ columns: [t.county, t.role] })],
);

/**
 * Per-entity aggregate, one row per (entity, role). An entity can be both a
 * supplier and an authority → two rows. Consortia (DEC-006): supplier totals
 * carry both `total_ron_full` (each member credited the whole contract) and
 * `total_ron_split` (contract_value / winner-count). For authorities the two
 * are equal (a buyer pays the full amount).
 */
export const entityProfile = martsSchema.table(
  "entity_profile",
  {
    entityId: bigint("entity_id", { mode: "bigint" }).notNull(),
    /** 'supplier' | 'authority' */
    role: text("role").notNull(),
    // Denormalized from core.entities so the web reads marts only (CQRS-lite —
    // no request-time join into core). Filled by the marts build.
    nameDisplay: text("name_display"),
    county: text("county"),
    /** Denormalized from core.entities so profiles can badge foreign suppliers. */
    countryCode: text("country_code"),
    isForeign: boolean("is_foreign").notNull().default(false),
    /** Legacy matched UAT (SIRUTA code) + its unsourced, mostly 2011-era population.
     *  NOT the 2021 census and not a primary-administration identity: sector
     *  subsidiaries carry whole-sector values. Public per-capita figures use the
     *  RPL 2021 catalog via apps/web/lib/ask/per-capita.ts instead. */
    uatSiruta: integer("uat_siruta"),
    population: integer("population"),
    nContracts: integer("n_contracts").notNull().default(0),
    nDas: integer("n_das").notNull().default(0),
    totalRonFull: numeric("total_ron_full"),
    /** Equal-split attribution — an ASSUMPTION (SICAP gives no per-member split). */
    totalRonSplit: numeric("total_ron_split"),
    /** Contracts with several winners (0127; owner, 15 December 2026). `total_ron_full` has always been written equal
     *  to `total_ron_split` and keeps many readers, so the whole value has its own columns: the part of
     *  `total_ron_split` that is estimated shares of such contracts, and their whole value once per row of the
     *  entity. A firm won alone `total_ron_split - joint_ron_part` and with other winners `joint_ron_full`; the
     *  latter is not additive across firms, and means nothing on an authority row. 0 where there is none. */
    jointRonPart: numeric("joint_ron_part").notNull().default("0"),
    jointRonFull: numeric("joint_ron_full").notNull().default("0"),
    /** How many of `n_contracts` have several winners. */
    nContractsJoint: integer("n_contracts_joint").notNull().default(0),
    firstActivity: text("first_activity"),
    lastActivity: text("last_activity"),
    /** MF bilanț (reference.company_financials): latest filing with an employee
     *  count, joined by a corroborated cui_canonical at build time (audit F03).
     *  Suppliers only; null = no filing (PFA, foreign, dissolved) or a CUI not
     *  corroborated by ONRC — an informative absence. */
    employees: integer("employees"),
    employeesYear: integer("employees_year"),
    netTurnover: numeric("net_turnover"),
    /** Suppliers only (F5, 0086): the oldest year among the ONRC registration
     *  numbers of a corroborated CUI, both formats (Jcc/n/yyyy and Jyyyy…).
     *  A seat move gives a new number, hence the oldest. Null = no ONRC
     *  number (foreign, not corroborated, no CUI) or a foreign seat. */
    registeredYear: integer("registered_year"),
    /** Suppliers only (0109): the oldest ONRC registration day of the same
     *  CUI (DATA_INMATRICULARE), under the rules of `registeredYear`. Null
     *  until an ONRC import that keeps the day, and where the year is null. */
    registeredOn: date("registered_on"),
    /** Suppliers only (F5, 0086): the firm's seat, in the county spelling of
     *  `county` (the buyer county of the transaction rows). The latest ONRC
     *  registration of a corroborated CUI first, else the SEAP county; null
     *  for a foreign or unknown seat. Authority rows keep it null: an
     *  authority's county is `county`. */
    seatCounty: text("seat_county"),
    /** 'onrc' | 'seap' | 'foreign'; null = seat unknown. */
    seatSource: text("seat_source"),
  },
  (t) => [
    primaryKey({ columns: [t.entityId, t.role] }),
    index("entity_profile_role_full_idx").on(t.role, t.totalRonFull),
  ],
);

/**
 * Audit F03 stopgap (option C): entities with a foreign marker whose valid
 * CUI is registered at ONRC under a name sharing a distinctive token. Only
 * these, and Romanian entities, may be joined to ONRC/MF by CUI; absence
 * means "not corroborated" (fail-closed). Rebuilt by the marts build via
 * refreshCuiCorroborations; read through cuiCorroborated (entity-registry.ts).
 */
export const cuiCorroborations = martsSchema.table("cui_corroborations", {
  entityId: bigint("entity_id", { mode: "bigint" }).primaryKey(),
  /** The cui_canonical that was corroborated; a later change invalidates the row. */
  cui: text("cui").notNull(),
  /** One ONRC name that shares a token with the entity name (for review). */
  onrcName: text("onrc_name").notNull(),
});

/** Top counterparties per entity (suppliers↔authorities). Ranked, capped. */
export const entityTopPartners = martsSchema.table(
  "entity_top_partners",
  {
    entityId: bigint("entity_id", { mode: "bigint" }).notNull(),
    /** Role of `entity_id` in the relationship: 'supplier' | 'authority'. */
    role: text("role").notNull(),
    partnerEntityId: bigint("partner_entity_id", { mode: "bigint" }).notNull(),
    rank: integer("rank").notNull(),
    n: integer("n").notNull(),
    totalRon: numeric("total_ron"),
    /** The part of `total_ron` that is estimated shares of contracts with several winners, and those contracts'
     *  whole value once per row of the pair (0127): on a firm row, what it won from this institution with other
     *  winners. `rank` stays the order of `total_ron`. */
    jointRonPart: numeric("joint_ron_part").notNull().default("0"),
    jointRonFull: numeric("joint_ron_full").notNull().default("0"),
  },
  (t) => [
    primaryKey({ columns: [t.entityId, t.role, t.partnerEntityId] }),
    index("entity_top_partners_lookup_idx").on(t.entityId, t.role, t.rank),
  ],
);

/**
 * Leaderboards: top entities per role. Institutions by `total_ron_full`. Firms (0127; owner, 15 December 2026) by
 * their own total: won alone plus the whole value of what they won with other winners
 * (`total_ron_full - joint_ron_part + joint_ron_full`, the columns of entity_profile).
 */
export const topEntities = martsSchema.table(
  "top_entities",
  {
    /** 'supplier' | 'authority' */
    role: text("role").notNull(),
    rank: integer("rank").notNull(),
    entityId: bigint("entity_id", { mode: "bigint" }).notNull(),
    totalRonFull: numeric("total_ron_full"),
    nContracts: integer("n_contracts").notNull().default(0),
    jointRonPart: numeric("joint_ron_part").notNull().default("0"),
    jointRonFull: numeric("joint_ron_full").notNull().default("0"),
    nContractsJoint: integer("n_contracts_joint").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.role, t.rank] })],
);

/**
 * Supplier concentration per contracting authority — a core watchdog signal.
 * Share math uses split attribution (reconciles to actual spend). HHI is the
 * Herfindahl index (sum of squared supplier shares, 0–1; 1 = single supplier).
 */
export const authorityConcentration = martsSchema.table(
  "authority_concentration",
  {
    authorityEntityId: bigint("authority_entity_id", {
      mode: "bigint",
    }).primaryKey(),
    distinctSuppliers: integer("distinct_suppliers").notNull(),
    topSupplierPct: numeric("top_supplier_pct"),
    hhi: numeric("hhi"),
    totalRon: numeric("total_ron"),
  },
  (t) => [index("authority_concentration_hhi_idx").on(t.hhi)],
);

/**
 * Per-entity risk profile (red-flags Phase 4). One row per (entity, role):
 * the accepted DAs of the whole archive (0 < value ≤ 2M lei; a supplier equal
 * to the authority is not a supplier). Since rf-2026.18 (1 November 2026) the
 * profile is the risk score (`score`, built by apps/ingestion/src/flags/score.ts
 * in the flag marts stage), not the binary index of DEC-003 (criteria met ÷
 * criteria applicable). Denormalized name/county so the web reads marts only.
 */
export const entityFlags = martsSchema.table(
  "entity_flags",
  {
    entityId: bigint("entity_id", { mode: "bigint" }).notNull(),
    /** 'supplier' | 'authority' */
    role: text("role").notNull(),
    nameDisplay: text("name_display"),
    cuiCanonical: text("cui_canonical"),
    county: text("county"),
    nDas: integer("n_das").notNull().default(0),
    totalRon: numeric("total_ron"),
    /** `total_ron` at the base year's prices (0126; owner, 10 December 2026): our computation, never a source
     *  value. The same acquisitions, each multiplied by the factor of its finalization year (INS annual consumer
     *  price index, compounded; packages/domain/src/price-index.ts), summed and rounded to 2 decimals; the year in
     *  progress and an undated acquisition keep their value. Null until the first full run after the migration. */
    totalRonReal: numeric("total_ron_real"),
    /** The base year `total_ron_real` was computed for. The site trusts the twin only while this equals the base
     *  year of its code (priceBaseCurrent): the profiles are rebuilt weekly, the index gains a year each January. */
    priceBaseYear: integer("price_base_year"),
    /** `log_total_ron` for the twin (0126): the scatter's x axis when sums are read at the base year's prices.
     *  Stored by PostgreSQL, so it cannot drift from total_ron_real; 0 while the twin is null. */
    logTotalRonReal: numeric("log_total_ron_real").generatedAlwaysAs(sql`log(greatest(coalesce(total_ron_real, 0), 1))`),
    /** Ask's risk scatter x axis (compile.ts, case "scatter"): the very
     * expression it binned at read time, ~0.8 s a pass on numeric. Stored by
     * PostgreSQL on every insert, so it cannot drift from total_ron (0085). */
    logTotalRon: numeric("log_total_ron").generatedAlwaysAs(sql`log(greatest(coalesce(total_ron, 0), 1))`),
    /** The risk score over 100 (rf-2026.18, 0087), kept as 0–1 so a link's
     *  criMin/criMax still selects the same percentages: cri = score / 100. */
    cri: numeric("cri"),
    /** Criteria in score_parts. */
    nFlags: integer("n_flags").notNull().default(0),
    /** The risk score shown as "70 din 100" (rf-2026.20, owner decisions of
     *  3 November 2026): 100 × (1 − Π (1 − 0.2 · F)) over the role's criterion
     *  families (packages/db/src/profile-flags.ts), rounded. 0 when nothing counts. */
    score: smallint("score").notNull().default(0),
    /** The unrounded score, for ties and the peer comparison. */
    scoreRaw: real("score_raw").notNull().default(0),
    /** { code: { x, pts, ...facts } } for each criterion that adds at least a
     *  point: the strength, its whole points of the score and the plain facts
     *  behind it ("3 grupuri, 13% din valoare"). */
    scoreParts: jsonb("score_parts").notNull().default({}),
    /** The codes of the criteria in score_parts, a JSON array of strings in
     *  the role's order (PROFILE_FLAG_CODES), e.g. ["da_split","da_round"]. */
    flags: jsonb("flags"),
    /** The regime behind the score (0097): 'association', 'private_buyer',
     *  'inhouse' or null; the page shows it only as a hover note. */
    scoreNote: text("score_note"),
    /** Suppliers only (F6a phase 2, 0086): the CPV division (two digits) with
     *  at least half of `total_ron`, the same DA population. Null when no
     *  division has half, at an exact 50/50 tie, and for authorities. */
    mainCpvDiv: text("main_cpv_div"),
  },
  (t) => [
    primaryKey({ columns: [t.entityId, t.role] }),
    index("entity_flags_role_cri_idx").on(t.role, t.cri),
    index("entity_flags_role_score_idx").on(t.role, t.score),
  ],
);

/**
 * Browsable red-flag instances for the /semnale explorer (red-flags Phase 4).
 * Entity- and pair-level flags plus the most severe per-DA examples, denormalized
 * with names/county and sortable by severity/value.
 */
export const flagInstances = martsSchema.table(
  "flag_instances",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey(),
    flagCode: text("flag_code").notNull(),
    subjectType: text("subject_type").notNull(),
    entityId: bigint("entity_id", { mode: "bigint" }),
    entityName: text("entity_name"),
    entityCounty: text("entity_county"),
    partnerId: bigint("partner_id", { mode: "bigint" }),
    partnerName: text("partner_name"),
    severity: numeric("severity"),
    totalRon: numeric("total_ron"),
    period: text("period"),
    evidence: jsonb("evidence"),
  },
  (t) => [
    index("flag_instances_code_sev_idx").on(t.flagCode, t.severity),
    index("flag_instances_entity_idx").on(t.entityId),
  ],
);

/**
 * Per-DA read model for the investigative profile (red-flags Phase 5+). One row
 * per direct acquisition, denormalized with both party names + CPV + the timing
 * gap + which per-DA flags fired, plus `sicap_da_id` for the e-licitatie deep
 * link. Indexed by authority and by supplier so a single entity's transactions
 * are a fast, bounded marts read (no request-time core scan). ~4.78M rows.
 */
export const daTransactions = martsSchema.table(
  "da_transactions",
  {
    sicapDaId: bigint("sicap_da_id", { mode: "bigint" }).primaryKey(),
    daCode: text("da_code"),
    authorityId: bigint("authority_id", { mode: "bigint" }),
    authorityName: text("authority_name"),
    supplierId: bigint("supplier_id", { mode: "bigint" }),
    supplierName: text("supplier_name"),
    county: text("county"),
    cpvCode: text("cpv_code"),
    cpvName: text("cpv_name"),
    acquisitionType: text("acquisition_type"),
    estimatedValueRon: numeric("estimated_value_ron"),
    closingValue: numeric("closing_value"),
    publicationDate: text("publication_date"),
    finalizationDate: text("finalization_date"),
    /** Per-DA flag codes that fired (da_round, da_above_ceiling), plus da_split for a split group's rows. */
    daFlags: text("da_flags").array(),
    /** The recorded value is far from the catalogue's estimate (at least 100 times above it, or at most a
     *  hundredth of it): a mark on the row, shown beside the value. The value counts; the rules that read single
     *  prices or small slices (Radiografie, unit prices, the actors' relations) leave such rows out. An acquisition
     *  taken out of the totals by a decision on its value is not in this table at all (migration 0135). */
    valueSuspect: boolean("value_suspect").notNull().default(false),
    /** „Pachet fără detalii” (owner, 3 December 2026; src/opaque-packages.ts): goods bought as packages, whose
     *  products and prices the record does not show. A description, not a signal; the value counts as any other. */
    package: boolean("package").notNull().default(false),
    /** An offline direct acquisition (award notice outside the catalogue, migration 0128): its SEAP notice id, and
     *  sicap_da_id is its negative. NULL for a catalogue record. */
    awardNoticeId: bigint("award_notice_id", { mode: "bigint" }),
  },
  (t) => [
    index("da_tx_authority_idx").on(t.authorityId, t.finalizationDate),
    index("da_tx_supplier_idx").on(t.supplierId, t.finalizationDate),
    index("da_tx_authority_value_idx").on(t.authorityId, t.closingValue),
    // + 4 county/CPV indexes in TRANSACTION_MART_INDEXES (migration 0084):
    // Drizzle cannot declare INCLUDE.
  ],
);

/**
 * TED (above-EU-threshold) award read model — the LABELED, NO-BLEND surfacing of
 * TED into the app. One row per TED lot-award, denormalized. `label` tags each
 * award as `also-in-seap` (a crosswalk primary link into an e-licitatie contract
 * exists — the same procurement published to both) or `ted-only` (no SICAP twin
 * found; the above-threshold awards, often foreign-won, that e-licitatie's
 * contract layer lacks). CRITICAL: this is a SEPARATE surface — TED value is
 * NEVER summed into the e-licitatie spend marts (national_stats etc.), so the
 * same award can never be double-counted. The app presents TED as its own view
 * and can borrow TED-only signals (single-bidder, eu-funded) onto matched awards.
 */
export const tedAwards = martsSchema.table(
  "ted_awards",
  {
    tedLotResultId: bigint("ted_lot_result_id", { mode: "bigint" }).primaryKey(),
    tedNoticeId: bigint("ted_notice_id", { mode: "bigint" }),
    publicationNumber: text("publication_number"),
    lotId: text("lot_id"),
    winnerSelectionStatus: text("winner_selection_status"),
    buyerEntityId: bigint("buyer_entity_id", { mode: "bigint" }),
    buyerName: text("buyer_name"),
    buyerCounty: text("buyer_county"),
    /** Winner display names (consortium → many). */
    winnerNames: text("winner_names").array(),
    winnerEntityIds: bigint("winner_entity_ids", { mode: "bigint" }).array(),
    /** ISO-2 countries of the winners. */
    winnerCountries: text("winner_countries").array(),
    /** Any winner non-Romanian — the foreign-won filter. */
    isForeign: boolean("is_foreign").notNull().default(false),
    cpvCode: text("cpv_code"),
    cpvName: text("cpv_name"),
    contractNature: text("contract_nature"),
    title: text("title"),
    awardedValue: numeric("awarded_value"),
    amountKind: text("amount_kind"),
    amountDetails: jsonb("amount_details"),
    currency: text("currency"),
    awardDate: text("award_date"),
    publicationDate: text("publication_date"),
    procedureType: text("procedure_type"),
    tendersReceived: integer("tenders_received"),
    isSingleBidder: boolean("is_single_bidder"),
    euFunded: boolean("eu_funded"),
    /** 'also-in-seap' | 'ted-only'. */
    label: text("label").notNull(),
    /** The primary crosswalk contract (also-in-seap only). */
    matchedContractId: bigint("matched_contract_id", { mode: "bigint" }),
    matchScore: numeric("match_score"),
  },
  (t) => [
    index("ted_awards_label_idx").on(t.label),
    index("ted_awards_foreign_idx").on(t.isForeign),
    index("ted_awards_buyer_idx").on(t.buyerEntityId),
    index("ted_awards_cpv_idx").on(t.cpvCode),
    index("ted_awards_value_idx").on(t.awardedValue),
    // /supra-prag default + date sort: "desc nulls last" cannot walk the asc index backwards
    index("ted_awards_value_desc_idx").on(t.awardedValue.desc().nullsLast()),
    index("ted_awards_date_desc_idx").on(t.awardDate.desc().nullsLast()),
    index("ted_awards_single_bidder_idx").on(t.isSingleBidder),
    // /supra-prag's column funnels (owner, 4 November 2026): the procedure counted and filtered on its index, a
    // winner's awards found by their id array (migration 0098)
    index("ted_awards_procedure_idx").on(t.procedureType),
    index("ted_awards_winner_ids_gin").using("gin", t.winnerEntityIds),
  ],
);

/**
 * TED-scoped headline counts. Deliberately a SEPARATE table (not folded into
 * national_stats) so TED figures are never accidentally summed with e-licitatie
 * spend. One row per (metric, dimension) — e.g. metric='label' dim='ted-only',
 * metric='country' dim='DE'. `total_ron` is TED awarded value, TED-only.
 */
export const tedStats = martsSchema.table(
  "ted_stats",
  {
    /** 'total' | 'label' | 'country' | 'single_bidder' | 'year'. */
    metric: text("metric").notNull(),
    /** The bucket within the metric ('all', 'also-in-seap', 'DE', '2024', …). */
    dimension: text("dimension").notNull(),
    n: integer("n").notNull(),
    totalRon: numeric("total_ron"),
  },
  (t) => [primaryKey({ columns: [t.metric, t.dimension] })],
);

/**
 * Competition data inherited by e-licitatie contracts from their TED twin via
 * the award_links crosswalk — CONFIRMED tier only (is_primary, score ≥ 0.9,
 * human-validated 2026-07-24). e-licitatie itself publishes no bidder counts
 * (its lowest=highest offer fields are degenerate); this is the only honest
 * source of `tenders_received` for above-threshold contracts. DAs never get
 * one — below threshold, never on TED.
 */
export const contractCompetition = martsSchema.table(
  "contract_competition",
  {
    contractId: bigint("contract_id", { mode: "bigint" }).primaryKey(),
    caNoticeId: bigint("ca_notice_id", { mode: "bigint" }),
    /** The TED lot the data came from (best-scoring primary link). */
    tedLotResultId: bigint("ted_lot_result_id", { mode: "bigint" }),
    matchScore: numeric("match_score"),
    tendersReceived: integer("tenders_received"),
    isSingleBidder: boolean("is_single_bidder"),
  },
  (t) => [index("contract_competition_single_idx").on(t.isSingleBidder)],
);

/**
 * Above-threshold transaction mart: one row per (contract, winner) from the
 * e-licitatie award stream — the contracts twin of `da_transactions`, sharing
 * its column names so the ask engine can switch tables (`spec.dataset`).
 * Consortium contracts appear once per winner with `closing_value` = the
 * contract value split equally (anti-double-count); `contract_value_full` keeps
 * the whole amount. Competition columns inherited from the CONFIRMED TED
 * crosswalk tier (marts.contract_competition) — null = unknown, NOT competitive.
 */
export const contractTransactions = martsSchema.table(
  "contract_transactions",
  {
    contractId: bigint("contract_id", { mode: "bigint" }).notNull(),
    supplierId: bigint("supplier_id", { mode: "bigint" }).notNull(),
    contractNo: text("contract_no"),
    caNoticeId: bigint("ca_notice_id", { mode: "bigint" }),
    noticeNo: text("notice_no"),
    authorityId: bigint("authority_id", { mode: "bigint" }),
    authorityName: text("authority_name"),
    supplierName: text("supplier_name"),
    /** Authority (buyer) county — same semantics as da_transactions.county. */
    county: text("county"),
    cpvCode: text("cpv_code"),
    cpvName: text("cpv_name"),
    procedureType: text("procedure_type"),
    acquisitionType: text("acquisition_type"),
    /** Winner's share: contract value / n_winners (equal consortium split). */
    closingValue: numeric("closing_value"),
    contractValueFull: numeric("contract_value_full"),
    nWinners: integer("n_winners").notNull().default(1),
    /** 'YYYY-MM-DD' (text, matches da_transactions.finalization_date shape).
     * NULL when the source contract date precedes CONTRACT_DATE_FLOOR: the row
     * counts in totals but is attributed to no year. */
    finalizationDate: text("finalization_date"),
    tendersReceived: integer("tenders_received"),
    isSingleBidder: boolean("is_single_bidder"),
    /** Confirmed TED twin exists (award_links primary, score ≥ 0.9). */
    alsoInTed: boolean("also_in_ted").notNull().default(false),
    /** TED publication number of the confirmed twin — outbound link building. */
    tedPubnum: text("ted_pubnum"),
  },
  (t) => [
    primaryKey({ columns: [t.contractId, t.supplierId] }),
    index("ctx_authority_idx").on(t.authorityId, t.finalizationDate),
    index("ctx_supplier_idx").on(t.supplierId, t.finalizationDate),
    index("ctx_single_idx").on(t.isSingleBidder),
    // + 4 county/CPV indexes in TRANSACTION_MART_INDEXES (migration 0084):
    // Drizzle cannot declare INCLUDE.
  ],
);

/**
 * Contracts held out of the totals by the value review (owner, 26 November 2026; migration 0116;
 * src/contract-value-review.ts): above the cap and not admitted, or of any size and excluded by an administrator. The
 * shape of contract_transactions, with the declared value (no call-off scaling). Lists show these rows, marked;
 * nothing that sums reads this table.
 */
export const contractTransactionsHeld = martsSchema.table(
  "contract_transactions_held",
  {
    contractId: bigint("contract_id", { mode: "bigint" }).notNull(),
    supplierId: bigint("supplier_id", { mode: "bigint" }).notNull(),
    contractNo: text("contract_no"),
    caNoticeId: bigint("ca_notice_id", { mode: "bigint" }),
    noticeNo: text("notice_no"),
    authorityId: bigint("authority_id", { mode: "bigint" }),
    authorityName: text("authority_name"),
    supplierName: text("supplier_name"),
    /** Authority (buyer) county — same semantics as da_transactions.county. */
    county: text("county"),
    cpvCode: text("cpv_code"),
    cpvName: text("cpv_name"),
    procedureType: text("procedure_type"),
    acquisitionType: text("acquisition_type"),
    /** Winner's share: contract value / n_winners (equal consortium split). */
    closingValue: numeric("closing_value"),
    contractValueFull: numeric("contract_value_full"),
    nWinners: integer("n_winners").notNull().default(1),
    /** 'YYYY-MM-DD' (text, matches da_transactions.finalization_date shape).
     * NULL when the source contract date precedes CONTRACT_DATE_FLOOR: the row
     * counts in totals but is attributed to no year. */
    finalizationDate: text("finalization_date"),
    tendersReceived: integer("tenders_received"),
    isSingleBidder: boolean("is_single_bidder"),
    /** Confirmed TED twin exists (award_links primary, score ≥ 0.9). */
    alsoInTed: boolean("also_in_ted").notNull().default(false),
    /** TED publication number of the confirmed twin — outbound link building. */
    tedPubnum: text("ted_pubnum"),
  },
  (t) => [
    primaryKey({ columns: [t.contractId, t.supplierId] }),
    index("ctxh_authority_idx").on(t.authorityId),
    index("ctxh_supplier_idx").on(t.supplierId),
  ],
);
