"use client";

import { useId, useRef, useState } from "react";
import { DEFAULT_ROWS, DEFAULT_SECTIONS, EXPORT_FIRST_YEAR, EXPORT_ROWS, EXPORT_ROWS_CAP, exportHref, periodLabel, type ExportOrder, type ExportRows, type ExportSection } from "@/lib/export/options";
import "./export.css";

/**
 * „Exportă” on an institution's or a firm's page (owner, 6 December 2026): the page as a PDF with the site's name on
 * every page, for whoever wants to send or post it. The window chooses what the document holds, the period, how many
 * rows and their order; one press above the choices is the case that started it, the partners' ranking over all years.
 * The document is a link to /api/entity-export, so the browser downloads it itself and the choice can be kept as an
 * address. Persons are never in it; signals are a box to tick, never ticked for the reader (owner).
 */

// A firm's institutions are ranked by what the firm won there, alone or with other winners: no part of a total.
const SECTIONS: { key: ExportSection; label: (isAuth: boolean) => string; note: string; firmNote?: string }[] = [
  { key: "rezumat", label: () => "Rezumat cu grafice", note: "cifrele perioadei, anii, primii 10 parteneri" },
  { key: "parteneri", label: (isAuth) => isAuth ? "Furnizorii, după valoare" : "Autoritățile, după valoare", note: "clasamentul, cu valoarea și partea din total", firmNote: "clasamentul, cu valoarea" },
  { key: "inregistrari", label: () => "Înregistrările", note: "achizițiile directe și contractele, una câte una" },
  { key: "afara", label: () => "În afara totalurilor", note: "acorduri-cadru și publicații cu tipul contrazis" },
  { key: "semnale", label: () => "Semnalele", note: "piste de verificat, nu dovezi" },
];

export default function ExportButton({ entityId, role, isAuth, years }: {
  entityId: string;
  role: "furnizor" | "autoritate";
  isAuth: boolean;
  /** The first and the last year with records, for the period's lists. */
  years: { from: number; to: number } | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const [sections, setSections] = useState<ExportSection[]>([...DEFAULT_SECTIONS]);
  const [rows, setRows] = useState<ExportRows>(DEFAULT_ROWS);
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [order, setOrder] = useState<ExportOrder>("valoare");
  const first = Math.max(EXPORT_FIRST_YEAR, years?.from ?? EXPORT_FIRST_YEAR), last = years?.to ?? new Date().getFullYear();
  const list = Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => last - i);
  const close = () => dialog.current?.close();
  const toggle = (key: ExportSection) => setSections((now) => now.includes(key) ? now.filter((s) => s !== key) : [...now, key]);
  const href = exportHref(entityId, role, { sections, rows, from, to, order });
  const ranking = exportHref(entityId, role, { sections: ["parteneri"], rows: "toate", from: null, to: null, order: "valoare" });
  const partners = isAuth ? "furnizorilor" : "autorităților";

  return (
    <>
      <button type="button" className="clipbtn-t export-open" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <svg className="clipbtn-ico" viewBox="0 0 20 20" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 14.5V16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-1.5" />
        </svg>
        Exportă
      </button>
      <dialog ref={dialog} className="export-dialog" aria-labelledby={headingId} onClick={(event) => {
        // A press on the backdrop closes it; one inside the window does not.
        if (event.target !== event.currentTarget) return;
        const r = event.currentTarget.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close();
      }}>
        <div className="export-body">
          <div className="export-head">
            <h2 id={headingId}>Exportă în PDF</h2>
            <button type="button" className="export-x" onClick={close} aria-label="Închide">×</button>
          </div>
          <a className="export-quick" href={ranking} download onClick={close}>
            <strong>Clasamentul {partners}, toți anii</strong>
            <span>toți, de la cea mai mare valoare (cel mult {new Intl.NumberFormat("ro-RO").format(EXPORT_ROWS_CAP)})</span>
          </a>
          <p className="export-or">sau alege ce conține documentul</p>

          <fieldset>
            <legend>Ce conține</legend>
            {SECTIONS.map((s) => (
              <label key={s.key} className="export-check">
                <input type="checkbox" checked={sections.includes(s.key)} onChange={() => toggle(s.key)} />
                <span><b>{s.label(isAuth)}</b><small>{isAuth ? s.note : s.firmNote ?? s.note}</small></span>
              </label>
            ))}
          </fieldset>

          {/* The period on a row of its own, its two lists each half of it, so their words are never cut; then the
              rows and the order side by side. Every control is 40px tall and starts on the window's left edge or on
              the middle (owner, 6 December 2026: everything in this window lines up). */}
          <fieldset>
            <legend>Perioada</legend>
            <div className="export-period">
              <select aria-label="Din ce an" value={from ?? ""} onChange={(e) => setFrom(e.target.value ? Number(e.target.value) : null)}>
                <option value="">din primul an</option>
                {list.map((y) => <option key={y} value={y}>din {y}</option>)}
              </select>
              <select aria-label="Până în ce an" value={to ?? ""} onChange={(e) => setTo(e.target.value ? Number(e.target.value) : null)}>
                <option value="">până în ultimul an</option>
                {list.map((y) => <option key={y} value={y}>până în {y}</option>)}
              </select>
            </div>
          </fieldset>

          <div className="export-row">
            <fieldset>
              <legend>Rânduri în fiecare listă</legend>
              <div className="export-seg" role="radiogroup" aria-label="Câte rânduri în fiecare listă">
                {EXPORT_ROWS.map((n) => (
                  <label key={n}><input type="radio" name={`${headingId}-rows`} checked={rows === n} onChange={() => setRows(n)} /><span>{n === "toate" ? "toate" : n}</span></label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Ordinea înregistrărilor</legend>
              <div className="export-seg" role="radiogroup" aria-label="Ordinea înregistrărilor">
                <label><input type="radio" name={`${headingId}-order`} checked={order === "valoare"} onChange={() => setOrder("valoare")} /><span>după valoare</span></label>
                <label><input type="radio" name={`${headingId}-order`} checked={order === "data"} onChange={() => setOrder("data")} /><span>cele mai noi</span></label>
              </div>
            </fieldset>
          </div>

          <p className="export-say" role="status">
            {sections.length === 0 ? "Alege cel puțin o parte a documentului." : `PDF pentru ${periodLabel(from !== null && to !== null && from > to ? to : from, from !== null && to !== null && from > to ? from : to)}, cu numele site-ului și data pe fiecare pagină. Sumele sunt valori contractate, nu plăți.`}
          </p>
          <div className="export-actions">
            <button type="button" onClick={close}>Renunță</button>
            {sections.length === 0
              ? <span className="export-go" aria-disabled="true">Descarcă PDF</span>
              : <a className="export-go" href={href} download onClick={close}>Descarcă PDF</a>}
          </div>
        </div>
      </dialog>
    </>
  );
}
