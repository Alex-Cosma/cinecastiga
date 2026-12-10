import { NextResponse } from "next/server";
import { createDb, type DbSql } from "@seap/db";
import { NEWER_VERSION_LINK, validateSpec, type AskSpec } from "@/lib/ask/spec";
import { localityScopeError } from "@/lib/ask/question-ui";
import { ground } from "@/lib/ask/ground";
import {
  runSpec,
  TABLE_SORTS,
  type TableOpts,
  type TableSort,
} from "@/lib/ask/compile";
import { buildPills } from "@/lib/ask/pills";
import { withAdjusted } from "../../../lib/ask/adjusted";
import { twinAgrees } from "../../../lib/ask/real-shared";
import { answerLabels } from "../../../lib/ask/filters/title";
import { trendListSpec, type TrendList } from "@/lib/ask/trend-shared";
import { interpret } from "@/lib/ask/llm";
import { resolvedSpec } from "@/lib/ask/resolved-spec";
import { devlog } from "@/lib/devlog";
import { errorMessage, queryFailureResponse } from "../../../lib/api-error";
import { ANSWER_ERROR } from "../../../lib/ask/answer-text";
import { townHallOf } from "../../../lib/ask/town-hall";
import { cpvCodeName, isCpvCodeTerm } from "../../../lib/ask/cpv-label";
import { readableCpvName } from "../../../lib/entity-summary";
import { cachedSpelling } from "../../../lib/intent/vocabulary-sql";
import { termSpelling } from "../../../lib/ask/term-spelling";
import { NATURAL_LANGUAGE_ENABLED, NATURAL_LANGUAGE_UNAVAILABLE } from "@/lib/ask/features";

/**
 * POST /api/ask
 *   { question: string }  → LLM interprets → spec → grounded → executed
 *   { spec: AskSpec }     → deterministic path, no LLM (also used by "refine")
 *
 * Response envelope mirrors the mockup: question → am înțeles (pills) →
 * acoperire & limite (caveats) → result block → displaySql.
 */

const g = globalThis as unknown as { __seapAskSql?: DbSql };
function db(): DbSql {
  if (!g.__seapAskSql) g.__seapAskSql = createDb(undefined, { max: 6 }).sql;
  return g.__seapAskSql;
}

