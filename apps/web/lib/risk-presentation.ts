import { countWords } from "./ask/answer-text";
import { formatCalendarDate, formatExactDecimal, formatInt, formatRon } from "./format";

export function thresholdTypeLabel(type: unknown): string {
  return type === "da_ceiling_works" ? "lucrări"
    : type === "da_ceiling_goods_services" ? "produse / servicii" : "tip neprecizat";
}

// Decimal strings come from PostgreSQL ->>, before JSON numbers lose precision.
function decimal(value: unknown): { units: bigint; scale: number; text: string } | null {
  const text = typeof value === "string" ? value
    : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
  if (!/^\d{1,30}(?:\.\d{1,20})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return { units: BigInt(whole! + fraction), scale: fraction.length, text };
}

/** Exact distance from the threshold; never round a below-threshold value to 100%. */
export function nearThresholdEvidence(evidence: Record<string, unknown>): string {
  const closing = decimal(evidence.closing), ceiling = decimal(evidence.ceiling);
  if (!closing || !ceiling || ceiling.units === 0n) return "Diferența față de prag nu poate fi calculată din valorile disponibile.";
  const scale = Math.max(closing.scale, ceiling.scale);
  const difference = ceiling.units * 10n ** BigInt(scale - ceiling.scale)
    - closing.units * 10n ** BigInt(scale - closing.scale);
  const absolute = difference < 0n ? -difference : difference;
  const digits = absolute.toString().padStart(scale + 1, "0");
  const gap = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, "") : digits;
  const distance = `${formatExactDecimal(gap || "0")} ${absolute === 10n ** BigInt(scale) ? "leu" : "lei"}`;
  const relation = difference > 0n ? `cu ${distance} sub pragul de`
    : difference < 0n ? `cu ${distance} peste pragul de` : "egală cu pragul de";
  return `${formatExactDecimal(closing.text)} lei — ${relation} ${formatExactDecimal(ceiling.text)} lei (${thresholdTypeLabel(evidence.type)}).`;
}

/** award_single_bid (rf-2026.9): which value the signal uses and whether the
 * cited contracts exceed it. Older signals lack these fields and add nothing. */
export function singleBidValueNote(evidence: Record<string, unknown>): string {
  const parts = Object.values(singleBidValueParts(evidence)).filter((part): part is string => part !== null);
  return parts.length ? ` ${parts.join(" ")}` : "";
}

/** singleBidValueNote's sentences one by one, each null when it does not apply: what the value is, cited contracts
 * above it (a warning), cited contracts without a value. */
