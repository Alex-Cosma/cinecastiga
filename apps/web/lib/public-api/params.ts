import { countyKnown } from "../counties";
import { API_PAGE_DEFAULT, API_PAGE_MAX } from "./shared";

/** A request the caller must change (400) or an address that names nothing (404). The message is shown to the caller. */
export class ApiError extends Error {
  constructor(public status: 400 | 404, public code: "bad_request" | "not_found", message: string) { super(message); }
}
const bad = (message: string) => new ApiError(400, "bad_request", message);

/** A parameter's values: repeated (`?county=Dolj&county=Gorj`) or separated by commas (`?county=Dolj,Gorj`). */
export function listParam(params: URLSearchParams, name: string): string[] {
  return [...new Set(params.getAll(name).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean))];
}

/** Only the parameters an endpoint knows: a misspelt one is an error, not a filter silently ignored. */
export function onlyParams(params: URLSearchParams, known: readonly string[]): void {
  for (const name of params.keys()) if (!known.includes(name)) throw bad(`Parametru necunoscut: „${name}”. Parametrii acceptați: ${known.join(", ") || "niciunul"}.`);
}

/** Counties, with or without diacritics, as the site names them („Valcea” → „Vâlcea”). At most all 42. */
export function countiesParam(params: URLSearchParams, name = "county"): string[] {
  return listParam(params, name).map((raw) => {
    const county = countyKnown(raw);
    if (!county) throw bad(`Județ necunoscut: „${raw.slice(0, 40)}”. Scrie numele județului, cu sau fără diacritice, de pildă „Dolj” sau „Valcea”.`);
    return county;
  }).sort((a, b) => a.localeCompare(b, "ro"));
}

/** A locality's SIRUTA code. */
export function sirutaParam(params: URLSearchParams, name = "locality"): number | null {
  const raw = params.get(name);
  if (raw === null || raw === "") return null;
  if (params.getAll(name).length > 1 || !/^[1-9]\d{2,5}$/.test(raw)) throw bad(`„${name}” e codul SIRUTA al unei localități (un număr), de pildă 69900. Codurile sunt la /localities.`);
  return Number(raw);
}

/** A CUI: digits only, an optional „RO” in front. */
export function cuiValue(raw: string, name = "cui"): string {
  const m = /^(?:RO)?\s*(\d{2,10})$/i.exec(raw.trim());
  if (!m) throw bad(`„${name}” e un CUI: doar cifre, de pildă 4305857.`);
  return String(Number(m[1]));
}

export function limitParam(params: URLSearchParams): number {
  const raw = params.get("limit");
  if (raw === null || raw === "") return API_PAGE_DEFAULT;
  if (!/^[1-9]\d{0,3}$/.test(raw) || Number(raw) > API_PAGE_MAX) throw bad(`„limit” e un număr între 1 și ${API_PAGE_MAX}.`);
  return Number(raw);
}

/** The value of `next_cursor` from the page before: where this page starts. Callers treat it as opaque. */
export function cursorParam(params: URLSearchParams): string | null {
  const raw = params.get("cursor");
  if (raw === null || raw === "") return null;
  if (!/^[1-9]\d{0,17}$/.test(raw)) throw bad("„cursor” e valoarea „next_cursor” din pagina dinainte, neschimbată.");
  return raw;
}

/** One of a fixed set of words. */
export function choiceParam<T extends string>(params: URLSearchParams, name: string, choices: readonly T[]): T | null {
  const raw = params.get(name);
  if (raw === null || raw === "") return null;
  if (!choices.includes(raw as T)) throw bad(`„${name}” e una dintre: ${choices.join(", ")}.`);
  return raw as T;
}
