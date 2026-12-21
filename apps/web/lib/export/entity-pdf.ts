import { cleanName, countyLabel, formatCalendarDate, formatInt, formatRon, formatRonFull } from "../format";
import { countWords } from "../ask/answer-text";
import { coWinnersText, ESTIMATED_SHARES, WITH_OTHERS } from "../consortium";
import { outsideReasonWords } from "../outside-totals-words";
import { procedureLabel } from "../record-labels";
import { titleName } from "../tidy-name";
import type { EntityExportData, ExportOutside, ExportPartner, ExportRecord } from "./entity-data";
import { EXPORT_ROWS_CAP, periodLabel, type ExportOptions } from "./options";
import { fit, font, INK, Layout, PAGE, registerExportFonts, render, setFont, table, textWidth, wrap, type Column, type Ctx } from "./pdf-kit";

/*
 * An institution's or a firm's export as a PDF (owner, 6 December 2026). A PDF travels without the site around it, so
 * every page says whose it is, where it came from, when, and that the amounts are contracted values, not payments.
 * Persons (a firm's administrators) are never in it; signals are the reader's choice and carry „piste, nu dovezi”.
 *
 * Contracts with several winners follow the entity's page (owner, 15 December 2026). A firm's figures are its own:
 * „singură” and „cu alți câștigători”, the second at the contracts' whole value and drawn lighter, inside an outline;
 * its institutions are ranked by their sum, without a part of a total. An institution's figures are unchanged, and a
 * firm's part of them that includes equal shares is marked „estimat”. A record shows the contract's whole value.
 */

const SITE = "cinecastiga.ro";
const H2 = font("display", 14, 650), NOTE = font("text", 8.5, 400), LABEL = font("text", 7.5, 600);

