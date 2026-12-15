"use client";
import { countWords } from "@/lib/ask/answer-text";
import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import Term from "@/components/Term";
import type { PatternRow, RxData } from "@/lib/radiografie";
import { lotColumns, fold, rxDate, yearRange } from "@/lib/radiografie-view";
import { shortName } from "@/lib/radiografie-fmt";
import { formatRon } from "@/lib/format";
import { atBasePrices } from "@/lib/price-index";
import { StillSum } from "@/components/still/Still";
import RadiografieSources, { LotSources } from "./RadiografieSources";
import EntityName from "../../../../components/EntityName";
import RevealNames from "../../../../components/RevealNames";
import Pager from "../Pager";
/** A winner or a pattern's members, each name a link to the firm's page (owner, 2 November 2026). */
const Members = ({ ids, names, short = true }: { ids: readonly string[]; names: readonly string[]; short?: boolean }) =>
    <>{names.map((n, i) => <Fragment key={ids[i] ?? i}>{i > 0 && " + "}<EntityName id={ids[i]} role="supplier">{short ? shortName(n) : n}</EntityName></Fragment>)}</>;
const KIND: Record<PatternRow["kind"], string> = { rotatie: "Câștigători care reapar împreună", impartire: "Loturi câștigate repetat de aceleași firme", maturare: "Același câștigător în toate loturile", consortiu: "Aceleași firme câștigă împreună, repetat" };
export default function LotMatrix({ families, patterns, familiesWithLots, familiesTotal, authorityId }: {
    families: RxData["families"];
    patterns: PatternRow[];
    familiesWithLots: number;
    familiesTotal: number;
    authorityId: string;
}) {
    const options = Object.keys(families).sort((a, b) => families[b]!.rows.length - families[a]!.rows.length), [family, setFamily] = useState(options[0] ?? ""), [query, setQuery] = useState(""), [from, setFrom] = useState(""), [to, setTo] = useState(""), [page, setPage] = useState(0), [selection, setSelection] = useState<{
        notice: string;
        winner: string;
    } | null>(null), [sources, setSources] = useState(false), [pattern, setPattern] = useState<PatternRow | null>(null), [patternPage, setPatternPage] = useState(0);
    // Charts in motion (owner, 6 November 2026): a table heatmap gets no motion per cell (an order would read as a
    // ranking); another CPV domain or other years crossfade the body (`cm-in`, --fast). The first drawing is still.
    const [refilled, setRefilled] = useState(false);
    const rows = families[family]?.rows ?? [], years = [...new Set(rows.map(r => r.d.slice(0, 4)).filter(y => /^\d{4}$/.test(y)))].sort();
    const all = useMemo(() => lotColumns(rows, from ? Number(from) : undefined, to ? Number(to) : undefined), [rows, from, to]);
    const currentPage = Math.min(page, Math.max(0, Math.ceil(all.length / 8) - 1)), columns = all.slice(currentPage * 8, currentPage * 8 + 8), winners = [...new Map(columns.flatMap(c => [...c.cells.entries()])).values()];
    const column = columns.find(c => c.notice === selection?.notice && c.cells.has(selection.winner)) ?? columns[0], cell = (column && selection ? column.cells.get(selection.winner) : undefined) ?? column?.cells.values().next().value;
    const pats = patterns.filter(p => p.cpvClass === family), patPage = Math.min(patternPage, Math.max(0, Math.ceil(pats.length / 5) - 1));
    function reset() { setPage(0); setSelection(null); }
    if (!options.length)
        return <div className="rv-empty"><h2>Niciun tipar repetat de loturi în datele disponibile</h2><p>{countWords(familiesWithLots, "clasă", "clase")} cu proceduri de cel puțin trei contracte, din {countWords(familiesTotal, "clasă", "clase")} CPV.</p></div>;
    return <><div className="rv-toolbar"><label>Domeniul CPV<input aria-label="Caută un domeniu CPV" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Caută un domeniu…"/><select aria-label="Domeniul CPV" value={family} onChange={e => { setFamily(e.target.value); setFrom(""); setTo(""); setQuery(""); setPatternPage(0); setRefilled(true); reset(); }}>{options.filter(k => k === family || fold(`${k} ${families[k]!.name}`).includes(fold(query))).map(k => <option key={k} value={k}>{families[k]!.name} · {k}</option>)}</select>{query && !options.some(k => fold(`${k} ${families[k]!.name}`).includes(fold(query))) && <small>Niciun domeniu găsit. Se păstrează selecția actuală.</small>}</label><div className="rv-period"><label>Din anul<select aria-label="Din anul" value={from} onChange={e => { setFrom(e.target.value); setRefilled(true); reset(); }}><option value="">Toți anii</option>{years.map(y => <option key={y}>{y}</option>)}</select></label><label>Până în anul<select aria-label="Până în anul" value={to} onChange={e => { setTo(e.target.value); setRefilled(true); reset(); }}><option value="">Toți anii</option>{years.map(y => <option key={y}>{y}</option>)}</select></label></div></div>
 <section className="rv-workspace"><div className="rv-workspace-heading rv-tip"><h2>Cine câștigă loturile? <Term tip title="Matricea loturilor" text={`Fiecare contract distinct dintr-un anunț este un lot; fracția arată contractele câștigate din total, iar verde închis înseamnă toate. Culoarea nu arată numărul ofertelor, iar firmele care câștigă împreună un contract apar ca un singur câștigător. Lista are doar ${options.length === 1 ? "clasa CPV" : `cele ${countWords(options.length, "clasă", "clase")} CPV`} cu tipare repetate, din ${countWords(familiesWithLots, "clasă", "clase")} cu loturi.`} /></h2><p>{countWords(all.length, "procedură", "proceduri")} cu ≥3 contracte</p></div>
 {all.length === 0 ? <div className="rv-empty"><p>{from && to && Number(from) > Number(to) ? "Anul de început trebuie să fie anterior sau egal cu anul de sfârșit." : "Nicio procedură în intervalul ales."}</p><button onClick={() => { setFrom(""); setTo(""); setRefilled(true); reset(); }}>Vezi toți anii</button></div> : <><div className="rv-matrix-wrap"><div className="rv-matrix-scroll" role="region" tabIndex={0} aria-label="Matricea loturilor, derulare orizontală"><table className="rv-matrix"><thead><tr><th scope="col">Câștigător</th>{columns.map(c => <th scope="col" key={c.notice}>{rxDate(c.date)}<small>{c.notice}</small><small>{countWords(c.contracts.length, "contract", "contracte")}</small></th>)}</tr></thead><tbody key={`${family}|${from}|${to}`} className={refilled ? "cm-in" : undefined}>{winners.map(w => <tr key={w.key}><th scope="row"><Members ids={w.ids} names={w.names}/>{w.ids.length > 1 && <small>împreună</small>}</th>{columns.map(c => { const found = c.cells.get(w.key); return <td key={c.notice}>{found ? <button className={found.contracts.length === c.contracts.length ? "all" : ""} aria-pressed={column?.notice === c.notice && cell?.key === w.key} aria-label={`${w.names.join(" + ")} · ${c.notice} · ${found.contracts.length} din ${countWords(c.contracts.length, "contract", "contracte")}`} onClick={() => setSelection({ notice: c.notice, winner: w.key })}>{found.contracts.length}/{c.contracts.length}</button> : <span aria-label="Niciun contract">—</span>}</td>; })}</tr>)}</tbody></table></div>
 {/* On a phone the page never scrolls sideways (owner, 20 November 2026): the same page of procedures as a list per
     supplier, each with its lots under it; the matrix above is for wider screens (radiografie.css). */}
 <ul key={`${family}|${from}|${to}`} className={`rv-lotlist${refilled ? " cm-in" : ""}`} aria-label="Loturile pe furnizor">{winners.map(w => <li key={w.key}><p className="rv-lotlist-name"><Members ids={w.ids} names={w.names}/>{w.ids.length > 1 && <small>împreună</small>}</p><ul>{columns.flatMap(c => { const found = c.cells.get(w.key); return found ? [<li key={c.notice}><span><span className="rv-lotlist-date">{rxDate(c.date)}</span> · {c.notice}<small>{countWords(c.contracts.length, "contract", "contracte")}</small></span><button className={found.contracts.length === c.contracts.length ? "all" : ""} aria-pressed={column?.notice === c.notice && cell?.key === w.key} aria-label={`${w.names.join(" + ")} · ${c.notice} · ${found.contracts.length} din ${countWords(c.contracts.length, "contract", "contracte")}`} onClick={() => setSelection({ notice: c.notice, winner: w.key })}>{found.contracts.length}/{c.contracts.length}</button></li>] : []; })}</ul></li>)}</ul>
 <Pager page={currentPage + 1} pages={Math.ceil(all.length / 8)} onPage={(n) => { setPage(n - 1); setSelection(null); }} label="Paginarea procedurilor" /></div>
 {cell && column && <div className="rv-matrix-selection" aria-live="polite"><div><h3><Members ids={cell.ids} names={cell.names}/></h3><p>{column.notice} · {cell.contracts.length} din {column.contracts.length} contracte · {cell.contracts.length > 1
   // Several contracts are a sum, which follows the inflation adjustment (lib/sum-mode.ts), each by its own year.
   ? <StillSum nominal={formatRon(cell.contracts.reduce((a, r) => a + r.vFull, 0))} real={formatRon(cell.contracts.reduce((a, r) => a + atBasePrices(r.vFull, r.d), 0))} />
   : formatRon(cell.contracts.reduce((a, r) => a + r.vFull, 0))}</p><p className="rv-small">Oferte cunoscute: {cell.contracts.filter(r => r.tr != null).length} din {cell.contracts.length}</p></div><button className="rv-primary" onClick={() => setSources(true)}>Verifică aceste contracte</button></div>}</>}
 </section>
 <details className="rv-details rv-patterns"><summary>Tipare repetate în acest domeniu · {pats.length}</summary><p>Tiparele privesc întregul istoric disponibil, independent de intervalul matricei. Repetarea nu dovedește o înțelegere; firmele care câștigă împreună un contract sunt un câștigător distinct de fiecare dintre ele.</p>{pats.slice(patPage * 5, patPage * 5 + 5).map(p => <article key={p.id}><h3>{KIND[p.kind]}</h3><p><Members ids={p.memberIds} names={p.memberNames} short={false}/></p><p>{countWords(p.reps, "repetare", "repetări")} · {yearRange(p.y0, p.y1)} · {formatRon(p.value)} · {p.known ? `${countWords(p.single, "lot", "loturi")} cu o singură ofertă din ${p.known} cunoscute` : "Numărul ofertelor este necunoscut"}</p>{p.sharedAdmin && <p>Administrator comun în datele ONRC: <RevealNames what="administrator" src={`/api/semnale/reprezentanti?autoritate=${authorityId}&tipar=${p.id}`} />. Necesită verificare în documentele actuale.</p>}<button onClick={() => setPattern(p)}>Verifică sursele tiparului</button>{p.elsewhere.length > 0 && <details><summary>Același grup la {p.elsewhere.length === 1 ? "încă o autoritate" : `alte ${countWords(p.elsewhere.length, "autoritate", "autorități")}`}</summary><ul>{p.elsewhere.map(a => <li key={a.authorityId}><Link prefetch={false} href={`/entitati/${a.authorityId}`}>{a.authorityName}</Link> · {countWords(a.n, "procedură", "proceduri")} · {formatRon(a.value)} · {yearRange(a.y0, a.y1)}</li>)}</ul></details>}</article>)}{pats.length > 5 && <Pager page={patPage + 1} pages={Math.ceil(pats.length / 5)} onPage={(n) => setPatternPage(n - 1)} label="Paginarea tiparelor" />}</details>
 {sources && cell && <LotSources rows={cell.contracts} onClose={() => setSources(false)}/>}{pattern && <RadiografieSources authorityId={authorityId} pattern={pattern} onClose={() => setPattern(null)}/>}</>;
}
