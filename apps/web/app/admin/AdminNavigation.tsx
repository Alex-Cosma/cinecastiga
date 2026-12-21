'use client';
import Link from 'next/link';
import {usePathname} from 'next/navigation';
import {useEffect, useRef, useState} from 'react';
import type {CollectionStatus} from '@/lib/admin/collection';
import {ADMIN_TABS, FEEDBACK_OPEN_EVENT, TITLES, TRAFFIC_VIEWS, VALUES_WAITING_EVENT, seconds, tabOf, viewOf} from './model';

export interface Drafts {pace: boolean; schedule: boolean; proxy: boolean}

/**
 * The administration's tabs (sticky), the page's own title and the notices that follow the admin across pages:
 * unsaved drafts of another page and a collection stopped by an error.
 */
export default function AdminNavigation({data, stale, drafts}: {data: CollectionStatus | null; stale: boolean; drafts: Drafts}) {
  const path = usePathname(), view = viewOf(path), tab = tabOf(view);
  const nav = useRef<HTMLElement>(null), heading = useRef<HTMLHeadingElement>(null), previous = useRef(path);
  const c = data?.control;
  useEffect(() => {
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({block: 'nearest', inline: 'nearest'});
    if (previous.current !== path) {
      previous.current = path;
      heading.current?.focus({preventScroll: true});
      window.scrollTo({top: 0, behavior: 'instant'});
    }
  }, [path]);
  useEffect(() => {
    const header = document.querySelector('.site-header'), root = nav.current?.closest<HTMLElement>('.collection-admin');
    if (!header || !root) return;
    const measure = () => {
      const offset = `${header.getBoundingClientRect().height}px`;
      root.style.setProperty('--admin-header-offset', offset);
      // Focus moved by Tab never lands under the sticky header and tabs.
      document.documentElement.style.scrollPaddingTop = `calc(${offset} + 64px)`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => { observer.disconnect(); document.documentElement.style.scrollPaddingTop = ''; };
  }, []);
  const waiting = Number(data?.documents.awaiting_download ?? 0);

  // Messages still open, on the Feedback tab as the files to download are on Fișiere: read once, again when the
  // window is back, and told by the inbox itself whenever it reads its list.
  const [open, setOpen] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    const read = () => void fetch('/api/admin/feedback?page=1&stare=deschise', {cache: 'no-store', signal: ac.signal})
      .then(r => r.ok ? r.json() : null).then(f => { if (f && !ac.signal.aborted) setOpen(Number(f.open ?? 0)); }).catch(() => {});
    const told = (event: Event) => setOpen(Number((event as CustomEvent<number>).detail ?? 0));
    read();
    window.addEventListener('focus', read);
    window.addEventListener(FEEDBACK_OPEN_EVENT, told);
    return () => { ac.abort(); window.removeEventListener('focus', read); window.removeEventListener(FEEDBACK_OPEN_EVENT, told); };
  }, []);
  // Acquisitions waiting for a decision on their value, on the Valori tab: read once, again when the window is back,
  // and told by the list itself whenever it reads.
  const [values, setValues] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    const read = () => void fetch('/api/admin/da-values?numai=numar', {cache: 'no-store', signal: ac.signal})
      .then(r => r.ok ? r.json() : null).then(f => { if (f && !ac.signal.aborted) setValues(Number(f.waiting ?? 0)); }).catch(() => {});
    const told = (event: Event) => setValues(Number((event as CustomEvent<number>).detail ?? 0));
    read();
    window.addEventListener('focus', read);
    window.addEventListener(VALUES_WAITING_EVENT, told);
    return () => { ac.abort(); window.removeEventListener('focus', read); window.removeEventListener(VALUES_WAITING_EVENT, told); };
  }, []);
  // The counts arrive after the first paint and widen the strip: on a phone the current tab must stay whole in view.
  useEffect(() => { nav.current?.querySelector('[aria-current]')?.scrollIntoView({block: 'nearest', inline: 'nearest'}); }, [open, waiting, values]);
  const traffic = view === 'trafic' || view === 'conexiune' || view === 'jurnal';
  return <>
    <nav ref={nav} className="admin-tabs" aria-label="Administrare">
      {ADMIN_TABS.map(t => <Link key={t.href} href={t.href} scroll={false} aria-current={tab === t.href ? 'page' : undefined}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={t.icon}/></svg>
        <span>{t.label}</span>
        {t.href === '/admin/fisiere' && waiting > 0 && <span className="admin-tab-count"><span className="sr-only">, </span>{waiting}<span className="sr-only"> de descărcat</span></span>}
        {t.href === '/admin/valori' && values > 0 && <span className="admin-tab-count"><span className="sr-only">, </span>{values}<span className="sr-only"> de decis</span></span>}
        {t.href === '/admin/feedback' && open > 0 && <span className="admin-tab-count"><span className="sr-only">, </span>{open}<span className="sr-only"> {open === 1 ? 'mesaj deschis' : 'mesaje deschise'}</span></span>}
      </Link>)}
    </nav>
    <div className="admin-head">
      <h1 ref={heading} tabIndex={-1}>{TITLES[view]}{traffic && <span className="sr-only"> · {TRAFFIC_VIEWS.find(v => v.href === path)?.label}</span>}</h1>
      {view !== 'fisiere' && view !== 'valori' && view !== 'feedback' && view !== 'api' && view !== 'oameni' && view !== 'stiati-ca' && <span className={`connection${stale ? ' stale' : ''}`}><i aria-hidden="true"/>{stale ? 'Status neactualizat' : c ? `Actualizat la ${seconds(c.server_now)}` : 'Se citește statusul…'}</span>}
    </div>
    {traffic && <nav className="admin-subnav" aria-label="Trafic SEAP">
      {TRAFFIC_VIEWS.map(v => <Link key={v.href} href={v.href} scroll={false} aria-current={path === v.href ? 'page' : undefined}>{v.label}</Link>)}
    </nav>}
    {drafts.pace && view !== 'conexiune' && <p className="admin-notice">Limitele de ritm au modificări nesalvate. <Link href="/admin/trafic/conexiune" scroll={false}>Revino la Conexiune</Link></p>}
    {drafts.proxy && view !== 'conexiune' && <p className="admin-notice">Setările proxy-urilor au modificări nesalvate. <Link href="/admin/trafic/conexiune" scroll={false}>Revino la Conexiune</Link></p>}
    {drafts.schedule && view !== 'procesare' && <p className="admin-notice">Programul procesării are modificări nesalvate. <Link href="/admin/procesare" scroll={false}>Revino la Procesare</Link></p>}
    {data && view !== 'acum' && (c?.blocked_reason || data.timeoutRetry) && <p className="admin-notice warn" role="status">
      {c?.blocked_reason ? 'Colectarea s-a oprit la un refuz SEAP.' : 'O cerere a expirat; colectarea așteaptă reîncercarea.'} <Link href="/admin">Vezi starea</Link> · <Link href="/admin/trafic/jurnal">Deschide jurnalul</Link>
    </p>}
  </>;
}