const stamp = (at: Date) => new Intl.DateTimeFormat("ro-RO", { timeZone: "Europe/Bucharest", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(at);
const percent = (share: number) => share > 0 && share < 0.001 ? "sub 0,1%" : `${new Intl.NumberFormat("ro-RO", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(share * 100)}%`;
const partnerWords = (isAuth: boolean, n: number) => isAuth ? countWords(n, "furnizor", "furnizori") : countWords(n, "autoritate", "autorități");

/** A section's title and the line under it; kept with at least `keep` points of what follows. */
function heading(l: Layout, title: string, sub: string | null, keep = 60): void {
  l.need(30 + (sub ? 14 : 0) + keep);
  if (l.y > PAGE.top) l.gap(18);
  l.text(title, H2, INK.ink, l.left, l.y + 14);
  l.y += 22;
  if (sub) { l.paragraph(sub, NOTE, INK.muted, 12); l.gap(2); }
  l.gap(4);
}

/** What a firm won with other winners, apart from what it won alone: the same colour, lighter, inside an outline. */
function jointRect(l: Layout, x: number, y: number, w: number, h: number, color: string, alpha = 1): void {
  l.rect(x, y, w, h, color, 0, 0.3 * alpha);
  l.add((ctx) => { ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = 0.75; ctx.strokeRect(x + 0.375, y + 0.375, Math.max(0, w - 0.75), Math.max(0, h - 0.75)); ctx.restore(); });
}

/** The years as columns, in the page's own colours: direct purchases (dark) under contracts (light), the value over
 * each; years outside the period are faint, and the year still running is marked. A firm's contracts won with other
 * winners stand on top at their whole value, drawn apart. */
function yearsChart(l: Layout, data: EntityExportData, o: ExportOptions, generatedAt: Date): void {
  const years = data.years;
  if (years.length === 0) return;
  const height = 132, top = l.y + 16, base = top + height, slot = l.width / years.length, bar = Math.min(34, slot * 0.62);
  // A firm's year: alone (its direct purchases and contracts with one winner) and with other winners (whole value).
  const firm = data.role === "supplier";
  const parts = years.map((y) => {
    const joint = firm ? Number(y.jointFull ?? 0) : 0;
    return { da: Number(y.valueDa), ct: Number(y.valueCt) - (firm ? Number(y.jointPart ?? 0) : 0), joint };
  });
  const anyJoint = parts.some((p) => p.joint > 0);
  const totals = parts.map((p) => p.da + p.ct + p.joint), max = Math.max(...totals, 1);
  const small = font("text", years.length > 12 ? 6.5 : 7.5, 600), axis = font("text", years.length > 14 ? 7 : 8, 400);
  const running = Number(new Intl.DateTimeFormat("en", { timeZone: "Europe/Bucharest", year: "numeric" }).format(generatedAt));
  l.need(height + 58);
  l.line(l.left, base, l.left + l.width, base, INK.line2);
  years.forEach((y, i) => {
    const inPeriod = (o.from === null || y.year >= o.from) && (o.to === null || y.year <= o.to), alpha = inPeriod ? 1 : 0.3;
    const x = l.left + i * slot + (slot - bar) / 2, hDa = parts[i]!.da / max * height, hCt = parts[i]!.ct / max * height, hJoint = parts[i]!.joint / max * height;
    if (hJoint > 0) jointRect(l, x, base - hDa - hCt - hJoint, bar, hJoint, INK.slate, alpha);
    if (hCt > 0) l.rect(x, base - hDa - hCt, bar, hCt, INK.slate, 0, alpha);
    if (hDa > 0) l.rect(x, base - hDa, bar, hDa, INK.accent, 0, alpha);
    if (totals[i]! > 0) l.text(formatRon(totals[i]!).replace(" lei", ""), small, inPeriod ? INK.ink : INK.faint, x + bar / 2, base - hDa - hCt - hJoint - 4, "center");
    l.text(`${years.length > 14 ? `’${String(y.year).slice(2)}` : String(y.year)}${y.year === running ? "*" : ""}`, axis, inPeriod ? INK.ink2 : INK.faint, x + bar / 2, base + 12, "center");
  });
  l.y = base + 24;
  const legend: [string, string, boolean][] = [[INK.accent, "achiziții directe", false], [INK.slate, anyJoint ? "contracte, singură" : "contracte prin proceduri", false]];
  if (anyJoint) legend.push([INK.slate, `contracte ${WITH_OTHERS}`, true]);
  let x = l.left;
  for (const [color, label, joint] of legend) {
    if (joint) jointRect(l, x, l.y, 8, 8, color); else l.rect(x, l.y, 8, 8, color, 2);
    l.text(label, NOTE, INK.ink2, x + 12, l.y + 7.5);
    x += 12 + textWidth(label, NOTE) + 14;
  }
  const basis = `valori în lei, pe anul finalizării sau al semnării${years.some((y) => y.year === running) ? ` · * ${running}: an în curs` : ""}`;
  // With three keys the line is full: what the amounts are goes under them.
  if (anyJoint) { l.y += 14; l.text(basis, NOTE, INK.muted, l.left, l.y + 7.5); }
  else l.text(basis, NOTE, INK.muted, l.left + l.width, l.y + 7.5, "right");
  l.y += 16;
}

/**
 * The largest partners as bars on one scale. An institution's firms: the value and the part of the total, marked
 * where it includes estimated shares. A firm's institutions: the value alone, its part won with other winners drawn
 * apart at the end of the bar.
 */
function partnerBars(l: Layout, partners: readonly ExportPartner[], isAuth: boolean): void {
  const top = partners.slice(0, 10), max = Math.max(...top.map((p) => p.value), 1);
  const name = font("text", 8.5, 500), value = font("text", 8.5, 600), nameW = 190, valueW = 112, barW = l.width - nameW - valueW - 16;
  l.need(top.length * 17 + 8);
  top.forEach((p, i) => {
    const y = l.y + i * 17;
    l.text(fit(p.name ? titleName(p.name) : "Partener neidentificat", name, nameW - 8), name, INK.ink, l.left, y + 10);
    l.rect(l.left + nameW, y + 2.5, barW, 9, INK.sunk, 2);
    const whole = Math.max(1.5, barW * p.value / max), joint = isAuth ? 0 : Math.min(whole, barW * p.joint / max);
    if (whole - joint > 0) l.rect(l.left + nameW, y + 2.5, whole - joint, 9, INK.accent, joint > 0 ? 0 : 2);
    if (joint > 0) jointRect(l, l.left + nameW + whole - joint, y + 2.5, joint, 9, INK.accent);
    l.text(isAuth ? `${formatRon(p.value)} · ${percent(p.share)}${p.estimated ? "*" : ""}` : formatRon(p.value), value, INK.ink, l.left + l.width, y + 10, "right");
  });
  l.y += top.length * 17 + 4;
}

/** When a list was cut: how many there are and where the rest is. */
function cutNote(l: Layout, shown: number, total: number, o: ExportOptions, what: [string, string]): void {
  if (shown >= total) return;
  l.gap(6);
  l.paragraph(o.allRows && shown >= EXPORT_ROWS_CAP
    ? `Lista are ${countWords(total, what[0], what[1])}; aici sunt primele ${formatInt(shown)}. Lista întreagă se descarcă în format CSV de pe pagina de pe site (modul Complet).`
    : `Primele ${formatInt(shown)} din ${countWords(total, what[0], what[1])}.`, NOTE, INK.muted, 12);
}

export function buildEntityPdf(data: EntityExportData, o: ExportOptions, generatedAt: Date = new Date()): Buffer {
  registerExportFonts();
  const isAuth = data.role === "authority", name = titleName(data.name), period = periodLabel(o.from, o.to);
  const address = `${SITE}/entitati/${data.id}`;
  const l = new Layout();
  const want = (s: ExportOptions["sections"][number]) => o.sections.includes(s);
  const s = data.summary, records = s.nDa + s.nCt;
  // A firm with contracts won with other winners: its total is two facts.
  const twoFacts = !isAuth && s.joint > 0;

  // ── Whose document this is ───────────────────────────────────────────────────────────────────────────────────────
  l.text(isAuth ? "AUTORITATE CONTRACTANTĂ" : "FURNIZOR", LABEL, INK.muted, l.left, l.y + 6);
  l.y += 16;
  const title = font("display", 22, 700);
  for (const part of wrap(name, title, l.width, 3)) { l.text(part, title, INK.ink, l.left, l.y + 20); l.y += 27; }
  l.gap(2);
  l.text([data.cui ? `CUI ${data.cui}` : null, countyLabel(data.county), `perioada: ${period}`].filter(Boolean).join("  ·  "), font("text", 9.5, 400), INK.ink2, l.left, l.y + 9);
  l.y += 24;
  // The figures of the period, on the page's own populations.
  const figures: [string, string, string][] = [
    ["Valoare contractată", formatRon(s.value), "nu plăți"],
    ["Înregistrări", formatInt(records), `${formatInt(s.nDa)} directe · ${formatInt(s.nCt)} din proceduri`],
    [isAuth ? "Furnizori" : "Autorități", formatInt(s.partners), isAuth ? "firme de la care a cumpărat" : "instituții care au cumpărat"],
  ];
  const tile = l.width / figures.length;
  l.line(l.left, l.y, l.left + l.width, l.y, INK.line2);
  figures.forEach(([label, value, sub], i) => {
    const x = l.left + i * tile;
    l.text(label, NOTE, INK.muted, x, l.y + 16);
    l.text(value, font("display", 17, 700), INK.ink, x, l.y + 37);
    l.text(fit(sub, NOTE, tile - 10), NOTE, INK.muted, x, l.y + 51);
  });
  l.y += 62;
  l.line(l.left, l.y, l.left + l.width, l.y, INK.line2);
  l.gap(4);
  if (twoFacts) {
    l.gap(4);
    l.paragraph(`Valoarea contractată: ${formatRon(s.alone)} singură și ${formatRon(s.joint)} ${WITH_OTHERS} (${countWords(s.nJoint, "contract", "contracte")}, la valoarea întreagă: SEAP nu publică partea fiecăruia).`, NOTE, INK.ink2, 12);
  }

  if (records === 0) {
    l.gap(16);
    l.paragraph(`Nicio înregistrare numărată în perioada aleasă (${period}).`, font("text", 10, 400), INK.ink2);
  }

  if (want("rezumat") && records > 0) {
    if (data.years.length > 0) { heading(l, "Pe ani", null, 190); yearsChart(l, data, o, generatedAt); }
    if (data.partners.length > 0) {
      const n = Math.min(10, data.partners.length);
      heading(l, isAuth ? `Primii ${n === 1 ? "furnizor" : `${n} furnizori`}` : `${n === 1 ? "Prima autoritate" : `Primele ${n} autorități`}`,
        isAuth
          ? `După valoarea contractată, ${period}. Procentul e din valoarea totală a perioadei.${data.partners.slice(0, n).some((p) => p.estimated) ? " * Include părți estimate din contracte cu mai mulți câștigători." : ""}`
          : `După valoarea contractată de firmă, ${period}${data.partners.slice(0, n).some((p) => p.joint > 0) ? `. Partea deschisă: ${WITH_OTHERS}, la valoarea întreagă a contractelor` : ""}.`, n * 17);
      partnerBars(l, data.partners, isAuth);
    }
  }

  if (want("parteneri") && data.partners.length > 0) {
    heading(l, isAuth ? "Furnizori, după valoarea contractată" : "Autorități, după valoarea contractată",
      isAuth
        ? `${period[0]!.toUpperCase()}${period.slice(1)} · achiziții directe și contracte din proceduri. La un contract cu mai mulți câștigători, SEAP nu publică partea fiecăruia: valoarea e împărțită egal între ei, o estimare.`
        : `${period[0]!.toUpperCase()}${period.slice(1)} · achiziții directe și contracte din proceduri. Valoarea: ce a câștigat firma singură sau ${WITH_OTHERS}; contractele ${WITH_OTHERS} intră cu valoarea întreagă, fiindcă SEAP nu publică partea fiecăruia.`);
    // An institution's firms are parts of its total; a firm's institutions are not parts of a whole, so no percentage.
    const columns: Column<ExportPartner>[] = isAuth ? [
      { label: "Nr.", width: 30, text: (_r, i) => String(i + 1) },
      { label: "Furnizor", width: l.width - 30 - 70 - 110 - 56, text: (r) => r.name ? titleName(r.name) : "Partener neidentificat", lines: 2, strong: true,
        sub: (r) => r.estimated ? `${ESTIMATED_SHARES}: include părți din contracte cu mai mulți câștigători` : null },
      { label: "Înregistrări", width: 70, align: "right", text: (r) => formatInt(r.n) },
      { label: "Valoare", width: 110, align: "right", text: (r) => formatRonFull(r.value), strong: true },
      { label: "Din total", width: 56, align: "right", text: (r) => percent(r.share) },
    ] : [
      { label: "Nr.", width: 30, text: (_r, i) => String(i + 1) },
      { label: "Autoritate", width: l.width - 30 - 62 - 112 - 112, text: (r) => r.name ? titleName(r.name) : "Partener neidentificat", lines: 2, strong: true },
      { label: "Înregistrări", width: 62, align: "right", text: (r) => formatInt(r.n) },
      { label: "Cu alți câștigători", width: 112, align: "right", text: (r) => r.joint > 0 ? formatRonFull(r.joint) : "—" },
      { label: "Valoare", width: 112, align: "right", text: (r) => formatRonFull(r.value), strong: true },
    ];
    table(l, columns, data.partners);
    cutNote(l, data.partners.length, s.partners, o, isAuth ? ["furnizor", "furnizori"] : ["autoritate", "autorități"]);
  }

  if (want("inregistrari") && data.records.length > 0) {
    heading(l, "Înregistrări", `${period[0]!.toUpperCase()}${period.slice(1)} · ${o.order === "data" ? "cele mai noi întâi" : "de la cea mai mare valoare"}. La un contract cu mai mulți câștigători, valoarea e a contractului întreg.`);
    const others = (r: ExportRecord) => r.src === "contract" ? coWinnersText(r.others.map((n) => titleName(n)), r.nWinners) : null;
    const columns: Column<ExportRecord>[] = [
      { label: "Data", width: 58, text: (r) => r.date ? formatCalendarDate(r.date) : "fără dată" },
      { label: "Tip", width: 52, text: (r) => r.src === "da" ? "directă" : "contract" },
      // The other winners of a contract stand where they read as such: under the firm the row names on an
      // institution's list, with the contract's own facts on a firm's.
      { label: isAuth ? "Furnizor" : "Autoritate", width: 165, text: (r) => r.partner ? titleName(r.partner) : "—", lines: 2,
        sub: (r) => isAuth ? others(r) : null, subLines: 2 },
      { label: "Obiect", width: l.width - 58 - 52 - 165 - 96, text: (r) => r.object ?? "—", lines: 2, subLines: 3,
        sub: (r) => r.src === "contract" ? [procedureLabel(r.procedure), isAuth ? null : others(r)].filter(Boolean).join(" · ") || null : null },
      { label: "Valoare", width: 96, align: "right", text: (r) => formatRonFull(r.value), strong: true },
    ];
    table(l, columns, data.records);
    cutNote(l, data.records.length, records, o, ["înregistrare", "înregistrări"]);
  }

  if (want("afara") && data.outside.rows.length > 0) {
    heading(l, "În afara totalurilor", "Înregistrările de aici nu intră în sumele de mai sus. Coloana „Motiv” spune de ce: un acord-cadru e un plafon, nu o cumpărare; o valoare e cel mai probabil greșită în SEAP; un anunț repetă o achiziție deja numărată.");
    const columns: Column<ExportOutside>[] = [
      { label: "Data", width: 58, text: (r) => r.date ? formatCalendarDate(r.date) : "fără dată" },
      { label: "Ce", width: l.width - 58 - 150 - 96, text: (r) => r.title ? cleanName(r.title) : "Fără titlu în sursă", lines: 2,
        sub: (r) => r.partner ? `${titleName(r.partner)}${r.nPartners > 1 ? ` și încă ${countWords(r.nPartners - 1, "firmă", "firme")}` : ""}` : null },
      { label: "Motiv", width: 150, text: (r) => outsideReasonWords(r.kind).label },
      { label: "Valoare nenumărată", width: 96, align: "right", text: (r) => r.value == null ? "—" : formatRonFull(r.value) },
    ];
    table(l, columns, data.outside.rows);
    cutNote(l, data.outside.rows.length, data.outside.total, o, ["înregistrare", "înregistrări"]);
  }

  if (want("semnale")) {
    heading(l, "Semnale", "Piste de verificat, nu dovezi. Un semnal e un tipar din date care merită verificat; nu e o acuzație și nu dovedește o ilegalitate.", 30);
    if (data.signals.length === 0) l.paragraph("Niciun semnal în datele acestei entități.", font("text", 9.5, 400), INK.ink2);
    for (const signal of data.signals) {
      const body = wrap(signal.short, NOTE, l.width - 12);
      l.need(16 + body.length * 12);
      l.rect(l.left, l.y + 4, 4, 4, INK.orange, 2);
      l.text(signal.label, font("text", 9.5, 600), INK.ink, l.left + 12, l.y + 10);
      l.y += 15;
      body.forEach((part) => { l.text(part, NOTE, INK.ink2, l.left + 12, l.y + 8); l.y += 12; });
      l.gap(5);
    }
  }

  // ── What the figures are, once, at the end ────────────────────────────────────────────────────────────────────────
  l.need(86);
  l.gap(20);
  l.line(l.left, l.y, l.left + l.width, l.y, INK.line2);
  l.gap(8);
  l.text("Ce includ cifrele", font("text", 8.5, 600), INK.ink2, l.left, l.y + 8);
  l.y += 14;
  l.paragraph(`Achiziții directe (acceptate în catalog sau offline), cu valoare peste 0 și de cel mult 2 milioane lei, și contracte și comenzi subsecvente din proceduri, cu valoare în lei. Acordurile-cadru sunt plafoane și nu se adună. ${isAuth
    ? "Un contract cu mai mulți câștigători se numără o dată; între firme e împărțit egal, o estimare, fiindcă SEAP nu publică partea fiecăruia."
    : `Totalul firmei: ce a câștigat singură plus valoarea întreagă a contractelor câștigate ${WITH_OTHERS}, fiindcă SEAP nu publică partea fiecăruia.`} Sumele sunt valori contractate, publicate în SEAP (e-licitatie.ro) și TED, nu plăți. Datele se schimbă zilnic: pagina la zi e la ${address}. Cum se formează totalurile: ${SITE}/metodologie.`, font("text", 8, 400), INK.muted, 11.5);

  const chrome = (ctx: Ctx, page: number, pages: number) => {
    // Head: the site's name as its header writes it, and whose document this is.
    setFont(ctx, font("display", 14, 700)); ctx.fillStyle = INK.ink; ctx.fillText("cinecâștigă", PAGE.left, 44);
    const word = ctx.measureText("cinecâștigă").width;
    setFont(ctx, font("display", 17, 700)); ctx.fillStyle = INK.orange; ctx.fillText("?", PAGE.left + word + 1, 45);
    const small = font("text", 8, 400);
    setFont(ctx, small); ctx.fillStyle = INK.muted; ctx.textAlign = "right";
    ctx.fillText(fit(page === 1 ? "Achiziții publice, pe înțelesul oricui" : name, small, 330), PAGE.w - PAGE.right, 43);
    ctx.textAlign = "left";
    ctx.strokeStyle = INK.line2; ctx.lineWidth = 0.75;
    ctx.beginPath(); ctx.moveTo(PAGE.left, 56); ctx.lineTo(PAGE.w - PAGE.right, 56); ctx.stroke();
    // Foot: where it came from, when, what the amounts are.
    const foot = PAGE.h - 46;
    ctx.beginPath(); ctx.moveTo(PAGE.left, foot); ctx.lineTo(PAGE.w - PAGE.right, foot); ctx.stroke();
    setFont(ctx, font("text", 8, 600)); ctx.fillStyle = INK.ink2; ctx.fillText(address, PAGE.left, foot + 14);
    setFont(ctx, font("text", 7.5, 400)); ctx.fillStyle = INK.muted;
    ctx.fillText(`Valori contractate, nu plăți. Surse: SEAP (e-licitatie.ro) și TED. Generat la ${stamp(generatedAt)}.`, PAGE.left, foot + 26);
    ctx.textAlign = "right"; ctx.fillText(`pagina ${page} din ${pages}`, PAGE.w - PAGE.right, foot + 14); ctx.textAlign = "left";
    // The foot's address is a link.
    (ctx as unknown as { annotateLinkUrl?: (l: number, t: number, r: number, b: number, url: string) => void }).annotateLinkUrl?.(PAGE.left, foot + 4, PAGE.left + 200, foot + 18, `https://${address}`);
  };
  return render(l, chrome, { title: `${name} — ${isAuth ? "furnizori și achiziții" : "autorități și contracte"}, ${period}`, author: SITE, creator: SITE, subject: "Achiziții publice: valori contractate, nu plăți" });
}
