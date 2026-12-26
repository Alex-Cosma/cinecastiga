'use client';
import {useCallback, useEffect, useMemo, useState} from 'react';
import type {DaValueReviewList, ReviewedAcquisition, ValueVerdict} from '@/lib/da-value-admin';
import {DA_VALUE_REASONS, DA_VALUE_REASON_LABEL, type DaValueReason} from '@/lib/da-value-words';
import {VALUES_WAITING_EVENT} from '../model';

const PAGE = 20, NOTE_MAX = 300;
const FAILED = 'Lista achizițiilor nu poate fi citită acum.', UNSAVED = 'Decizia nu a fost salvată. Reîncearcă.';
const lei = (value: string | null) => {
  const v = Number(value);
  return v >= 1e9 ? `${(v / 1e9).toLocaleString('ro-RO', {maximumFractionDigits: 2})} mld. lei`
    : v >= 1e6 ? `${(v / 1e6).toLocaleString('ro-RO', {maximumFractionDigits: 1})} mil. lei`
      : `${Math.round(v).toLocaleString('ro-RO')} lei`;
};
const day = (s: string | null) => (s ? s.split('-').reverse().join('.') : 'fără dată');
/** „de 1.250 de ori mai mică”: how the comparison's figure stands to the acquisition's value. */
const times = (value: string, other: string | null) => {
  const ratio = Number(value) / Number(other);
  if (!Number.isFinite(ratio) || ratio <= 0) return '';
  if (ratio < 1.5) return ratio < 0.67 ? 'mai mare decât achiziția' : 'apropiată de achiziție';
  const n = ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10;
  return `de ${n.toLocaleString('ro-RO')}${n >= 20 ? ' de' : ''} ori mai puțin`;
};
type Show = 'waiting' | 'exclude' | 'keep' | 'all';
interface Draft {id: string; reason: DaValueReason; note: string; evidenceId: string; sourceUrl: string}