export async function POST(req: Request) {
  let body: {
    question?: unknown;
    spec?: unknown;
    tablePage?: unknown;
    tableSort?: unknown;
    tableDir?: unknown;
    /** The same answer once more with its sums at the base year's prices (lib/ask/adjusted.ts), beside it. */
    real?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Body invalid (JSON)." },
      { status: 400 },
    );
  }

  let spec: AskSpec;
  let question: string | null = null;
  let model: string | null = null;

  if (typeof body.question === "string" && body.question.trim().length > 0) {
    if (!NATURAL_LANGUAGE_ENABLED) {
      return NextResponse.json(
        { ok: false, error: NATURAL_LANGUAGE_UNAVAILABLE },
        { status: 501 },
      );
    }
    question = body.question.trim().slice(0, 500);
    const it = await interpret(question);
    if ("error" in it) {
      return NextResponse.json(
        { ok: false, error: it.error },
        { status: it.status ?? 500 },
      );
    }
    spec = it.spec;
    model = it.model;
  } else if (body.spec !== undefined) {
    // A key this release reads but does not apply is refused before grounding (plan F0a).
    const v = validateSpec(body.spec, { refuseNewer: NEWER_VERSION_LINK });
    if ("error" in v) {
      return NextResponse.json({ ok: false, error: v.error }, { status: v.newer ? 422 : 400 });
    }
    spec = v;
  } else {
    return NextResponse.json(
      { ok: false, error: "Trimite { question } sau { spec }." },
      { status: 400 },
    );
  }

  // a locality the view cannot honour is refused, as in the builder (never run degenerate or ignored)
  const localityError = localityScopeError(spec);
  if (localityError) return NextResponse.json({ ok: false, error: localityError, spec }, { status: 400 });

  const tableOpts: TableOpts = {};
  if (Number.isFinite(Number(body.tablePage)))
    tableOpts.page = Math.max(0, Math.floor(Number(body.tablePage)));
  if (
    typeof body.tableSort === "string" &&
    (TABLE_SORTS as readonly string[]).includes(body.tableSort)
  )
    tableOpts.sort = body.tableSort as TableSort;
  if (body.tableDir === "asc" || body.tableDir === "desc")
    tableOpts.dir = body.tableDir;

  const sql = db();
  // A CPV code's name beside the answer (S4: the title said „CPV 45” until the page's own lookup came back).
  const cpvTerm = spec.filters.cpvTerm === undefined ? "" : String(spec.filters.cpvTerm);
  const cpvName = isCpvCodeTerm(cpvTerm) ? cpvCodeName(sql, cpvTerm).catch(() => null) : Promise.resolve(null);
  // Words stored without diacritics („lucrari drumuri”): their written form, for the title and the pills.
  const spelling = cpvTerm && !isCpvCodeTerm(cpvTerm) ? cachedSpelling(sql).then((map) => termSpelling(cpvTerm, map)).catch(() => null) : Promise.resolve(null);
  try {
    const grounding = await ground(sql, spec.filters, spec.population);
    // The adjusted reading (owner, 10 December 2026): the same question, the same records, every sum at the base
    // year's prices. Run beside the answer and never instead of it; a failure or a disagreement leaves it out.
    // The risk profiles' sums are processing's stored twins (adjusted.ts): without them at this base year the run
    // fails and the page says „neajustat”. A profile's place among its peers states no sum: nothing to run.
    const adjustedRun = body.real === true && spec.block !== "distribution"
      ? withAdjusted(sql, () => runSpec(sql, spec, grounding, tableOpts)).catch((e: unknown) => { devlog("ask", { spec, adjusted: false, error: errorMessage(e) }); return { error: errorMessage(e), caveats: [] }; })
      : null;
    const result = await runSpec(sql, spec, grounding, tableOpts);
    const twin = adjustedRun ? await adjustedRun : null;
    if ("error" in result) {
      devlog("ask", { question, spec, ok: false, error: result.error });
      return NextResponse.json(
        {
          ok: false,
          error: result.error,
          caveats: result.caveats,
          spec,
          question,
        },
        { status: 200 },
      );
    }
    devlog("ask", { question, spec, ok: true, tookMs: result.tookMs });
    const codeName = await cpvName;
    // "primăria X" in the title links to the town hall's page: its identity with the largest value (owner, 4 Nov 2026).
    const townHall = spec.filters.uatSiruta ? await townHallOf(sql, grounding.uat?.authorityIds ?? []).catch(() => null) : null;
    // The words of each display state of the strip, with the same functions (plan §2.3): the map's lens,
    // and each list of a trend (its group buttons switch on the lists already fetched).
    const executedMonths = result.executed?.months;
    const byList = result.displaySqlByList;
    const variants = result.displaySqlByMeasure || byList ? {
      ...(result.displaySqlByMeasure ? { measure: Object.fromEntries((Object.keys(result.displaySqlByMeasure) as ("value" | "count" | "value_per_capita")[]).map((measure) => [measure, {
        pills: buildPills({ ...spec, measure }, grounding, { executedMonths }), displaySql: result.displaySqlByMeasure![measure],
      }])) } : {}),
      ...(byList ? { trend: Object.fromEntries((Object.keys(byList) as TrendList[]).map((list) => [list, {
        pills: buildPills(trendListSpec(spec, list), grounding, { executedMonths }), displaySql: byList[list]!,
      }])) } : {}),
    } : undefined;
    return NextResponse.json({
      ok: true,
      question,
      model,
      spec: resolvedSpec(spec, grounding),
      ...(codeName ? { cpvName: readableCpvName(codeName) } : {}),
      ...(await spelling.then((words) => words ? { spelling: words } : {})),
      ...(townHall ? { townHall } : {}),
      executedAt: new Date().toISOString(),
      pills: buildPills(spec, grounding, { executedMonths: result.executed?.months, ...answerLabels(result) }),
      caveats: result.caveats,
      data: result.data,
      // The sums at the base year's prices, beside the answer (lib/ask/real-shared.ts); asked for and not there, the page says „neajustat”.
      ...(body.real === true && spec.block !== "distribution" ? twin && !("error" in twin) && twinAgrees(result.data, twin.data) ? { real: twin.data } : { realMissing: true, ...(process.env.NODE_ENV !== "production" ? { realWhy: !twin ? "no adjusted reading for this block" : "error" in twin ? twin.error : "the adjusted answer counts other records" } : {}) } : {}),
      ...(result.partialYears ? { partialYears: result.partialYears } : {}),
      // A trend's months as executed; `spec` keeps `auto` (plan §2.8).
      ...(result.executed ? { executed: result.executed } : {}),
      displaySql: result.displaySql,
      ...(variants ? { variants } : {}),
      tookMs: result.tookMs,
    });
  } catch (e) {
    devlog("ask", { question, spec, ok: false, error: errorMessage(e) });
    return queryFailureResponse("api/ask", e, {
      timeout: "Interogarea a depășit limita de timp (20s). Încearcă o întrebare mai restrânsă (un județ, o perioadă).",
      failure: ANSWER_ERROR,
      timeoutStatus: 200,
      extra: { spec, question },
    });
  }
}
