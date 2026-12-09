import { FLAGS_METHODOLOGY_VERSION } from "@seap/db";
import { SITE_ORIGIN } from "../site";
import type { ApiEndpointHandler } from "./http";
import { LOCALITIES, institutionsPage, type InstitutionSnapshot } from "./institutions";
import { ApiError, choiceParam, countiesParam, cuiValue, cursorParam, limitParam, listParam, onlyParams, sirutaParam } from "./params";
import { API_SIGNAL_CODES, SIGNAL_TYPES } from "./signal-types";
import type { ApiSignal, SignalFilter } from "./signals";

/*
 * The six endpoints of version 1, as plans: what the address asks for (checked at once, so a wrong parameter is told
 * before anything is read) and how the answer is made. Where the data comes from is given from outside, so the
 * endpoints are tested without a database.
 */

export interface EndpointSources {
  /** Every institution, for a data version. */
  institutions: (version: string) => Promise<InstitutionSnapshot>;
  signals: (filter: SignalFilter, snapshot: InstitutionSnapshot) => Promise<{ data: ApiSignal[]; next_cursor: string | null }>;
}

const DOCS = `${SITE_ORIGIN}/api`;

export function endpoints(sources: EndpointSources): Record<"status" | "localities" | "institutions" | "institution" | "signals" | "signalTypes", ApiEndpointHandler> {
  return {
    /** The data's version (in every answer's envelope) and the caller's own limits. Never kept: it is about the caller. */
    status: ({ url, caller, limit }) => {
      onlyParams(url.searchParams, []);
      return { cacheKey: null, produce: async () => ({
        methodology_version: FLAGS_METHODOLOGY_VERSION, documentation: DOCS,
        key: { name: caller.name, prefix: caller.prefix, per_minute: caller.perMinute, per_day: caller.perDay,
          used_today: caller.perDay - limit.dayLeft, expires_at: caller.expiresAt },
      }) };
    },

    localities: ({ url }) => {
      onlyParams(url.searchParams, ["county"]);
      const counties = countiesParam(url.searchParams);
      return { cacheKey: `county=${counties.join(",")}`, produce: async () => {
        const wanted = new Set(counties), data = counties.length ? LOCALITIES.filter((l) => wanted.has(l.county)) : LOCALITIES;
        return { total: data.length, data };
      } };
    },

    institutions: ({ url, version }) => {
      const p = url.searchParams;
      onlyParams(p, ["county", "locality", "limit", "cursor"]);
      const filter = { counties: countiesParam(p), locality: sirutaParam(p), limit: limitParam(p), cursor: cursorParam(p) };
      return { cacheKey: `county=${filter.counties.join(",")}&locality=${filter.locality ?? ""}&limit=${filter.limit}&cursor=${filter.cursor ?? ""}`,
        produce: async () => institutionsPage(await sources.institutions(version.version), filter) };
    },

    institution: ({ url, version }, params) => {
      onlyParams(url.searchParams, []);
      const cui = cuiValue(params.cui ?? "");
      return { cacheKey: `cui=${cui}`, produce: async () => {
        const found = (await sources.institutions(version.version)).byCui.get(cui);
        if (!found) throw new ApiError(404, "not_found", `Nicio instituție cu CUI ${cui} nu are achiziții în date.`);
        return { data: found };
      } };
    },

    signals: ({ url, version }) => {
      const p = url.searchParams;
      onlyParams(p, ["county", "locality", "institution", "type", "subject", "limit", "cursor"]);
      const counties = countiesParam(p), locality = sirutaParam(p), limit = limitParam(p), cursor = cursorParam(p);
      const subject = choiceParam(p, "subject", ["institution", "firm"] as const);
      const types = listParam(p, "type").sort();
      for (const type of types) if (!API_SIGNAL_CODES.has(type)) throw new ApiError(400, "bad_request", `Tip de semnal necunoscut: „${type.slice(0, 40)}”. Tipurile sunt la /signal-types.`);
      const institution = p.get("institution") ? cuiValue(p.get("institution")!, "institution") : null;
      if (institution !== null && locality !== null) throw new ApiError(400, "bad_request", "Alege „institution” sau „locality”, nu amândouă.");
      return { cacheKey: `county=${counties.join(",")}&locality=${locality ?? ""}&institution=${institution ?? ""}&type=${types.join(",")}&subject=${subject ?? ""}&limit=${limit}&cursor=${cursor ?? ""}`,
        produce: async () => {
          const snapshot = await sources.institutions(version.version);
          let institutionIds: string[] | null = null;
          if (institution !== null) {
            const found = snapshot.byCui.get(institution);
            if (!found) throw new ApiError(404, "not_found", `Nicio instituție cu CUI ${institution} nu are achiziții în date.`);
            institutionIds = [found.id];
          } else if (locality !== null) institutionIds = snapshot.list.filter((i) => i.locality?.siruta === locality).map((i) => i.id);
          // A locality no institution is placed in has no signals: nothing to read.
          if (institutionIds !== null && !institutionIds.length) return { data: [], next_cursor: null };
          return sources.signals({ counties, institutionIds, types, subject, cursor, limit }, snapshot);
        } };
    },

    signalTypes: ({ url }) => {
      onlyParams(url.searchParams, []);
      return { cacheKey: "", produce: async () => ({ methodology_version: FLAGS_METHODOLOGY_VERSION, methodology: `${SITE_ORIGIN}/metodologie`, data: SIGNAL_TYPES }) };
    },
  };
}