export function singleBidValueParts(evidence: Record<string, unknown>): { scope: string | null; above: string | null; unknown: string | null } {
  const n = (key: string): number | null => {
    const raw = evidence[key];
    if (raw == null || raw === "" || !["string", "number"].includes(typeof raw)) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  // Exact, like the signal card: these are source sums, not headline figures.
  const lei = (key: string) => {
    const raw = evidence[key];
    const text = typeof raw === "string" ? raw : typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "";
    return /^\d+(?:\.\d+)?$/.test(text) ? `${formatExactDecimal(text)} lei` : "valoare necunoscută";
  };
  const value = n("value"), cited = n("cited_contracts_value"), unknown = n("cited_unknown_value_count");
  return {
    scope: evidence.value_scope === "confirmed_contracts" ? `Anunțul SEAP nu are o valoare; valoarea semnalului (${lei("value")}) este suma contractelor citate care sunt contracte sau comenzi subsecvente, fără plafoane de acord-cadru.` : null,
    above: value !== null && cited !== null && cited > value ? `Contractele citate însumează ${lei("cited_contracts_value")}, mai mult decât ${evidence.value_scope === "confirmed_contracts" ? "valoarea semnalului" : `valoarea anunțului (${lei("value")})`}; suma poate include plafoane de acord-cadru, care nu sunt cheltuieli. Verifică anunțul SEAP.` : null,
    unknown: unknown ? `${formatInt(unknown)} ${unknown === 1 ? "contract citat nu are" : "contracte citate nu au"} valoare cunoscută în lei.` : null,
  };
}

/** What an award notice publishes (evidence.notice_contracts, rf-2026.12, audit
 * F14), by the shared contract classification. */
export const NOTICE_CONTRACTS_LABEL: Record<string, string> = {
  contract: "contracte obișnuite",
  framework: "doar plafonul unui acord-cadru",
  calloff: "doar contracte subsecvente",
  mixed: "contracte de tipuri diferite",
  amendment: "doar acte adiționale",
  review: "contracte cu tipul contrazis de titlu",
  none: "fără contracte publicate",
};

/** The notice holds only framework ceilings: its value is a ceiling, not spending. */
export function noticeIsFrameworkOnly(evidence: Record<string, unknown> | null | undefined): boolean {
  return evidence?.notice_contracts === "framework";
}

/** Label of the value an award signal shows. Older signals lack notice_contracts. */
export function awardValueLabel(evidence: Record<string, unknown> | null | undefined): string {
  if (evidence?.value_scope === "confirmed_contracts") return "contractele citate";
  return noticeIsFrameworkOnly(evidence) ? "plafon acord-cadru" : "valoarea anunțului";
}

/** One sentence on what the notice publishes; empty for older signals. */
export function noticeContractsNote(evidence: Record<string, unknown>): string {
  const label = typeof evidence.notice_contracts === "string" ? NOTICE_CONTRACTS_LABEL[evidence.notice_contracts] : undefined;
  if (!label) return "";
  if (evidence.notice_contracts === "none") return " Anunțul nu are contracte publicate.";
  return noticeIsFrameworkOnly(evidence)
    ? ` Anunțul conține ${label}: valoarea este plafonul acordului, nu o cheltuială, și nu se adună la totaluri.`
    : ` Anunțul conține ${label}.`;
}

/** net_shared_admin (rf-2026.13, audit F31): the person's ONRC role(s) at the
 * signal's firm. Older signals lack `roles` and add nothing. */
export function onrcRoleNote(evidence: Record<string, unknown>): string {
  if (!Array.isArray(evidence.roles)) return "";
  const roles = evidence.roles.filter((role): role is string => typeof role === "string" && role.trim() !== "");
  return roles.length
    ? ` ${roles.length === 1 ? "Calitatea" : "Calitățile"} în ONRC la această firmă: ${roles.join("; ")}.`
    : " Calitatea în ONRC la această firmă nu este precizată.";
}


/** award_calloffs_over_ceiling (rf-2026.23): the declared call-offs against their frameworks' ceilings, and how many
 * repeat the whole ceiling (owner, 8 November 2026: say that it may be a data-entry error, never hide what SEAP holds). */
export function calloffsOverCeilingLine(evidence: Record<string, unknown>): string {
  const num = (key: string) => { const v = Number(evidence[key]); return evidence[key] == null || !Number.isFinite(v) ? null : v; };
  const value = num("value"), ceiling = num("ceiling"), calloffs = num("calloffs"), repeats = num("calloffs_repeating_ceiling") ?? 0;
  const times = value !== null && ceiling ? (Math.round((value / ceiling) * 10) / 10).toFixed(1).replace(".", ",") : null;
  const head = `Comenzile subsecvente declarate în SEAP: ${value === null ? "valoare necunoscută" : formatRon(value)}${calloffs ? ` (${countWords(calloffs, "comandă", "comenzi")})` : ""}, față de un plafon al acordului-cadru de ${ceiling === null ? "valoare necunoscută" : formatRon(ceiling)}${times ? `: de ${times} ori plafonul` : ""}.`;
  return `${head} ${calloffsRepeatWords(repeats)}`;
}

/** The end of calloffsOverCeilingLine: how many call-offs repeat the whole ceiling, and what that may mean. */
function calloffsRepeatWords(repeats: number): string {
  if (repeats >= 2) return `${countWords(repeats, "comandă", "comenzi")} au exact suma plafonului: probabil plafonul copiat în fiecare comandă, o eroare de completare în SEAP. Valorile reale sunt în documentele contractelor.`;
  if (repeats === 1) return "O comandă are exact suma plafonului. Poate fi și o eroare de completare în SEAP.";
  return CALLOFFS_MAYBE_ERROR;
}
/** Call-offs over the ceiling with no order equal to the ceiling: what it may mean (owner, 8 November 2026). */
export const CALLOFFS_MAYBE_ERROR = "Poate fi o depășire reală sau o eroare de completare în SEAP.";

/**
 * da_first_month and its reverse on the institution, da_first_month_buyer (rf-2026.24; owner, 13 November 2026): the
 * registration day, the firm's age at its first award and what was contracted in the window, then the two facts that
 * sharpen or explain a case: an award close to the ceiling, and an older firm of one of the firm's legal
 * representatives (the usual explanation: the new firm of an existing supplier).
 */
export function firstMonthLine(code: string, evidence: Record<string, unknown>): string {
  const num = (key: string) => { const v = Number(evidence[key]); return evidence[key] == null || evidence[key] === "" || !Number.isFinite(v) ? null : v; };
  const text = (key: string) => (typeof evidence[key] === "string" && evidence[key] ? String(evidence[key]) : null);
  const money = (key: string) => (num(key) === null ? "valoare necunoscută" : formatRon(num(key)));
  const window = countWords(num("window_days") ?? 30, "zi", "zile");
  const age = num("age_days"), count = num("count"), buyers = num("buyers"), everBuyers = num("buyers_all");
  const registered = text("registered_on") ? `la ${formatCalendarDate(text("registered_on"))}` : "la o dată neprecizată";
  const awards = count === null ? "" : `, ${countWords(count, "achiziție", "achiziții")}`;
  const closest = num("closest_value"), ceiling = num("closest_ceiling");
  const near = evidence.near_ceiling === true && closest !== null && ceiling
    ? ` O achiziție de ${formatRon(closest)}: ${closest > ceiling ? "peste" : `${Math.floor((closest / ceiling) * 100)}% din`} plafonul de ${formatRon(ceiling)}.`
    : "";
  const older = text("older_firm_name");
  if (code === "da_first_month_buyer") {
    const first = age === null ? "" : age === 0 ? " Prima achiziție: chiar în ziua înmatriculării." : ` La prima achiziție avea ${countWords(age, "zi", "zile")}.`;
    const firmBuyers = num("firm_buyers");
    const context = firmBuyers !== null && firmBuyers > 1
      ? ` În aceeași perioadă, firma a contractat în total ${money("firm_total")} cu ${countWords(firmBuyers, "instituție", "instituții")}.`
      : everBuyers === 1 ? " Instituția este singurul ei cumpărător din achizițiile directe ale arhivei." : "";
    const kin = older ? ` Un reprezentant legal al firmei are și o firmă mai veche, ${older}, care contractase cu instituția.` : "";
    return `Firmă înmatriculată ${registered}.${first} În primele ei ${window}, instituția a contractat cu ea ${money("total")}${awards}.${context}${near}${kin}`;
  }
  const first = age === null ? "" : age === 0 ? "; prima achiziție directă, chiar în ziua înmatriculării" : `; prima achiziție directă, după ${countWords(age, "zi", "zile")}`;
  const from = buyers === null ? ""
    : buyers === 1 ? `, de la o singură instituție${everBuyers === 1 ? " (singura din achizițiile ei directe din arhivă)" : ""}`
      : `, de la ${countWords(buyers, "instituție", "instituții")}`;
  const kin = !older ? ""
    : ` Un reprezentant legal are și o firmă mai veche, ${older}${evidence.older_firm_same_buyer === true ? (buyers === 1 ? ", care contractase cu aceeași instituție" : ", care contractase cu una dintre aceste instituții") : ""}.`;
  return `Înmatriculată ${registered}${first}. În primele ${window}: ${money("total")}${awards}${from}.${near}${kin}`;
}

/** Display-only explanations shared by entity profiles and the signal explorer. */
export function riskEvidenceLine(code: string, evidence: Record<string, unknown> | null): string | null {
  if (!evidence) return null;
  const n = (key: string): number | null => {
    const raw = evidence[key];
    if (raw == null || raw === "" || !["string", "number"].includes(typeof raw)) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  const s = (key: string) => evidence[key] == null ? "neprecizat" : String(evidence[key]);
  /** A counted noun from the evidence, „de” from 20 (owner rule, 25 October 2026). */
  const c = (key: string, one: string, many: string) => n(key) === null ? `${s(key)} ${many}` : countWords(n(key)!, one, many);
  const money = (key: string) => n(key) === null ? "valoare necunoscută" : formatRon(n(key));
  const pct = (key: string) => n(key) === null ? "pondere necunoscută" : `${Math.round(n(key)! * 100)}%`;
  switch (code) {
    case "da_split":
      return `${c("count", "achiziție", "achiziții")} în ${s("year")}${evidence.cpv_class ? ` · CPV ${s("cpv_class")}` : ""}, plafon de referință ${money("ceiling")}.`;
    case "da_year_end":
      return `${s("year")}: ${pct("december_pct")} din valoarea achizițiilor directe finalizate în acel an revine lunii decembrie (${money("december")} din ${money("total")}).`;
    // Both compare one acquisition's closing value with its own ceiling (rf-2026.18: closing, ceiling, type).
    case "da_round":
    case "da_above_ceiling":
      return nearThresholdEvidence(evidence);
    case "da_concentration":
      // rf-2026.20: the rule reads the share without the supplier's largest DA (adjusted_pct).
      return `Furnizorul principal: ${pct("top_supplier_pct")} din valoarea achizițiilor directe${n("adjusted_pct") === null ? "" : `, ${pct("adjusted_pct")} fără cea mai mare achiziție a lui`} (${money("total")} în total, ${c("suppliers", "furnizor", "furnizori")}, HHI ${s("hhi")}).`;
    case "da_dependence":
      // Audit F30: a supplier with one public client meets the share criterion
      // by construction; the owner kept the rule and asked for it to be said.
      return n("authorities") === 1
        ? `Autoritatea principală: ${pct("top_authority_pct")} din valoarea achizițiilor directe ale furnizorului (o singură autoritate în date). Cu un singur client public, semnalul apare automat: dependența de acest client este pista de verificat, nu o dovadă de neregulă.`
        : `Autoritatea principală: ${pct("top_authority_pct")} din valoarea achizițiilor directe ale furnizorului (${c("authorities", "autoritate", "autorități")} în date).`;
    case "da_capacity": {
      // rf-2026.20: a year's DA sales against the firm's turnover (balance sheet of that year or up to two before).
      const sheet = n("turnover_year") !== null && n("turnover_year") !== n("year") ? ` (bilanț ${s("turnover_year")})` : "";
      const staff = evidence.zero_staff === true ? " · 0 angajați" : "";
      const ratio = n("ratio") === null ? "" : ` · ${(Math.round(n("ratio")! * 10) / 10).toFixed(1).replace(".", ",")}× cifra de afaceri`;
      return `${s("year")}: ${money("da_value")} în ${c("da_count", "achiziție directă", "achiziții directe")} · ${n("turnover") === null ? "cifră de afaceri necunoscută" : `cifră de afaceri ${money("turnover")}`}${sheet}${ratio}${staff}${evidence.young === true ? " · firmă nouă" : ""}.`;
    }
    case "da_first_month":
    case "da_first_month_buyer":
      return firstMonthLine(code, evidence);
    case "award_no_competition":
      return `${s("procedure")} · ${awardValueLabel(evidence)}: ${money("value")} · CPV ${s("cpv")}.${noticeContractsNote(evidence)}`;
    case "award_single_bid":
      return evidence.confirmed_contract_count
        ? `${n("confirmed_contract_count") === 1 ? "1 contract asociat unui lot TED" : `${c("confirmed_contract_count", "contract asociat", "contracte asociate")} unor loturi TED`} cu o singură ofertă raportată.${singleBidValueNote(evidence)}${noticeContractsNote(evidence)}`
        : "Lista contractelor cu o singură ofertă raportată nu este disponibilă în această versiune a semnalului.";
    case "award_calloffs_over_ceiling":
      return calloffsOverCeilingLine(evidence);
    case "award_concentration":
      return `Furnizorul principal: ${pct("top_winner_pct")} din valoarea contractelor (${c("winners", "furnizor", "furnizori")} în date, HHI ${s("hhi")}).`;
    case "award_dependence":
      return `Autoritatea principală: ${pct("top_authority_pct")} din valoarea contractelor furnizorului (${c("authorities", "autoritate", "autorități")} în date).`;
    case "fin_tiny_staff":
      return `${s("year")}: ${c("employees", "salariat", "salariați")} în medie · ${money("total")} în achiziții înregistrate.`;
    case "fin_public_reliance":
      return `Raport valori contractate / cifră de afaceri: ${pct("ratio")} (${money("public_total")} / ${money("revenue_total")}, ${c("years", "an", "ani")} cu bilanț). Nu reprezintă ponderea încasărilor de la stat.`;
    case "fin_young_reliance":
      // rf-2026.26: one of the firm's first three years, both channels against that year's turnover.
      return `${s("year")}, anul ${s("firm_year")} al firmei: ${money("public_total")} contractați cu statul, din care ${money("da_total")} prin ${c("da_count", "achiziție directă", "achiziții directe")} · cifră de afaceri ${money("turnover")} · ${pct("ratio")}. Nu reprezintă ponderea încasărilor de la stat.`;
    case "net_shared_admin":
      // A name that ends in a full stop („… S.A.”) ends the sentence (UX audit bug: „S.A..”).
      return `${s("person")} apare ca reprezentant legal pentru ${c("n_firms", "firmă", "firme")} cu ${money("combined")} în achiziții înregistrate la ${s("authority").replace(/\s+$/, "").replace(/\.+$/, "")}.${onrcRoleNote(evidence)}`;
    default:
      return null;
  }
}

/** A row note of /semnale's national list (riskListLine), and a warning it keeps behind an "i": the words that stay
 * beside the mark (none: the mark alone), the bold start of its explanation and the sentence. */
export interface ListLine { text: string | null; mark: { words: string | null; title: string; text: string; /** A mark without words that belongs to the note, not to the amount. */ beside?: "note" } | null }

/**
 * A case's note on /semnale's national list (owner, 17 November 2026: less small print under the rows): riskEvidenceLine
 * without what the row's other cells already say. The pattern is said once above the list; the value is the row's amount,
 * with its kind under it; the year is under the institution; the institution is its own column. Every other figure stays.
 * The other pages keep riskEvidenceLine whole.
 */
export function riskListLine(code: string, evidence: Record<string, unknown> | null): ListLine {
  if (!evidence) return { text: null, mark: null };
  const n = (key: string): number | null => {
    const raw = evidence[key];
    if (raw == null || raw === "" || !["string", "number"].includes(typeof raw)) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  const s = (key: string) => evidence[key] == null ? "neprecizat" : String(evidence[key]);
  /** A counted noun from the evidence, „de” from 20 (owner rule, 25 October 2026). */
  const c = (key: string, one: string, many: string) => n(key) === null ? `${s(key)} ${many}` : countWords(n(key)!, one, many);
  const money = (key: string) => n(key) === null ? "valoare necunoscută" : formatRon(n(key));
  // What the notice publishes, when it is not the usual contracts or the framework ceiling the value's label already names.
  const kind = evidence.notice_contracts === "contract" || (noticeIsFrameworkOnly(evidence) && awardValueLabel(evidence) === "plafon acord-cadru")
    ? "" : noticeContractsNote(evidence);
  switch (code) {
    case "award_no_competition":
      return { text: `CPV ${s("cpv")}.${kind}`, mark: null };
    case "award_single_bid": {
      if (!evidence.confirmed_contract_count) break;
      const value = singleBidValueParts(evidence);
      const count = n("confirmed_contract_count") === 1 ? "1 contract" : `${c("confirmed_contract_count", "contract", "contracte")}`;
      return {
        text: [`${count}.`, value.scope, value.unknown].filter(Boolean).join(" ") + kind,
        mark: value.above ? { words: null, title: "Contractele citate", text: value.above } : null,
      };
    }
    case "award_calloffs_over_ceiling": {
      const value = n("value"), ceiling = n("ceiling"), calloffs = n("calloffs"), repeats = n("calloffs_repeating_ceiling") ?? 0;
      const times = value !== null && ceiling ? (Math.round((value / ceiling) * 10) / 10).toFixed(1).replace(".", ",") : null;
      const text = `${calloffs ? `${countWords(calloffs, "comandă", "comenzi")}, față de` : "Față de"} un plafon al acordului-cadru de ${ceiling === null ? "valoare necunoscută" : formatRon(ceiling)}${times ? `: de ${times} ori plafonul` : ""}.`;
      // What the figures may mean waits behind the "i" on every row (owner, 17 November 2026): most rows said it word for word.
      return repeats >= 1
        ? { text, mark: { words: `${countWords(repeats, "comandă", "comenzi")} = plafonul`, title: repeats === 1 ? "O comandă cât plafonul" : "Comenzi cât plafonul", text: calloffsRepeatWords(repeats) } }
        : { text, mark: { words: null, beside: "note", title: "Depășire sau eroare", text: calloffsRepeatWords(repeats) } };
    }
    case "fin_tiny_staff":
      return { text: `${c("employees", "salariat", "salariați")} în medie.`, mark: null };
    case "fin_public_reliance":
      return { text: `Raport valori contractate / cifră de afaceri: ${n("ratio") === null ? "pondere necunoscută" : `${Math.round(n("ratio")! * 100)}%`} (${money("public_total")} / ${money("revenue_total")}, ${c("years", "an", "ani")} cu bilanț).`, mark: null };
    case "fin_young_reliance":
      return { text: `Anul ${s("firm_year")} al firmei: ${n("ratio") === null ? "pondere necunoscută" : `${Math.round(n("ratio")! * 100)}%`} din cifra de afaceri (${money("public_total")} / ${money("turnover")}).`, mark: null };
    case "net_shared_admin":
      return { text: `${s("person")} apare ca reprezentant legal pentru ${c("n_firms", "firmă", "firme")}.${onrcRoleNote(evidence)}`, mark: null };
  }
  return { text: riskEvidenceLine(code, evidence), mark: null };
}

/** Award signals (rf-2026.15) are dated by the first contract of the notice,
 * across its SEAP versions, or, without one, by its first version we hold.
 * Older signals carry no period_source and keep the plain label. */
const PERIOD_SOURCE_LABEL: Record<string, string> = {
  first_contract: "anul primului contract din anunț",
  notice_version: "anul primei versiuni preluate a anunțului; anunțul nu are contracte cu dată plauzibilă",
};

export function signalPeriodLabel(period: string | null, evidence?: Record<string, unknown> | null): string {
  if (period === "all") return "Întreaga perioadă disponibilă la calcul";
  if (!period) return "Perioada calculului nu este precizată";
  const source = typeof evidence?.period_source === "string" ? PERIOD_SOURCE_LABEL[evidence.period_source] : undefined;
  return source ? `Perioada calculului: ${period} (${source})` : `Perioada calculului: ${period}`;
}
