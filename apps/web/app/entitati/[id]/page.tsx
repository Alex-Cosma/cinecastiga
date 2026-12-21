import { redirectCanonicalEntity } from "@/lib/entity-navigation";
import { titleName } from "@/lib/tidy-name";
import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { reviewedRegistryCollision } from "@seap/db";
import { notFound } from "next/navigation";
import {
  getEntityFlags,
  getEntityProfile,
  getCompanyReps,
  getRegistryCui,
  getEntityTxCounts,
  getEntityContractsAboveCap,
  getEntityPartnersPaged,
  getEntitySubjects,
  getEntityYears,
  getCompanyTurnover,
  getEntityRegistered,
  type Role,
  type EntityFlagRow,
  type EntityActivity,
} from "@/lib/marts";
import EntityYears from "./EntityYears";
import { bucharestYear, contractsOnce, entityTitle, ledgerTotals, ownFacts, RISK_SCALE_SLAB, signalNames, yearsModel } from "./entity-top";
import { signalTip } from "@/lib/ask/signal-tips";
import { SIGNAL_GUIDANCE } from "@/lib/signal-guidance";
import InfoMark from "@/components/InfoMark";
import { countyKnown } from "@/lib/counties";
import { entityCountryLabel } from "@/lib/ted";
import { formatRon, formatRonFull, formatInt, formatCalendarDate, cleanName, birthNote, countyLabel, isAbroadCounty } from "@/lib/format";
import { FLAG_META, FLAG_ORDER, flagLabel } from "@/lib/flags";
import { getEntitySignalCounts } from "@/lib/signals";
import { parseSignalState, signalTypeCountLabel, signalUrl, withoutRole } from "@/lib/signals-shared";
import { RISK_BAND_CLASS, RISK_BAND_MIN, RISK_CRITERIA, RISK_HISTORIC_MONTHS, RISK_MIN_DAS, RISK_SCORE_NOTE, riskBand, riskFact, riskHistoric, riskLabel, riskNoScoreReason, riskScoreText, riskPoints, type RiskCriterion } from "@/lib/risk-score";
import { getRiskPeerLine, riskPeerParts } from "@/lib/risk-peers";
import { getHolderTwin, individualHolder } from "@/lib/individual-holder";
import { lastMonthWords } from "@/lib/ask/historic";
import { getRegistryNames } from "@/lib/registry-names";
import { daUrl, registryLinks } from "@/lib/elicitatie";
import { successorOf } from "@/lib/entity-successors";
import { getCorrectionAnchor } from "@/lib/seap-corrections-data";
import { getSuccessorTarget } from "@/lib/entity-successor-target";
import ClipButton from "@/components/ClipButton";
import FollowButton from "@/components/FollowButton";
import { GLOSSARY } from "@/lib/glossary";
import Term from "@/components/Term";
import Lei from "@/components/Lei";
import { StillSum } from "@/components/still/Still";
import Sum from "@/components/sums/Sum";
import { atBasePrices } from "@/lib/price-index";
import { encodeSpec } from "@/lib/ask/permalink";
import { entityChannelSpec, personFirmsSpec } from "@/lib/ask/site-links";
import TxTable from "./TxTable";
import { getEntityTransactions } from "@/lib/entity-tx";
import { txColumns, WINNERS, WON_ALONE, WON_WITH_OTHERS } from "@/lib/entity-tx-columns";
import { readFilters, writeFilters } from "@/lib/table-filters/codec";
import { PartnersPair } from "./PartnersTable";
import ScoreSignals from "./ScoreSignals";
import SectionNav from "./SectionNav";
import AnalysisIcon, { type AnalysisKey } from "./AnalysisIcon";
import DropRolParam from "./DropRolParam";
import RepsMore from "./RepsMore";
import TableLink from "./TableLink";
import HintLink from "./HintLink";
import { isFillerRep, REPS_SHOWN } from "./reps";
import EntityBrief, { SummaryNotes } from "./EntityBrief";
import { composeEntitySummary } from "@/lib/entity-summary";
import { getEntityPackages } from "@/lib/entity-packages";
import { getEntityOutside } from "@/lib/entity-outside";
import { OUTSIDE_PAGE_PARAM, outsideColumns } from "@/lib/entity-outside-columns";
import OutsideTable from "./OutsideTable";
import ExportButton from "./ExportButton";
import { countWords } from "@/lib/ask/answer-text";
import { glossaryEntry } from "@/lib/glossary";
import { roCount } from "@/lib/ro-count";
import { WITH_OTHERS_TIP } from "@/lib/consortium";
import "./entity.css";
import { parseRoleParam } from "@/lib/role-param";

/** Stat card → search drill with exactly this entity's rows from one channel. */
function entityTxSearchUrl(
  entityId: string,
  name: string,
  role: Role,
  dataset: "da" | "contracts" | "all",
): string {
  return `/?spec=${encodeURIComponent(encodeSpec(entityChannelSpec(entityId, name, role, dataset)))}&drill=1`;
}

/** "Conducere" → clasament of every firm this person represents. */
function personFirmsUrl(personKey: string, personName: string): string {
  return `/?spec=${encodeURIComponent(encodeSpec(personFirmsSpec(personKey, personName)))}`;
}

export const dynamic = "force-dynamic";

const ROLE_LABEL: Record<Role, string> = {
  supplier: "Furnizor",
  authority: "Autoritate contractantă",
};
function q(base: Record<string, string | undefined>, over: Record<string, string | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...base, ...over })) if (v) p.set(k, v);
  return `?${p.toString()}`;
}

// Read once per request, by the browser title and by the page.
const loadFlags = cache(getEntityFlags);
const loadProfile = cache(getEntityProfile);

/** Each entity's own browser title (critique 2 November 2026): „BUG FOREST SRL · furnizor, Vaslui — cinecâștigă?”. */
export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}): Promise<Metadata> {
  const { id } = await params;
  const sp = await searchParams;
  const [flags, profile] = await Promise.all([loadFlags(id), loadProfile(id)]);
  const roles = flags.length > 0 ? flags.map((f) => f.role) : (profile?.roles.map((r) => r.role) ?? []);
  const name = flags[0]?.name ?? profile?.name;
  if (!name || roles.length === 0) return {};
  const wanted: Role | null = parseRoleParam(sp["rol"]);
  const role = wanted && roles.includes(wanted) ? wanted : roles[0]!;
  return { title: entityTitle(titleName(name), role, countyKnown(flags.find((f) => f.county)?.county ?? profile?.county)) };
}

/**
 * An entity's records in a role, as its tabs, its ledger and its records table count them (owner, 15 December 2026): an
 * institution's contract once, whatever the number of its winners; a firm's row is a contract. What no total counts is
 * not among them: it has its own list, „În afara totalurilor” (owner, 21 December 2026).
 */
function recordCount(c: EntityActivity, role: Role): number {
  return c.nDa + (role === "authority" ? c.nContracts : c.nCt);
}

/** The direct acquisitions' share of the money, one decimal under 10% ("0,4%"), whole above ("35%"). */
function coverageWords(da: number, ct: number): string {
  const share = da + ct > 0 ? (100 * da) / (da + ct) : 0;
  return `${share < 10 ? share.toFixed(1).replace(".", ",").replace(/,0$/, "") : formatInt(Math.round(share))}%`;
}

