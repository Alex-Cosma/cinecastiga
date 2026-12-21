import { WITH_OTHERS } from "./consortium";
import { FLAG_META, flagRecordLabel } from "./flags";
import type { ColumnDef, FilterValue, TableColumns } from "./table-filters/types";

/*
 * The filterable columns of the entity page's records table (owner decision of 4 November 2026: a funnel per column,
 * the old bar above the table gone). Shared by the page, the table and the API; the SQL lives in entity-tx.ts.
 *
 * The record's type is an options column whose values are the table's channels: direct acquisitions and contracts.
 * What no total counts is not a type of this table (owner, 21 December 2026): it is listed under it, in „În afara
 * totalurilor”, with its reason (lib/entity-outside-columns.ts).
 * The signals column offers what the Semnale column shows: the signals marked on direct acquisitions, a single bidder
 * on a contract, and no signal at all.
 */

export const TX_TYPES = { directe: "achiziții directe", contracte: "contracte" } as const;
export type TxType = keyof typeof TX_TYPES;

/** A contract with one reported offer; and a row with no lead in its Semnale column. */
export const SINGLE_BIDDER = "un_ofertant";
export const NO_SIGNAL = "fara";

/**
 * „Pachet fără detalii” (owner, 3 December 2026): a filter without a funnel of its own. The line under the entity's
 * top opens the table with it, and the band above the table shows it with its ✕. A description, not a signal.
 */
export const PACKAGE = "da";
export const NO_PACKAGE = "nu";

/**
 * How a firm won a record (owner, 15 December 2026), a filter of a firm's table only: `?castigatori=singura|altii`.
 *   singura  alone: a direct acquisition, or a contract with one winner
 *   altii    a contract with several winners
 * The two are the firm's ledger rows „Singură” and „Cu alți câștigători”, which open the table on them. It has no
 * funnel of its own: its choices are a second group in the type's (WINNERS_HOST). An institution's row is the whole
 * contract with every winner, so its table has no such filter.
 */
export const WON_ALONE = "singura";
export const WON_WITH_OTHERS = "altii";
export const WINNERS = "castigatori";
/** The column whose funnel also offers the WINNERS choices. */
export const WINNERS_HOST = "tip";

/** A signal the table can filter rows by: one marked on direct acquisitions, not a yearly or entity-wide pattern. */
export const rowFlag = (code: string): boolean => FLAG_META[code]?.subject === "da" || code === "da_split";

const SIGNAL_LABELS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.keys(FLAG_META).filter(rowFlag).map((code) => [code, flagRecordLabel(code)])),
  [SINGLE_BIDDER]: "1 ofertă",
  [NO_SIGNAL]: "fără semnal",
};

/** One of the Semnale column's codes, exactly (UX audit bug, 16 November 2026: „?sem=xyz” became a filter „xyz”). */
const SIGNAL_CODE = new RegExp(`^(${Object.keys(SIGNAL_LABELS).join("|")})$`);

const LEGACY_CHANNEL: Readonly<Record<string, TxType>> = { directe: "directe", contracte: "contracte" };

/**
 * The table's type filter from the addresses before 4 November 2026 (?canal=directe|contracte). „?excluse=1” and
 * „?tip=excluse” showed the direct acquisitions outside the total, which now have their own list under the table: the
 * parameter is dropped and the table opens unfiltered.
 */
function legacyType(get: (key: string) => string | null): FilterValue | null {
  const channel = LEGACY_CHANNEL[get("canal") ?? ""];
  return channel ? { kind: "options", values: [channel] } : null;
}

function columns(isAuth: boolean): TableColumns {
  const partner: ColumnDef = isAuth
    ? { key: "partener", kind: "pick", label: "Furnizor", chip: "furnizor", param: "furnizor", valuePattern: /^\d{1,16}$/ }
    : { key: "partener", kind: "pick", label: "Autoritate", chip: "autoritate", param: "autoritate", valuePattern: /^\d{1,16}$/ };
  return [
    { key: "data", kind: "dates", label: "Data", chip: "", param: "an" },
    { key: "tip", kind: "options", label: "Tip", chip: "", param: "tip", valuePattern: /^(directe|contracte)$/, labels: TX_TYPES,
      legacy: { params: ["canal", "excluse"], read: legacyType } },
    // A firm's table only: an institution's row is the contract with all its winners.
    ...(isAuth ? [] : [{ key: WINNERS, kind: "options" as const, label: "Câștigate", chip: "câștigate", param: "castigatori",
      valuePattern: /^(singura|altii)$/, labels: { [WON_ALONE]: "singură", [WON_WITH_OTHERS]: WITH_OTHERS } }]),
    partner,
    { key: "cpv", kind: "pick", label: "Obiect (CPV)", chip: "CPV", param: "cpv", valuePattern: /^\d{8}-\d$/ },
    { key: "valoare", kind: "range", label: "Valoare", chip: "valoare", param: "valoare", unit: "lei" },
    // Only the column's own codes: an unknown one in the address is left out, never a filter that empties the table.
    { key: "semnale", kind: "options", label: "Semnale", chip: "", param: "sem", valuePattern: SIGNAL_CODE, labels: SIGNAL_LABELS },
    { key: "pachet", kind: "options", label: "Pachet", chip: "", param: "pachet", valuePattern: /^(da|nu)$/,
      labels: { [PACKAGE]: "pachete fără detalii", [NO_PACKAGE]: "fără pachete" } },
  ];
}

const AUTHORITY_COLUMNS = columns(true);
const SUPPLIER_COLUMNS = columns(false);

/** The columns of an institution's table (partners are its suppliers) or of a firm's (partners are institutions). */
export const txColumns = (isAuth: boolean): TableColumns => (isAuth ? AUTHORITY_COLUMNS : SUPPLIER_COLUMNS);