/** What the last run found about one acquisition, the strongest evidence first. */
function Evidence({r}: {r: ReviewedAcquisition}) {
  if (!r.reviewed) return <p className="value-quiet">Dovezile apar la următoarea procesare.</p>;
  const lines: React.ReactNode[] = [];
  if (r.correction) lines.push(<><strong>Corecție a instituției:</strong> <a href={`/achizitii/${r.correction.id}`} target="_blank" rel="noopener noreferrer">{r.correction.title || `anunțul ${r.correction.id}`}</a></>);
  if (r.twin) lines.push(<><strong>Aceeași pereche, de {r.twin.factor.toLocaleString('ro-RO')} ori mai puțin:</strong> <a href={`/achizitii/${r.twin.id}`} target="_blank" rel="noopener noreferrer">{lei(r.twin.valueRon)}</a></>);
  if (r.contract) lines.push(<><strong>Aceeași valoare ca un contract din procedură, la {r.contract.days === 1 ? 'o zi' : `${r.contract.days.toLocaleString('ro-RO')}${r.contract.days >= 20 ? ' de' : ''} zile`}:</strong> <a href={`/contracte/${r.contract.id}`} target="_blank" rel="noopener noreferrer">{r.contract.title || `contractul ${r.contract.id}`}</a></>);
  if (r.pairMax) lines.push(<>Perechea: {r.pairN === 1 ? 'o altă achiziție, ' : r.pairN > 1 ? `${r.pairN.toLocaleString('ro-RO')} alte achiziții, ` : ''}cel mult {lei(r.pairMax)} <span className="value-quiet">({times(r.valueRon, r.pairMax)})</span></>);
  else lines.push(<span className="value-quiet">Perechea nu are alte înregistrări.</span>);
  if (r.authorityBestYear) lines.push(<>Cel mai bun an al instituției: {lei(r.authorityBestYear)} <span className="value-quiet">({times(r.valueRon, r.authorityBestYear)})</span></>);
  if (r.supplierBestTurnover) lines.push(<>Cifra de afaceri maximă a firmei: {lei(r.supplierBestTurnover)} <span className="value-quiet">({times(r.valueRon, r.supplierBestTurnover)})</span></>);
  else lines.push(<span className="value-quiet">Firma nu are bilanț la MF.</span>);
  if (r.estimate && Number(r.estimate) > 0) lines.push(<>Estimarea instituției: {lei(r.estimate)} <span className="value-quiet">({times(r.valueRon, r.estimate)})</span></>);
  return <ul className="value-evidence">{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>;
}

/**
 * Valori (owner, 21 December 2026; migration 0132). A direct acquisition counts in the totals whatever its size; here
 * an administrator takes one out, with the kind of evidence and a written reason, or records that it stays. A row
 * shows what the last run found about the value and, where there is one, a proposal waiting for the decision. A
 * decision takes effect at the next processing run: until then the row says so.
 */
export default function ValueReview() {
  const [data, setData] = useState<DaValueReviewList | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [show, setShow] = useState<Show>('waiting'), [page, setPage] = useState(1), [draft, setDraft] = useState<Draft | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/da-values', {cache: 'no-store'}), result = await response.json();
      if (!response.ok) throw new Error(result.error || FAILED);
      setData(result); setError('');
      window.dispatchEvent(new CustomEvent(VALUES_WAITING_EVENT, {detail: Number(result.waiting ?? 0)}));
    } catch (e) { setError(e instanceof Error && e.message ? e.message : FAILED); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const response = await fetch('/api/admin/da-values', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || UNSAVED);
      setDraft(null); setConfirmAll(false); await load();
    } catch (e) { setError(e instanceof Error && e.message ? e.message : UNSAVED); }
    finally { setBusy(false); }
  };
  const rows = useMemo(() => (data?.rows ?? []).filter((r) => show === 'all' || (show === 'waiting' ? r.decision === null : r.decision === show)), [data, show]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE)), current = Math.min(page, pages);
  const shown = rows.slice((current - 1) * PAGE, current * PAGE);
  const proposed = shown.filter((r) => r.decision === null && r.proposal !== null);
  const pick = (next: Show) => { setShow(next); setPage(1); setDraft(null); setConfirmAll(false); };
  const edit = (r: ReviewedAcquisition) => setDraft({
    id: r.id, reason: r.reason ?? (r.correction ? 'corrected' : r.twin ? 'republished' : r.contract ? 'contract_repeat' : 'aberrant'), note: r.note,
    evidenceId: r.evidenceId ?? r.correction?.id ?? r.twin?.id ?? '', sourceUrl: r.sourceUrl ?? '',
  });
  const state = (r: ReviewedAcquisition) => r.decision === 'exclude' ? `Scoasă din totaluri${r.decidedBy ? ` de ${r.decidedBy}` : ''}`
    : r.decision === 'keep' ? `Rămâne în totaluri${r.decidedBy ? `, văzută de ${r.decidedBy}` : ''}` : 'De decis';
  const tabs: [Show, string, number][] = [['waiting', 'De decis', data?.waiting ?? 0], ['exclude', 'Scoase', data?.excluded ?? 0], ['keep', 'Rămân', data?.kept ?? 0], ['all', 'Toate', data?.rows.length ?? 0]];
  return <section className="people-section value-review" aria-labelledby="valori-lista">
    <div className="people-heading">
      <h2 id="valori-lista" tabIndex={-1}>Valori de achiziții directe</h2>
      {data && <span className="subtle">{data.waiting} de decis · {data.excluded} scoase · {data.kept} rămân</span>}
      <button type="button" className="text-button people-reload" disabled={busy} onClick={() => void load()}>Actualizează</button>
    </div>
    <p className="section-description">Aici hotărăști ce achiziții directe ies din totaluri pentru că au valoarea greșită sau repetă un contract din procedură: doar cu dovezi foarte bune. Cele scoase rămân pe pagina instituției și a firmei, cu motivul. O decizie intră în totaluri la următoarea procesare.</p>
    {error && <p className="people-alert" role="alert">{error}</p>}
    {!data && !error && <p className="value-quiet" role="status">Se încarcă lista…</p>}
    {data && <>
      <div className="value-tabs" role="group" aria-label="Arată">
        {tabs.map(([key, label, n]) => <button key={key} type="button" aria-pressed={show === key} onClick={() => pick(key)}>{label} <span>{n.toLocaleString('ro-RO')}</span></button>)}
      </div>
      {proposed.length > 0 && <p className="value-bulk">
        {confirmAll
          ? <>Aprobi cele {proposed.length} propuneri de pe pagină, așa cum sunt scrise? <button type="button" className="button" disabled={busy} onClick={() => void send({approve: proposed.map((r) => r.id)})}>Da, aprobă</button> <button type="button" className="text-button" disabled={busy} onClick={() => setConfirmAll(false)}>Renunță</button></>
          : <button type="button" className="button" disabled={busy} onClick={() => setConfirmAll(true)}>Aprobă propunerile de pe pagină ({proposed.length})</button>}
      </p>}
      <table className="value-table">
        <thead><tr><th scope="col">Achiziția</th><th scope="col" className="value-th-amount">Valoare</th><th scope="col">Ce spun datele</th><th scope="col">Decizie</th></tr></thead>
        <tbody>
          {shown.map((r) => <tr key={r.id} className={r.decision === 'exclude' ? 'is-out' : undefined}>
            <th scope="row">
              <a className="value-title" href={`/achizitii/${r.id}`} target="_blank" rel="noopener noreferrer">{r.title || r.code || `Achiziția ${r.id}`}</a>
              <span className="value-parties">
                {r.authorityId ? <a href={`/entitati/${r.authorityId}`} target="_blank" rel="noopener noreferrer">{r.authority}</a> : r.authority || 'instituție necunoscută'}
                {' → '}
                {r.supplierId ? <a href={`/entitati/${r.supplierId}`} target="_blank" rel="noopener noreferrer">{r.supplier}</a> : r.supplier || 'firmă necunoscută'}
              </span>
              <span className="value-meta">{day(r.date)} · {r.offline ? 'offline' : 'catalog'}{r.cpv ? ` · ${r.cpv}` : ''}{r.isNew ? ' · nouă' : ''}</span>
            </th>
            <td className="value-amount" data-label="Valoare">{lei(r.valueRon)}</td>
            <td data-label="Ce spun datele"><Evidence r={r} /></td>
            <td className="value-decision" data-label="Decizie">
              <p className="value-state">{state(r)}{r.pending ? <span className="value-quiet"> · se aplică la următoarea procesare</span> : null}</p>
              {(r.decision === 'exclude' || (r.decision === null && r.proposal === 'exclude')) && r.reason && <p className="value-why">
                {r.decision === null && <span className="value-quiet">Propunere: scoate · </span>}<strong>{DA_VALUE_REASON_LABEL[r.reason]}.</strong> {r.note}
              </p>}
              {r.decision !== 'exclude' && r.proposal === 'keep' && r.note && <p className="value-why">{r.decision === null && <span className="value-quiet">Propunere: rămâne · </span>}{r.note}</p>}
              {r.sourceUrl && <p className="value-why"><a href={r.sourceUrl} target="_blank" rel="noopener noreferrer">Sursa</a></p>}
              {draft?.id === r.id
                ? <form className="value-form" onSubmit={(e) => { e.preventDefault(); void send({id: r.id, decision: 'exclude', reason: draft.reason, note: draft.note, evidenceId: draft.evidenceId, sourceUrl: draft.sourceUrl}); }}>
                  <label>Felul dovezii
                    <select value={draft.reason} onChange={(e) => setDraft({...draft, reason: e.target.value as DaValueReason})}>
                      {DA_VALUE_REASONS.map((k) => <option key={k} value={k}>{DA_VALUE_REASON_LABEL[k]}</option>)}
                    </select>
                  </label>
                  <label>Motivul, afișat pe site
                    <textarea value={draft.note} onChange={(e) => setDraft({...draft, note: e.target.value})} maxLength={NOTE_MAX} rows={3} required autoFocus />
                  </label>
                  <label>Achiziția care o corectează sau o repetă <span>numărul din adresa ei, dacă există</span>
                    <input value={draft.evidenceId} onChange={(e) => setDraft({...draft, evidenceId: e.target.value})} inputMode="text" pattern="-?\d{1,18}" placeholder="/achizitii/…" />
                  </label>
                  <label>Sursă din afara SEAP <span>adresă https, dacă există</span>
                    <input type="url" value={draft.sourceUrl} onChange={(e) => setDraft({...draft, sourceUrl: e.target.value})} maxLength={500} placeholder="https://…" />
                  </label>
                  <p className="value-actions">
                    <button type="submit" className="button people-danger" disabled={busy || !draft.note.trim()}>Scoate din totaluri</button>
                    <button type="button" className="text-button" disabled={busy} onClick={() => setDraft(null)}>Renunță</button>
                  </p>
                </form>
                : <p className="value-actions">
                  {r.decision === null && r.proposal !== null && <button type="button" className="button" disabled={busy} onClick={() => void send({approve: [r.id]})}>Aprobă propunerea</button>}
                  {r.decision !== 'exclude' && <button type="button" className="text-button" disabled={busy} onClick={() => edit(r)}>{r.proposal === 'exclude' && r.decision === null ? 'Schimbă și scoate' : 'Scoate din totaluri'}</button>}
                  {r.decision !== 'keep' && <button type="button" className="text-button" disabled={busy} onClick={() => void send({id: r.id, decision: 'keep' satisfies ValueVerdict, note: ''})}>Rămâne în totaluri</button>}
                  {r.decision === 'exclude' && <button type="button" className="text-button" disabled={busy} onClick={() => edit(r)}>Schimbă motivul</button>}
                  {r.decision !== null && <button type="button" className="text-button" disabled={busy} onClick={() => void send({id: r.id, decision: 'clear'})}>Retrage decizia</button>}
                </p>}
            </td>
          </tr>)}
          {shown.length === 0 && <tr><td colSpan={4} className="value-none">{data.rows.length === 0 ? 'Lista se completează la prima procesare de după actualizare.' : show === 'waiting' ? 'Nimic de decis.' : 'Nicio achiziție aici.'}</td></tr>}
        </tbody>
      </table>
      {rows.length > PAGE && <nav className="queue-pagination" aria-label="Paginile listei de valori">
        <span>{(current - 1) * PAGE + 1}–{Math.min(current * PAGE, rows.length)} din {rows.length}</span>
        <button type="button" className="button" disabled={current <= 1} onClick={() => { setPage(current - 1); setDraft(null); setConfirmAll(false); }}>Înapoi</button>
        <button type="button" className="button" disabled={current >= pages} onClick={() => { setPage(current + 1); setDraft(null); setConfirmAll(false); }}>Următoarele</button>
      </nav>}
    </>}
  </section>;
}