export default async function EntityPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id } = await params;
  await redirectCanonicalEntity(id,"",await searchParams);
  const sp = await searchParams;
  const [flagRowsRaw, profile] = await Promise.all([loadFlags(id), loadProfile(id)]);
  // The DA-centric flag summary exists only for entities with DA activity. An
  // entity known only via contracts / TED (e.g. a foreign supplier) has an
  // entity_profile but no entity_flags — synthesize a flag-free identity row from
  // the profile so it's still reachable + badged (its DA sections just render empty).
  const flagRows: EntityFlagRow[] =
    flagRowsRaw.length > 0
      ? flagRowsRaw
      : profile
        ? profile.roles.map((pr) => ({
            role: pr.role,
            name: profile.name,
            cui: null,
            county: profile.county,
            cri: 0,
            nFlags: 0,
            nDas: pr.nDas,
            totalRon: pr.totalRonFull,
            flags: [],
            score: 0,
            scoreParts: {},
            scoreNote: null,
          }))
        : [];
  if (flagRows.length === 0) notFound();

  // A role the entity does not have, asked in the address, opens its own (UX audit bug, 16 November 2026): the page was
  // empty in the wrong role while DropRolParam cleaned the address.
  const wantedRole = parseRoleParam(sp["rol"]);
  const role: Role = wantedRole && flagRows.some((r) => r.role === wantedRole) ? wantedRole : flagRows[0]!.role;
  const row: EntityFlagRow = flagRows.find((r) => r.role === role) ?? flagRows[0]!;
  const rolParam = role === "supplier" ? "furnizor" : "autoritate";
  // `?rol=` only for an entity that both buys and sells (owner, 4 November 2026); a single-role page drops it.
  const bothRoles = flagRows.length > 1;
  const base = { rol: bothRoles ? rolParam : undefined, sort: sp["sort"], an: sp["an"], sem: sp["sem"] };
  // The records table's filters from the address (its funnels; lib/entity-tx-columns.ts).
  const txFilters = readFilters(txColumns(role === "authority"), (key) => sp[key]);
  // The records table's page from the address (UX audit Z5-29).
  const txPage = /^[1-9]\d{0,5}$/.test(sp["p"] ?? "") ? Number(sp["p"]) : 1;
  // The same for the list outside the totals, whose parameters have their own names (lib/entity-outside-columns.ts).
  const outsideFilters = readFilters(outsideColumns(role === "authority"), (key) => sp[key]);
  const outsidePage = /^[1-9]\d{0,5}$/.test(sp[OUTSIDE_PAGE_PARAM] ?? "") ? Number(sp[OUTSIDE_PAGE_PARAM]) : 1;

  const cui = flagRows.find((r) => r.cui)?.cui ?? null;
  const correctionAt = getCorrectionAnchor(id, cui).catch(() => null);
  // ONRC/MF data only through a corroborated CUI (audit F03): a foreign number
  // that passes the CUI checksum keeps its label but not another firm's records.
  const registryCuiLookup = cui ? getRegistryCui(id) : Promise.resolve(null);
  // A reviewed older or secondary identity of an institution (owner, 4 November 2026): where its activity is now.
  const successor = successorOf(id);
  const successorTarget = successor ? getSuccessorTarget(successor.to).catch(() => null) : Promise.resolve(null);
  const otherRole: Role = role === "authority" ? "supplier" : "authority";
  const [reps, txCounts, aboveCap, signalCounts, registryCui, subjects, topPartners, peerLine, holderTwin, registryNames, activityYears, turnover, txFirst, otherCounts, registered, packages, outside, subjectsReal, topPartnersReal] =
    await Promise.all([
      registryCuiLookup.then((registry) => (registry ? getCompanyReps(registry) : [])),
      getEntityTxCounts(id, role),
      getEntityContractsAboveCap(id, role),
      getEntitySignalCounts(id, role),
      registryCuiLookup,
      getEntitySubjects(id, role),
      // Page 1 of the partner list: "Pe scurt" uses its top rows, PartnersTable shows it without refetching.
      getEntityPartnersPaged(id, role, 1, 10),
      // "Scor peste X% dintre …": moderate and strong scores only, Ask's default group.
      flagRowsRaw.some((r) => r.role === role) ? getRiskPeerLine(id, role, row.score).catch(() => null) : null,
      // An individual practice (PFA, II, cabinet): the one ONRC person with its holder's name, as a lead only.
      individualHolder(row.name) ? getHolderTwin(row.name).catch(() => null) : null,
      registryCuiLookup.then((registry) => (registry ? getRegistryNames(registry, row.name) : [])).catch(() => [] as string[]),
      // The top's years chart and ledger (owner, 2 November 2026); a firm's turnover per year through its corroborated CUI.
      getEntityYears(id, role),
      role === "supplier" ? registryCuiLookup.then((registry) => (registry ? getCompanyTurnover(registry) : null)) : null,
      // Page 1 of the records table, as TxTable first asks for it (by value, the address's filters): the table is in
      // the first paint instead of growing the page after it (owner, 6 November 2026). On a failure the table asks itself.
      getEntityTransactions(id, role, { filters: txFilters, sort: "value", dir: "desc", page: txPage, pageSize: 10, wholeConsortia: true })
        .catch((e: unknown) => { console.error("entity-tx first page", { id, role }, e); return null; }),
      // The other role's records, on its tab above the name (UX audit Z5-13), only for an entity that both buys and sells.
      bothRoles ? getEntityTxCounts(id, otherRole).catch(() => null) : null,
      // A firm's first registration in the trade register (UX audit Z5-17).
      role === "supplier" ? getEntityRegistered(id).catch(() => null) : null,
      // Goods written in SEAP as packages (owner, 3 December 2026); the page stands without the line.
      getEntityPackages(id, role).catch(() => null),
      // What no total counts, each row with its reason (owner, 6 and 21 December 2026); the page stands without the list.
      getEntityOutside(id, role, { filters: outsideFilters, page: outsidePage }).catch((e: unknown) => { console.error("entity-outside first page", { id, role }, e); return null; }),
      // The domains and page 1 of the partners at the base year's prices (lib/sum-mode.ts): ranked by the adjusted
      // value, in the page beside the nominal ones. The page stands without them.
      getEntitySubjects(id, role, 3, undefined, true).catch(() => null),
      getEntityPartnersPaged(id, role, 1, 10, true).catch(() => null),
    ]);
  const continuedAt = await successorTarget;
  const correction = await correctionAt;
  const cuiUncorroborated = cui !== null && registryCui === null;
  // Audit F03 (b): a reviewed collision is a Romanian-looking record whose
  // number ONRC registers to another firm, not a foreign number.
  const registryCollision = cuiUncorroborated ? reviewedRegistryCollision(id, cui) : null;

  // A profile built before rf-2026.18 has criteria (n_flags) but no score yet: "risc necalculat" until the
  // first full run after the deploy, never a false 0% (after a new build a score of 0 has no criteria).
  const hasRiskScore = flagRowsRaw.some((r) => r.role === role) && !(row.score === 0 && row.nFlags > 0);
  const criteria = RISK_CRITERIA[role];
  const band = riskBand(row.score);
  const points = riskPoints(row.scoreParts, row.score);
  // The score's parts for its explanation: the patterns found, strongest first, and how many of the role's are not.
  const scoreFound = criteria.filter((code) => row.scoreParts[code]).sort((a, b) => (points[b] ?? 0) - (points[a] ?? 0));
  const scoreMissing = criteria.length - scoreFound.length;
  // The buyer's regime or an in-house firm (rf-2026.20): a hover next to the score.
  const scoreNote = row.scoreNote ? RISK_SCORE_NOTE[row.scoreNote] ?? null : null;
  // rf-2026.22 (S8): no record in this role for 24 months reads "Inactiv"; the score and its evidence stay.
  const lastActivity = profile?.roles.find((r) => r.role === role)?.lastActivity ?? null;
  const historic = riskHistoric(lastActivity);
  // The header's tags (owner, 6 November 2026): the score's note, then inactivity. Esențial has no score (owner,
  // 18 November 2026): the score's note is Complet's, and „Inactiv” explains itself there without the score's sentence.
  const inactiveLabel = lastActivity && lastMonthWords(lastActivity) ? `Inactiv · ultima ${lastMonthWords(lastActivity)}` : "Inactiv";
  const inactiveText = `Nicio achiziție sau contract în ultimele ${RISK_HISTORIC_MONTHS} de luni.`;
  const headFlags: { title: string; text: string; label?: string; only?: "complet" | "esential" }[] = [
    ...(scoreNote ? [{ ...scoreNote, only: "complet" as const }] : []),
    // In Ask's words, with the month of the last record (UX audit Z5-15, 16 November 2026); its explanation unchanged.
    ...(historic ? [
      { title: "Inactiv", label: inactiveLabel, text: `${inactiveText} Scorul și dovezile rămân; clasamentele nu-l arată implicit.`, only: "complet" as const },
      { title: "Inactiv", label: inactiveLabel, text: inactiveText, only: "esential" as const },
    ] : []),
  ];
  // rf-2026.22 (S4b, S9b, S10): why a profile with signals has no score.
  const noScoreReason = hasRiskScore ? riskNoScoreReason({ nDas: row.nDas, scoreNote: row.scoreNote, score: row.score }) : null;
  const isAuth = role === "authority";
  // A firm that won contracts with other winners (owner, 15 December 2026): its total is two facts, what it won alone
  // and the whole value of those contracts, in the ledger, the chart, its domains and its institutions. Read from the
  // records themselves, so it is right before the first run that writes the rollups' columns. Any other firm, and
  // every institution, keeps its sums: an institution's total is the shares added up, unchanged.
  const own = !isAuth && txCounts.nJoint > 0;
  // An institution's years and ledger count a contract once, whatever the number of its winners.
  const yearRows = isAuth ? activityYears.years.map(contractsOnce) : activityYears.years;
  const undatedRow = isAuth ? contractsOnce(activityYears.undated) : activityYears.undated;
  // The top's ledger per channel and its years chart; the bars and the undated rest add up to txCounts' value.
  const ledger = ledgerTotals(yearRows, undatedRow);
  // The chart from two years with records up; one year is the ledger alone (UX audit Z5-14, 16 November 2026).
  const years = yearRows.filter((y) => y.nDa + y.nCt > 0).length >= 2 ? yearsModel(yearRows, turnover, bucharestYear(), undefined, own) : null;
  // The same figures at the base year's prices (lib/price-index.ts): each year by its factor; the year in progress and
  // the undated rest stay as they are. A firm's turnover shares the chart's axis, so its line is adjusted with the bars.
  const atBase = (value: string | undefined, year: number) => atBasePrices(value ?? "0", year).toFixed(2);
  const realYears = yearRows.map((y) => ({ ...y, valueDa: atBase(y.valueDa, y.year), valueCt: atBase(y.valueCt, y.year),
    jointPart: atBase(y.jointPart, y.year), jointFull: atBase(y.jointFull, y.year) }));
  const ledgerReal = ledgerTotals(realYears, undatedRow);
  // The firm's two facts in both readings; their sum is its total.
  const facts = own ? ownFacts(ledger) : null, factsReal = own ? ownFacts(ledgerReal) : null;
  // The page's total: an institution's shares added up, a firm's own total (the same sum where it always won alone).
  const totalExact = own ? txCounts.ownExact : txCounts.valueExact;
  const totalReal = factsReal ? factsReal.total : Number(ledgerReal.valueDa) + Number(ledgerReal.valueCt);
  const yearsReal = years ? yearsModel(realYears, turnover?.map((t) => ({ year: t.year, value: atBasePrices(t.value, t.year) })) ?? null, bucharestYear(), years.turnoverApart !== null, own) : null;
  const county = flagRows.find((r) => r.county)?.county ?? null;
  // Every signal type in /semnale for this entity and role, CRI or not (audit F24):
  // the CRI section alone hid procedure, MF and ONRC signals from the profile.
  // The criteria of the risk score first, in the role's order, then every other signal.
  const signalTypes = [...criteria, ...FLAG_ORDER.filter((c) => !(criteria as readonly string[]).includes(c)), ...Object.keys(signalCounts).filter((c) => !FLAG_ORDER.includes(c))]
    .filter((code) => (signalCounts[code] ?? 0) > 0 && FLAG_META[code]);
  const inCri = (code: string) => (criteria as readonly string[]).includes(code);
  // Its signals page, `?rol=` only for an entity that both buys and sells (owner, 6 November 2026).
  const entitySignalsUrl = (code: string) => {
    const href = signalUrl(parseSignalState({ tip: code, rol: role, ent: id }));
    return bothRoles ? href : withoutRole(href);
  };
  // The score split into its criteria on the top's bar (ScoreSignals); a score without any stays on the bands.
  const scoreSplit = hasRiskScore && row.score > 0 && Object.values(points).some((n) => (n ?? 0) > 0);
  // The entity's signals page opens on the pattern with the most points (else its first signal); its tabs lead to the rest.
  const firstSignal = (Object.entries(points) as [string, number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0]?.[0] ?? signalTypes[0];
  // Esențial's form of the top's risk cell (owner, 18 November 2026): the same signals by name, from the counts and
  // points read above (the bar's criteria are those with points and parts), each with its meaning on hover.
  const namedSignals = signalNames(signalTypes,
    Object.fromEntries((Object.entries(points) as [RiskCriterion, number][]).filter(([c, n]) => n > 0 && row.scoreParts[c])),
    new Set(Object.keys(SIGNAL_GUIDANCE)), FLAG_ORDER, hasRiskScore);
  const signalHint = (code: string, quiet: boolean) => {
    const meaning = (Object.hasOwn(SIGNAL_GUIDANCE, code) ? signalTip({ code }, role)?.text : null) ?? FLAG_META[code]?.short ?? flagLabel(code);
    return quiet ? `Găsit, prea puțin ca să conteze. ${meaning}` : meaning;
  };
  // The entity's analysis pages, short names; their own titles keep the questions (owner, 4 November 2026). "Semnale"
  // first, the signals page being hard to find from here (owner, 6 November 2026).
  const rolQuery = bothRoles ? `?rol=${rolParam}` : "";
  // What each analysis shows, on hover, focus or a long press; with few records Radiografie and Legături are quieter and
  // say so, never hidden (UX audit Z5-21, 16 November 2026).
  const nRecords = recordCount(txCounts, role);
  const fewRecords = nRecords < 10;
  const few = fewRecords ? ` Puține date: ${countWords(nRecords, "înregistrare", "înregistrări")}.` : "";
  const views: { href: string; label: string; icon: AnalysisKey; note?: string; noteWords?: string; band?: string; hint: string; thin?: boolean }[] = [
    ...(firstSignal ? [{ href: entitySignalsUrl(firstSignal), label: "Semnale", icon: "semnale" as const,
      note: formatInt(signalTypes.length), noteWords: signalTypes.length === 1 ? "un tip de semnal" : `${signalTypeCountLabel(signalTypes.length)} de semnale`,
      hint: "Semnale: tiparele găsite în înregistrări, fiecare cu cazurile și sursele lui. Piste, nu dovezi.",
      ...(hasRiskScore ? { band } : {}) }] : []),
    ...(isAuth ? [{ href: `/entitati/${id}/radiografie`, label: "Radiografie", icon: "radiografie" as const, thin: fewRecords,
      hint: `Radiografie: cine depinde de instituție, loturi care se repetă, achiziții apropiate în timp.${few}` }] : []),
    { href: `/entitati/${id}/legaturi${rolQuery}`, label: "Legături", icon: "legaturi", thin: fewRecords,
      hint: `Legături: drumul banilor spre parteneri și spre partenerii lor.${few}` },
    { href: `/entitati/${id}/comparatii${rolQuery}`, label: "Comparații", icon: "comparatii",
      hint: isAuth ? "Comparații: față de instituții asemănătoare." : "Comparații: față de firme asemănătoare." },
  ];
  // A small profile does not repeat itself (UX audit Z5-14): with at most 5 records, each from another partner, the
  // partner list would be the records table again, so it is left out.
  const partnersRepeatTable = nRecords > 0 && nRecords <= 5 && topPartners.total === nRecords;
  // A firm's two ledger rows open the records table on their records (owner, 15 December 2026): the address keeps
  // the role of an entity that both buys and sells, as the page's other addresses do.
  const wonLink = (how: typeof WON_ALONE | typeof WON_WITH_OTHERS, label: string) => (
    <TableLink href={`?${new URLSearchParams({ ...(bothRoles ? { rol: rolParam } : {}), castigatori: how }).toString()}#achizitii`}
      filter={{ [WINNERS]: { kind: "options", values: [how] } }}>{label}</TableLink>
  );
  const packagesHref = packages ? `/entitati/${id}?${new URLSearchParams({ ...(bothRoles ? { rol: rolParam } : {}), pachet: "da", an: `${packages.from},${packages.to}` }).toString().replace("%2C", ",")}#achizitii` : "";
  // "Pe scurt": the KPI numbers above, the same selection by CPV division, the partner list's top rows.
  const summary = composeEntitySummary({
    role, totalExact, withOthers: own, nDa: txCounts.nDa, nContracts: txCounts.nContracts,
    dateFrom: txCounts.dateFrom, dateTo: txCounts.dateTo, divisions: subjects.divisions,
    nConsortium: subjects.nConsortium, partners: topPartners.rows.slice(0, 3),
    aboveCap,
    // Goods written as packages in the current year and the one before (owner, 3 December 2026); the link opens the
    // table of records with them.
    packages: packages && { ...packages, href: packagesHref },
  });
  // The contracts held out of the total: several of them are a sum, each brought to the base year's prices by its own
  // date; one alone keeps its SEAP value (lib/sum-mode.ts). Only when every one of them is in the rows read.
  const aboveCapReal = aboveCap.count > 1 && aboveCap.rows.length === aboveCap.count
    ? { ...aboveCap, totalExact: aboveCap.rows.reduce((sum, r) => sum + atBasePrices(r.valueRonExact, r.contractDate), 0).toFixed(2) }
    : aboveCap;
  // A domain that is the whole total in SEAP's values is the whole adjusted total too: the total is added up per year
  // here and the domains row by row in the query, and a few bani of rounding must not read „>99%”.
  const wholeDomain = subjects.divisions.find((d) => Number(d.valueExact) === Number(totalExact))?.code;
  const divisionsReal = subjectsReal?.divisions.map((d) => (wholeDomain !== undefined && d.code === wholeDomain ? { ...d, valueExact: totalReal.toFixed(2) } : d));
  // „Pe scurt” at the base year's prices: the same sentence and lists over the adjusted total, domains and partners.
  const summaryReal = summary && divisionsReal && topPartnersReal ? composeEntitySummary({
    role, totalExact: totalReal.toFixed(2), withOthers: own, nDa: txCounts.nDa, nContracts: txCounts.nContracts,
    dateFrom: txCounts.dateFrom, dateTo: txCounts.dateTo, divisions: divisionsReal,
    nConsortium: subjects.nConsortium, partners: topPartnersReal.rows.slice(0, 3), aboveCap: aboveCapReal,
    packages: packages ? { ...packages, goodsValue: packages.goodsValueReal, packageValue: packages.packageValueReal, href: packagesHref } : null,
  }) : null;
  // How much of the recorded value the score reads, in both readings: the direct acquisitions against the page's total.
  const coverage = coverageWords(Number(ledger.valueDa), facts ? facts.total - Number(ledger.valueDa) : Number(ledger.valueCt));
  const coverageReal = coverageWords(Number(ledgerReal.valueDa), factsReal ? factsReal.total - Number(ledgerReal.valueDa) : Number(ledgerReal.valueCt));
  const scoreReads = (share: string) => `${GLOSSARY["scor-risc"].text}\n– Citește doar achizițiile directe: ${share} din valoarea înregistrată. Contractele prin proceduri nu intră în el.`;

  return (
    <>
      {/* Identity */}
      {/* The role is marked for the site's footer, whose note on contracts with several winners follows it (approved.css). */}
      <div className="ehead" id="top" data-entity-role={role}>
        <div className="ehead-main">
          <div className="ehead-role">
          {/* An entity that both buys and sells: its two roles are tabs in the role line's place, each with its records
              (UX audit Z5-13, 16 November 2026); a public company or a foreign firm keeps those words in the line under the name. */}
          {bothRoles ? (
            <nav className="ehead-roles" aria-label="Rolul">
              {(["authority", "supplier"] as const).map((r) => {
                const counts = r === role ? txCounts : otherCounts;
                return (
                  <Link key={r} href={q(base, { rol: r === "supplier" ? "furnizor" : "autoritate", p: undefined })}
                    aria-current={r === role ? "page" : undefined}
                    title={counts ? `${ROLE_LABEL[r]}: ${countWords(recordCount(counts, r), "înregistrare", "înregistrări")}` : ROLE_LABEL[r]}>
                    <span>{r === "authority" ? "Cumpără · autoritate" : "Vinde · furnizor"}</span>
                    {counts && <span className="n">{formatInt(recordCount(counts, r))}</span>}
                  </Link>
                );
              })}
            </nav>
          ) : (
            <p className="eyebrow">
              {role === "authority" && profile?.isPublicCompany ? "Companie publică · autoritate contractantă" : ROLE_LABEL[role]}
              {profile?.isForeign ? ` · ${entityCountryLabel(true, profile.countryCode)}` : ""}
            </p>
          )}
          {/* Tags beside the role, each with its reason on hover or tap (owner, 6 November 2026; beside the role since UX audit
              Z5-15): the buyer's regime or an in-house firm (rf-2026.20), no record in this role for 24 months (rf-2026.22 S8). */}
          {/* A tag of one mode only sits in a box that takes no room of its own (display: contents), so Complet is unchanged. */}
          {headFlags.length > 0 && <div className="ehead-flags" data-only={headFlags.every((f) => f.only === "complet") ? "complet" : undefined}>
            {headFlags.map((f) => {
              const tag = <Term key={`${f.title}-${f.only ?? ""}`} tip hold="box" className="ehead-flag" title={f.title} text={f.text}>{f.label ?? f.title}</Term>;
              return f.only ? <span key={`${f.title}-${f.only}`} data-only={f.only} style={{ display: "contents" }}>{tag}</span> : tag;
            })}
          </div>}
          </div>
          <h1 className="page-title">{titleName(row.name)}</h1>
          <div className="id-meta">
            {bothRoles && (profile?.isPublicCompany || profile?.isForeign) ? (
              <span>{[profile.isPublicCompany ? "companie publică" : null, profile.isForeign ? entityCountryLabel(true, profile.countryCode) : null].filter(Boolean).join(" · ")}</span>
            ) : null}
            {county && !(profile?.isForeign && isAbroadCounty(county)) ? <span>{countyLabel(county)}</span> : null}
            {/* Esențial (owner, 18 November 2026): the name and county say who it is; the CUI, the registries, the registry
                dates and names are for whoever checks (Complet). */}
            {cui ? <span className="mono" data-only="complet">CUI {cui}</span> : null}
            {/* The registries check this CUI, so they sit beside it as quiet links (owner, 4 November 2026). No
                e-licitatie entity link: SICAP has no per-entity page, and every record deep-links to its source. */}
            {registryCui ? (
              <span className="ehead-reg" data-only="complet">
                {registryLinks(registryCui, cleanName(row.name)).map((l) => (
                  <a key={l.label} href={l.url} target="_blank" rel="noopener noreferrer">
                    {l.label} <span aria-hidden="true">↗</span>
                  </a>
                ))}
              </span>
            ) : null}
            {/* Since when the firm exists and which years its records cover, without opening a block (UX audit Z5-17). */}
            {registered && registryCui !== null && (registered.on || registered.year) ? (
              <span className="ent-tip" data-only="complet">înființată {registered.on ? `${registered.on.slice(5, 7)}.${registered.on.slice(0, 4)}` : registered.year}{" "}
                <Term tip title="Înființată" text={`Data primei înmatriculări a acestui CUI la Registrul Comerțului${registered.on ? `: ${formatCalendarDate(registered.on)}` : ""}.`} /></span>
            ) : null}
            {txCounts.dateFrom && txCounts.dateTo ? (
              <span>înregistrări {txCounts.dateFrom.slice(0, 4) === txCounts.dateTo.slice(0, 4) ? txCounts.dateFrom.slice(0, 4) : `${txCounts.dateFrom.slice(0, 4)}–${txCounts.dateTo.slice(0, 4)}`}</span>
            ) : null}
            {/* The title is tidied for reading (owner, 21 November 2026, lib/tidy-name.ts); whoever checks sees the source's spelling. */}
            {titleName(row.name) !== cleanName(row.name) ? (
              <span className="ent-tip" data-only="complet">
                numele în SICAP <Term tip title="Numele în SICAP" text={`${cleanName(row.name)}. Titlul îl scrie cu litere mici și diacritice; căutarea și exporturile folosesc numele din sursă.`} />
              </span>
            ) : null}
            {registryNames.length > 0 ? (
              <span className="ent-tip" data-only="complet">
                în registru: {registryNames.slice(0, 2).join(" · ")} <Term tip id="nume-registru" />
              </span>
            ) : null}
            {cuiUncorroborated ? (
              // The CUI's own warning goes with the CUI (both or neither).
              // A warning on the identity explains itself on hover or a tap, never by a native title (audit of 20 November 2026).
              <span data-only="complet"><Term tip hold="line" title="Număr necoroborat cu ONRC" text={registryCollision
                ? "La verificarea manuală, ONRC înregistrează acest număr la o altă firmă decât cea din SEAP. Nu afișăm reprezentanți, bilanț sau linkuri de registru pentru el."
                : "Numărul trece cifra de control a unui CUI, dar sursa indică o firmă străină, iar ONRC nu înregistrează acest număr sub un nume asemănător. Nu afișăm reprezentanți, bilanț sau linkuri de registru pentru el."}>
                număr necoroborat cu ONRC
              </Term></span>
            ) : null}
            {/* A hand-reviewed correction of the source names this entity (owner, 21 November 2026): its row in the
                methodology says what SEAP holds, what the site shows and why. Complet only. */}
            {correction ? (
              <span className="ent-tip" data-only="complet">
                <Link href={`/metodologie#${correction}`} prefetch={false}>date corectate</Link>
              </span>
            ) : null}
          </div>
        </div>
        {/* Only the two things a reader does with the entity; the analyses are pages, linked once beside the tabs
            (owner, 4 November 2026). */}
        <div className="ehead-acts">
          {/* The page as a PDF, for whoever sends or posts it (owner, 6 December 2026); open to anyone, in both modes. */}
          <ExportButton entityId={id} role={rolParam as "furnizor" | "autoritate"} isAuth={isAuth}
            years={txCounts.dateFrom && txCounts.dateTo ? { from: Number(txCounts.dateFrom.slice(0, 4)), to: Number(txCounts.dateTo.slice(0, 4)) } : null} />
          <FollowButton
            spec={{ block: "stat", measure: "value", filters: isAuth ? { authorityId: Number(id), authorityName: cleanName(row.name) } : { supplierId: Number(id), supplierName: cleanName(row.name) } }}
            title={`${cleanName(row.name)} — valoarea achizițiilor`} back={{ href: `/entitati/${id}`, label: cleanName(row.name) }} label="Urmărește" hint="Urmărește modificările" arrow={false}
          />
          <ClipButton kind="entity" refId={id} label={cleanName(row.name)} primary />
        </div>
      </div>
      {/* The same analyses on a phone, where the tab row scrolls sideways and would hide them. */}
      {/* Esențial (owner, 18 November 2026): Radiografie, Legături and Comparații belong to Complet, and the signals are
          named in the top, each a link to its page; the row goes whole (here and beside the tabs, SectionNav). */}
      <nav className="ehead-views" aria-label="Analize" data-only="complet">
        {views.map((v) => <HintLink key={v.href} href={v.href} hint={v.hint} dataBand={v.band} className={v.thin ? "is-thin" : undefined}
          ariaLabel={v.noteWords ? `${v.label}, ${v.noteWords}` : undefined}><AnalysisIcon name={v.icon} />{v.label}{v.note && <span className="n">{v.note}</span>}</HintLink>)}
      </nav>

      {successor && continuedAt ? (
        <p className="ent-successor" role="note">
          {successor.kind === "succesor"
            ? <>Activitatea continuă{successor.since ? ` din ${successor.since}` : ""} sub alt CUI: </>
            : <>Cont secundar al instituției </>}
          <Link prefetch={false} href={`/entitati/${continuedAt.id}`}>{continuedAt.name}</Link>
          {continuedAt.cui ? <span className="mono"> (CUI {continuedAt.cui})</span> : null}
          <span aria-hidden="true"> →</span>
        </p>
      ) : null}
      {!bothRoles && sp["rol"] !== undefined && <DropRolParam />}
      {/* The page's tabs right under its header, above the summary they start with (owner, 2 November 2026). */}
      <SectionNav
        name={titleName(row.name)}
        items={[
          { id: "top", label: "Rezumat" },
          // In the page's order (critique of 2 November 2026): the representatives come right after the summary,
          // an individual practice's holder last, before the explanations.
          ...(reps.length > 0 ? [{ id: "conducere", label: "Conducere" }] : []),
          // Then the partners and the acquisitions (owner, 4 November 2026); the signals are their own page, "Semnale →"
          // among the analyses, and the score's parts are in the top (owner, 6 November 2026).
          ...(partnersRepeatTable ? [] : [{ id: "parteneri", label: isAuth ? "Furnizori" : "Autorități" }]),
          { id: "achizitii", label: "Achiziții", count: formatInt(nRecords), countWords: countWords(nRecords, "înregistrare", "înregistrări") },
          ...(reps.length === 0 && holderTwin ? [{ id: "conducere", label: "Titular" }] : []),
          ...views,
        ]}
      />

      {/* The top (owner, 2 November 2026): the risk on its bands, a ledger of the activity per channel (its swatches
          are the chart's legend) and the value per year. The score's criteria are on its bar, each a link to its page on
          /semnale (owner, 6 November 2026). */}
      <div className={`ent-top${years ? "" : " ent-top--no-years"}`}>
        {/* The score, its bar and bands, the peers and the method: Complet's (owner, 18 November 2026). */}
        <div className="ent-risk" data-only="complet">
          <p className="ent-risk-read">
            {/* From what the score is formed (owner, 19 November 2026): on the number itself, in a box over the page; the
                fold „Cum se formează riscul?” at the page's end is gone and its rules are the guide's (#indice). Only
                where a score can be (UX audit Z5-14). */}
            {hasRiskScore && row.nDas >= RISK_MIN_DAS
              ? <Term tip hold="line" className="ent-score-how" title="Din ce e format scorul" text={scoreFound.length > 0 ? <>
                {scoreFound.map((code) => <span key={code} className="ent-how-n">
                  <b>+{formatInt(points[code] ?? 0)}</b> · <Link href={`/metodologie#${code}`}>{flagLabel(code)}</Link> · {riskFact(code, row.scoreParts[code]!, role)}
                </span>)}
                {scoreMissing > 0 && <span className="ent-how-n">{scoreMissing === 1 ? "Un alt tipar din scor nu apare" : `Alte ${countWords(scoreMissing, "tipar", "tipare")} din scor nu apar`} la {role === "authority" ? "această instituție" : "această firmă"}.</span>}
              </> : <span className="ent-how-n">Niciun tipar din scor nu apare la {role === "authority" ? "această instituție" : "această firmă"}.</span>}>
                <b data-band={band}>{riskScoreText(row.score)}</b>
              </Term>
              : <b data-band={hasRiskScore ? band : "none"}>{hasRiskScore ? riskScoreText(row.score) : "—"}</b>}
            {/* rf-2026.22 (S7): the score reads only the direct acquisitions; how much of the money that is waits in the
                label's own explanation (owner, 17 November 2026: less small print under the bar). */}
            <span className="ent-tip">{hasRiskScore && ledger.nCt > 0
              // The share follows the sums on screen (lib/sum-mode.ts): the label is in the page once per reading when the two differ.
              ? coverage === coverageReal
                ? <Term tip hold="line" title={GLOSSARY["scor-risc"].title} text={scoreReads(coverage)}>{riskLabel(row.score)}</Term>
                : <StillSum nominal={<Term tip hold="line" title={GLOSSARY["scor-risc"].title} text={scoreReads(coverage)}>{riskLabel(row.score)}</Term>}
                    real={<Term tip hold="line" title={GLOSSARY["scor-risc"].title} text={scoreReads(coverageReal)}>{riskLabel(row.score)}</Term>} />
              : <Term tip hold="line" id="scor-risc">{hasRiskScore ? riskLabel(row.score) : row.nDas < RISK_MIN_DAS ? "fără scor" : "risc necalculat"}</Term>}
</span>
          </p>
          {/* Why there is no score, in one line, so the card does not read as empty (polish L12, 20 November 2026). */}
          {!hasRiskScore && row.nDas < RISK_MIN_DAS && <p className="ent-risk-why">{row.nDas === 0
            ? `Scorul citește doar achizițiile directe, iar ${role === "authority" ? "instituția" : "firma"} nu are niciuna.`
            : `Scorul cere cel puțin ${RISK_MIN_DAS} achiziții directe; aici sunt ${formatInt(row.nDas)}.`}</p>}
          {/* Where the score comes from (owner, 6 November 2026): its criteria on the bar, each a link to its pattern's page. */}
          <ScoreSignals hasRiskScore={hasRiskScore} score={row.score} parts={row.scoreParts} points={points} signalTypes={signalTypes}
            signalCounts={signalCounts} noScoreReason={noScoreReason} signalsHref={entitySignalsUrl} />
          {hasRiskScore && !scoreSplit && (
            // The bands stay; the score's marker appears where it is, never sliding in from 0 (owner, 6 November 2026).
            <div className="ent-risk-scale" aria-hidden="true" data-chart>
              <span className="ent-risk-track" style={{ gridTemplateColumns: `${RISK_SCALE_SLAB}fr ${RISK_BAND_MIN.moderat - RISK_SCALE_SLAB}fr ${RISK_BAND_MIN.puternic - RISK_BAND_MIN.moderat}fr ${100 - RISK_BAND_MIN.puternic}fr` }}><i /><i /><i /><i /></span>
              <span className="ent-risk-marker cm-fade" style={{ left: `${Math.min(99, Math.max(1, row.score))}%` }} />
              <span className="ent-risk-ticks">
                <span style={{ left: `${RISK_SCALE_SLAB}%` }}>slab</span>
                <span style={{ left: `${RISK_BAND_MIN.moderat}%` }}>moderat</span>
                <span style={{ left: `${RISK_BAND_MIN.puternic}%` }}>pronunțat</span>
              </span>
            </div>
          )}
          {/* A firm's long domain name in its explanation, not in the narrow column (UX audit Z5-16, 16 November 2026). */}
          {peerLine && (() => {
            const peer = riskPeerParts(peerLine);
            return <p className="ent-risk-peer ent-tip">{peer.words}{peer.domain && <> <Term tip title="Același domeniu" text={`„${peer.domain}”: domeniul principal al firmei. Locul e printre firmele lui cu cel puțin 10 achiziții directe.`} /></>}</p>;
          })()}
          {(hasRiskScore || signalTypes.length > 0) && <Link href="/metodologie#indice" className="ent-risk-method">Cum se calculează →</Link>}
        </div>
        {/* Esențial's risk, in words (owner, 18 November 2026): every pattern found by name, each a link to its page with
            its meaning on hover, those found but too few to count last and dashed, then the one „Pistă, nu dovadă”. With
            no signal there is no box and the ledger takes the strip (esential-entitate.css). */}
        {namedSignals.length > 0 && (
          <div className="ent-sigwords" data-only="esential">
            <p className="ent-sigwords-h">Semnale</p>
            <ul>
              {namedSignals.map(({ code, quiet }) => (
                <li key={code}>
                  <HintLink href={entitySignalsUrl(code)} hint={signalHint(code, quiet)} className={`flag-badge${quiet ? " is-quiet" : ""}`}>{flagLabel(code)}</HintLink>
                </li>
              ))}
            </ul>
            <p className="ent-sigwords-foot">Pistă, nu <span className="ent-sigwords-keep">dovadă <InfoMark title="De știut" text="Un tipar e o pistă de verificat, nu o dovadă." /></span></p>
          </div>
        )}
        <div className="ent-activity">
        <table className="ent-ledger">
          <thead><tr><th scope="col"><span className="sr-only">Felul achiziției</span></th><th scope="col">Înregistrări</th><th scope="col">Valoare</th></tr></thead>
          <tbody>
            {facts && factsReal ? <>
              {/* A firm that won contracts with other winners (owner, 15 December 2026): its two facts in the channels'
                  place, so the ledger is no taller; they add up to the total, and their swatches are the chart's legend.
                  Each label opens the records table on its records, a quiet link like „Total înregistrat” (no arrow:
                  with one the second label wraps on a phone and the ledger grows). The "?" never starts a line of its
                  own: the space before it does not break. */}
              <tr>
                <th scope="row"><span className="ent-ledger-label"><i className="ent-sw ent-sw-alone" data-only="complet" />{facts.nAlone > 0 ? wonLink(WON_ALONE, "Singură") : <span>Singură</span>}</span></th>
                <td className="ent-ledger-n">{formatInt(facts.nAlone)}</td>
                <td><StillSum nominal={formatRon(facts.alone)} real={formatRon(factsReal.alone)} /></td>
              </tr>
              <tr>
                <th scope="row"><span className="ent-ledger-label"><i className="ent-sw ent-sw-joint" data-only="complet" /><span className="ent-tip">{wonLink(WON_WITH_OTHERS, "Cu alți câștigători")}<span className="ent-keep">&nbsp;<Term tip title={WITH_OTHERS_TIP.title} text={WITH_OTHERS_TIP.text} /></span></span></span></th>
                <td className="ent-ledger-n">{formatInt(facts.nJoint)}</td>
                <td><StillSum nominal={formatRon(facts.joint)} real={formatRon(factsReal.joint)} /></td>
              </tr>
            </> : <>
            <tr>
              <th scope="row"><span className="ent-ledger-label"><i className="ent-sw ent-sw-da" data-only="complet" />{ledger.nDa > 0
                ? <TableLink href="?tip=directe#achizitii" filter={{ tip: { kind: "options", values: ["directe"] } }}>Achiziții directe&nbsp;→</TableLink>
                : <span>Achiziții directe</span>}</span></th>
              <td className="ent-ledger-n">{formatInt(ledger.nDa)}</td>
              <td><StillSum nominal={formatRon(Number(ledger.valueDa))} real={formatRon(Number(ledgerReal.valueDa))} /></td>
            </tr>
            {ledger.nCt > 0 && (
              <tr>
                <th scope="row"><span className="ent-ledger-label"><i className="ent-sw ent-sw-ct" data-only="complet" /><TableLink href="?tip=contracte#achizitii" filter={{ tip: { kind: "options", values: ["contracte"] } }}>Contracte prin proceduri&nbsp;→</TableLink></span></th>
                <td className="ent-ledger-n">{formatInt(ledger.nCt)}</td>
                <td><StillSum nominal={formatRon(Number(ledger.valueCt))} real={formatRon(Number(ledgerReal.valueCt))} /></td>
              </tr>
            )}
            </>}
            <tr className="ent-ledger-total">
              <th scope="row"><span className="ent-ledger-label"><i className="ent-sw" data-only="complet" /><span className="ent-tip"><TableLink href="#achizitii" filter={{}}>Total înregistrat</TableLink> {isAuth && subjects.nConsortium > 0
                // An institution's contracts with several winners join this explanation (owner, 17 November 2026; before:
                // a line of their own under the top). Its total does not depend on how they divide between the winners.
                ? <Term tip title={glossaryEntry("valoare-inregistrata").title} text={`${glossaryEntry("valoare-inregistrata").text} ${roCount(subjects.nConsortium, "Un contract are", "contracte au")} mai mulți câștigători.`} />
                : <Term tip id="valoare-inregistrata" />}</span></span></th>
              <td className="ent-ledger-n">{formatInt(ledger.nDa + ledger.nCt)}</td>
              <td><StillSum nominal={formatRon(Number(totalExact))} real={formatRon(totalReal)} /></td>
            </tr>
            {/* A firm's employees and turnover from its balance sheet: Complet's (owner, 18 November 2026). */}
            {role === "supplier" && registryCui !== null && profile?.employees != null && (
              <tr className="ent-ledger-fin" data-only="complet">
                <th scope="row"><span className="ent-ledger-label"><i className="ent-sw" /><span>Angajați (bilanț {profile.employeesYear})</span></span></th>
                <td className="ent-ledger-n" />
                <td>{formatInt(profile.employees)}</td>
              </tr>
            )}
            {role === "supplier" && registryCui !== null && profile?.netTurnover != null && profile.netTurnover > 0 && (
              <tr className="ent-ledger-fin" data-only="complet">
                <th scope="row"><span className="ent-ledger-label"><i className={`ent-sw${years?.turnover ? " ent-sw-turnover" : ""}`} /><span>Cifră de afaceri ({profile.employeesYear})</span></span></th>
                <td className="ent-ledger-n" />
                <td>{formatRon(profile.netTurnover)}</td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
        {years && <EntityYears model={years} real={yearsReal} title={isAuth ? "Cât a atribuit, pe ani" : "Cât a câștigat, pe ani"} />}
      </div>

      {/* What the top's figures leave out; an institution's contracts with several winners are counted in the total's (?). */}
      {summary && <SummaryNotes notes={summary.notes} real={summaryReal ? summaryReal.notes : null} />}
      {summary && <EntityBrief summary={summary} real={summaryReal} />}

      {/* Legal representatives (ONRC snapshot). A register filler is never a person (UX audit Z5-26); the „other firms”
          column only when someone has any; on a phone each person is one line and the first five are shown. */}
      {reps.length > 0 && (() => {
        const people = reps.filter((r, i) => !isFillerRep(r.personName) || reps.findIndex((x) => isFillerRep(x.personName)) === i);
        const others = people.some((r) => !isFillerRep(r.personName) && ((r.nOtherFirms > 0 && r.personKey) || r.nOtherOnrcOnly > 0));
        // Esențial keeps Conducere strict (owner, 18 November 2026): the name, the role and „încă N firme →”; the birth
        // note and „N firme fără achiziții publice” are Complet's. A cell left without a link says „—” (and a phone drops
        // it, as it drops Complet's empty ones); a column without any link goes whole.
        const linked = (r: (typeof people)[number]) => !isFillerRep(r.personName) && r.nOtherFirms > 0 && !!r.personKey;
        const othersOnly = others && !people.some(linked) ? "complet" : undefined;
        return (
        <section className="section" id="conducere">
          <h2 className="ent-tip">Conducere <Term tip id="conducere-onrc" /></h2>
          <RepsMore hidden={Math.max(0, people.length - REPS_SHOWN)}>
          <table className="rank reps-table">
            <thead>
              <tr>
                <th>Persoană</th>
                <th>Calitate</th>
                {others && <th data-only={othersOnly}>Alte firme reprezentate</th>}
              </tr>
            </thead>
            <tbody>
              {people.map((r, i) => isFillerRep(r.personName) ? (
                <tr key={`filler-${i}`} className={i >= REPS_SHOWN ? "rep-more" : undefined}>
                  <td className="rep-name"><span className="rep-n rep-none">fără reprezentant declarat</span></td>
                  <td className="county rep-cal">{r.calitate ?? "—"}</td>
                  {others && <td className="rep-other" data-empty="1" data-only={othersOnly} />}
                </tr>
              ) : (
                <tr key={`${r.personName}-${i}`} className={i >= REPS_SHOWN ? "rep-more" : undefined}>
                  <td className="rep-name">
                    <span className="rep-n">{cleanName(r.personName)}</span>
                    {(r.birthYear || r.birthDateImplausible) && (
                      <span className="county rep-b" data-only="complet">
                        {" "}
                        {birthNote({ ...r, birthLocality: r.birthLocality ? cleanName(r.birthLocality) : null })}
                      </span>
                    )}
                  </td>
                  <td className="county rep-cal">{r.calitate ?? "—"}</td>
                  {others && <td className="rep-other" data-empty={r.nOtherFirms === 0 && r.nOtherOnrcOnly === 0 ? "1" : undefined}
                    data-only={othersOnly} data-esential-empty={linked(r) ? undefined : "1"}>
                    {r.nOtherFirms > 0 && r.personKey ? (
                      <a href={personFirmsUrl(r.personKey, cleanName(r.personName))}>
                        {r.nOtherFirms === 1 ? "încă o firmă" : `încă ${countWords(r.nOtherFirms, "firmă", "firme")}`} →
                      </a>
                    ) : null}
                    {r.nOtherOnrcOnly > 0 && (
                      <span className="county" data-only="complet">
                        {r.nOtherFirms > 0 ? " + " : ""}
                        {r.nOtherOnrcOnly === 1
                          ? "o firmă fără achiziții publice"
                          : `${countWords(r.nOtherOnrcOnly, "firmă", "firme")} fără achiziții publice`}
                      </span>
                    )}
                    {r.nOtherFirms === 0 && r.nOtherOnrcOnly === 0 && "—"}
                    {!linked(r) && r.nOtherOnrcOnly > 0 && <span data-only="esential">—</span>}
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
          </RepsMore>
        </section>
        );
      })()}

      {/* Counterparties */}
      {!partnersRepeatTable && <section className="section" id="parteneri">
        <h2>{isAuth ? "Principalii furnizori" : "Principalele autorități"}</h2>
        {/* Both rankings are in the page (lib/sum-mode.ts): by the value in SEAP and by the adjusted one, laid out in
            the same place and turned together, so the list keeps its height whichever is shown. */}
        <PartnersPair
          key={`${id}-${role}`}
          entityId={id}
          entityName={cleanName(row.name)}
          role={rolParam as "furnizor" | "autoritate"}
          isAuth={isAuth}
          own={own}
          initial={topPartners}
          initialReal={topPartnersReal}
        />
      </section>}

      {/* Transactions — client table: 10/pagină, sortabil, filtre fără reload; page 1 from the server */}
      <section className="section" id="achizitii">
        <h2>Toate înregistrările</h2>
        <TxTable
          key={`${id}:${rolParam}:${writeFilters(txColumns(isAuth), "", txFilters)}`}
          entityId={id}
          role={rolParam as "furnizor" | "autoritate"}
          isAuth={isAuth}
          initial={txFilters}
          first={txFirst}
          initialPage={txPage}
          askHref={entityTxSearchUrl(id, cleanName(row.name), role, "all")}
          count={nRecords}
        />
      </section>

      {/* What the totals leave out (owner, 6 December 2026, after a visitor looked for an award notice in a firm's
          list; 21 December 2026: one table for all of it, in the records table's model, the reason in its own column):
          framework agreements, publications SEAP names in two ways, contracts whose value is held as a probable mistake
          and the direct acquisitions no total counts. Absent when the entity has nothing outside the totals. */}
      {outside && outside.all > 0 && (
        <section className="section ent-outside" id="in-afara-totalurilor">
          <h2 className="ent-tip">În afara totalurilor <Term tip id="in-afara-totalurilor" /></h2>
          <OutsideTable
            key={`${id}:${rolParam}:${writeFilters(outsideColumns(isAuth), "", outsideFilters)}`}
            entityId={id}
            role={rolParam as "furnizor" | "autoritate"}
            isAuth={isAuth}
            initial={outsideFilters}
            first={outside}
            initialPage={outsidePage}
          />
        </section>
      )}

      {/* An individual practice has no ONRC representative: the one register person with its holder's name, a lead
          (owner decision of 1 November 2026, variant B); never a signal, a risk or a count of the person's firms. Last before
          the explanations at the foot of the page (owner, same day). */}
      {reps.length === 0 && holderTwin && (
        <section className="section" id="conducere">
          <h2 className="ent-tip">Titular <Term tip id="acelasi-nume" /></h2>
          <p className="holder-twin">
            Același nume în Registrul Comerțului:{" "}
            <a href={personFirmsUrl(holderTwin.personKey, cleanName(holderTwin.name))}>{cleanName(holderTwin.name)}</a>
            {holderTwin.birthYear && (
              <span className="county"> {birthNote({ birthYear: holderTwin.birthYear, birthLocality: holderTwin.locality ? cleanName(holderTwin.locality) : null })}</span>
            )}
            {" · "}{holderTwin.firms === 1 ? "administrator la o firmă" : `administrator la ${countWords(holderTwin.firms, "firmă", "firme")}`}
            {" · "}<span className="county">potrivire doar după nume</span>
          </p>
        </section>
      )}

      {/* What this page's numbers include (owner, 19 November 2026): quiet words whose box floats over the page, in
          place of the fold „Ce includ aceste cifre?” that opened in it. Only what is this entity's: the rules of every
          total are the guide's (#totaluri). Complet's (owner, 18 November 2026); „valoare înregistrată” stays at the
          total's (?) and in the footer. The score's parts are on the score, at the top. */}
      <p className="ent-how" data-only="complet">
        <Term tip hold="line" title="Ce includ cifrele" text={<>
          {/* A contract with several winners (owner, 15 December 2026): what each role's figures do with it. A firm's
              two facts took the channels' place in the ledger, so the channels of what it won alone are said here (in
              a box over the page, so each reading is written at its own width). */}
          {facts && factsReal && <>
            <span className="ent-how-n">Singură: {countWords(ledger.nDa, "achiziție directă", "achiziții directe")} (<Sum nominal={formatRon(Number(ledger.valueDa))} real={formatRon(Number(ledgerReal.valueDa))} />) și {countWords(ledger.nCt - ledger.nJoint, "contract", "contracte")} (<Sum nominal={formatRon(facts.alone - Number(ledger.valueDa))} real={formatRon(factsReal.alone - Number(ledgerReal.valueDa))} />).</span>
            <span className="ent-how-n">Cu alți câștigători: valoarea întreagă a fiecărui contract. Totalul firmei nu se adună cu al altor firme.</span>
          </>}
          {isAuth && subjects.nConsortium > 0 && <span className="ent-how-n">{roCount(subjects.nConsortium, "Un contract are", "contracte au")} mai mulți câștigători: totalul instituției {subjects.nConsortium === 1 ? "îl" : "le"} numără o dată; între firme, valoarea e împărțită egal, ca estimare.</span>}
          <span className="ent-how-n">Înregistrări datate: {txCounts.dateFrom ? formatCalendarDate(txCounts.dateFrom) : "dată necunoscută"} — {txCounts.dateTo ? formatCalendarDate(txCounts.dateTo) : "dată necunoscută"}.</span>
          {/* One line for everything the totals leave out (owner, 21 December 2026): the list says why, row by row. */}
          {outside && outside.all > 0 && <span className="ent-how-n">Ce nu intră în totaluri e listat la <a href="#in-afara-totalurilor">„În afara totalurilor”</a>, cu motivul pe fiecare rând.</span>}
          {cuiUncorroborated && <span className="ent-how-n">{registryCollision
            ? <>Numărul {cui} apare în SEAP la această firmă, dar ONRC îl înregistrează la o altă firmă. Am verificat manual diferența. Nu afișăm pentru el reprezentanți ONRC, date din bilanț sau semnale bazate pe bilanț.</>
            : <>Numărul {cui} trece cifra de control a unui CUI românesc, dar sursa indică o firmă străină, iar ONRC nu înregistrează acest număr sub un nume asemănător. Poate fi un cod fiscal străin. Nu afișăm pentru el reprezentanți ONRC, date din bilanț sau semnale bazate pe bilanț.</>}</span>}
          <span className="ent-how-n">Ce intră în orice total e în <Link href="/metodologie#totaluri">Ghid</Link>.</span>
        </>}>Ce includ cifrele</Term>
      </p>
    </>
  );
}
