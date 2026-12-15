import type { Metadata } from "next";
import Link from "next/link";
import { CONTACT_EMAIL, mailHref } from "@/lib/site";
import { API_BASE, API_DEFAULT_PER_DAY, API_DEFAULT_PER_MINUTE, API_PAGE_DEFAULT, API_PAGE_MAX } from "@/lib/public-api/shared";
import "../legal.css";
import "./api-docs.css";

export const metadata: Metadata = {
  title: "API pentru dezvoltatori",
  description: "Datele cinecâștigă? despre instituții și semnale, pentru alte proiecte civice: cum primești o cheie, ce endpointuri sunt și în ce condiții le folosești.",
};

/** The day this text last changed; change it with the text. */
const UPDATED = "15 decembrie 2026";
const ORIGIN = "https://cinecastiga.ro";
const per = (n: number) => n.toLocaleString("ro-RO");

/*
 * The public API's documentation (owner, 9 December 2026). Every statement describes what lib/public-api does on
 * that day: the six endpoints of version 1 and their parameters (endpoints.ts), the key in the Authorization header
 * (keys.ts), the two limits and their headers (limiter.ts, http.ts), the data's version and If-None-Match (http.ts),
 * what is never given (signal-types.ts, signals.ts), which figures hold estimated equal parts of contracts with several
 * winners (signal-types.ts API_SHARE_SIGNALS; none of an institution's). Change the text when one of these changes.
 */
export default function ApiDocsPage() {
  return (
    <article className="lg api-docs">
      <header className="lg-head">
        <h1>API pentru dezvoltatori</h1>
        <p className="lg-lede">Instituțiile care cumpără și semnalele din datele noastre, pentru alte proiecte civice. Gratuit, cu o cheie.</p>
      </header>
      <div className="lg-cols">
        <div className="lg-text">
          <section>
            <h2>Cheia</h2>
            <p>Cheile se dau la cerere. Scrie la <a href={mailHref("Cheie API")}>{CONTACT_EMAIL}</a> ce proiect ai și ce date îți trebuie.</p>
            <p>Cheia se trimite în antetul fiecărei cereri, niciodată în adresă:</p>
            <pre><code>{`curl -H "Authorization: Bearer cc_…" \\
  "${ORIGIN}${API_BASE}/institutions?county=Dolj,Gorj&limit=${API_PAGE_MAX}"`}</code></pre>
            <p>Ține cheia pe serverul tău. Într-o pagină web o vede oricine, așa că API-ul nu răspunde cererilor făcute din browserul cititorilor tăi.</p>
          </section>

          <section>
            <h2>Date la zi, fără cereri în plus</h2>
            <p>Datele se schimbă o dată pe zi, dimineața, după procesare. Fiecare răspuns spune din ce versiune vine:</p>
            <pre><code>{`{
  "data_version": "20261209-937e2fad",
  "updated_at": "2026-12-09T05:51:49.614Z",
  "data": [ … ]
}`}</code></pre>
            <p>Ia datele o dată pe zi și păstrează-le la tine. Ca să afli dacă s-a schimbat ceva, cere <code>/status</code> și compară <code>data_version</code>.</p>
            <p>Răspunsurile au și antetul <code>ETag</code>. Trimis înapoi în <code>If-None-Match</code>, primești <code>304</code>, fără conținut, cât timp datele sunt aceleași.</p>
          </section>

          <section>
            <h2>Limite</h2>
            <p>O cheie are, de regulă, {per(API_DEFAULT_PER_MINUTE)} de cereri pe minut și {per(API_DEFAULT_PER_DAY)} pe zi. Ziua se încheie la miezul nopții, ora României.</p>
            <p>Peste limită primești <code>429</code>, cu antetul <code>Retry-After</code>: după câte secunde poți cere din nou. Cât mai ai spun antetele <code>X-RateLimit-Remaining-Minute</code> și <code>X-RateLimit-Remaining-Day</code>.</p>
            <p>Când serverul e ocupat primești <code>503</code>, tot cu <code>Retry-After</code>. Site-ul are întâietate față de API.</p>
          </section>

          <section>
            <h2>Endpointuri</h2>
            <p>Toate sunt <code>GET</code>, sub <code>{ORIGIN}{API_BASE}</code>, și răspund în JSON. Un parametru necunoscut e o eroare, nu un filtru ignorat.</p>
            <dl className="lg-rows">
              <div className="lg-row">
                <dt><code>/status</code></dt>
                <dd>
                  <p>Versiunea datelor, versiunea metodologiei și limitele cheii tale, cu cât ai folosit azi.</p>
                </dd>
              </div>
              <div className="lg-row">
                <dt><code>/localities</code></dt>
                <dd>
                  <p>Comunele, orașele, municipiile și sectoarele: cod SIRUTA, nume, județ, populație (recensământul din 2021).</p>
                  <p><b>Parametri:</b> <code>county</code>.</p>
                </dd>
              </div>
              <div className="lg-row">
                <dt><code>/institutions</code></dt>
                <dd>
                  <p>Instituțiile care au cumpărat ceva din 2018 încoace: CUI, nume, județ, localitate, fel, totaluri, valori pe ani, scor de risc, tipurile de semnale și adresa paginii ei de pe site.</p>
                  <p><b>Parametri:</b> <code>county</code>, <code>locality</code>, <code>limit</code>, <code>cursor</code>.</p>
                  <p>Localitatea e cunoscută doar unde o listă oficială o dă după CUI: primării, instituțiile și firmele lor, spitale, școli.</p>
                </dd>
              </div>
              <div className="lg-row">
                <dt><code>/institutions/{"{cui}"}</code></dt>
                <dd>
                  <p>O instituție, după CUI.</p>
                </dd>
              </div>
              <div className="lg-row">
                <dt><code>/signals</code></dt>
                <dd>
                  <p>Semnalele: tipul, instituția, firma, perioada, valoarea, o propoziție cu ce s-a măsurat, adresa cazului de pe site și dacă cifrele au părți estimate (<code>uses_estimated_shares</code>).</p>
                  <p><b>Parametri:</b> <code>county</code>, <code>locality</code>, <code>institution</code> (CUI), <code>type</code>, <code>subject</code> (<code>institution</code> sau <code>firm</code>), <code>limit</code>, <code>cursor</code>.</p>
                  <p><code>county</code> e județul instituției; la un semnal despre o firmă, județul firmei.</p>
                </dd>
              </div>
              <div className="lg-row">
                <dt><code>/signal-types</code></dt>
                <dd>
                  <p>Tipurile de semnal, cu nume, explicație și <code>uses_estimated_shares</code>. Cum se calculează fiecare scrie în <Link href="/metodologie">metodologie</Link>.</p>
                </dd>
              </div>
            </dl>
          </section>

          <section>
            <h2>Contracte cu mai mulți câștigători</h2>
            <p>SEAP nu publică partea fiecărui câștigător dintr-un astfel de contract. De aceea:</p>
            <dl className="lg-rows">
              <div className="lg-row">
                <dt>Instituții</dt>
                <dd>
                  <p><code>totals.value_ron</code>, <code>totals.contracts.value_ron</code> și <code>years[].contracts_value_ron</code> adună valoarea întreagă a fiecărui contract, o singură dată. <code>totals.contracts.count</code> numără contracte, nu câștigători. Nimic nu e estimat.</p>
                </dd>
              </div>
              <div className="lg-row">
                <dt>Semnale</dt>
                <dd>
                  <p>Unde <code>uses_estimated_shares</code> e <code>true</code>, calculul împarte valoarea contractului egal între câștigători: o estimare. Așa sunt <code>value_ron</code> la <code>award_dependence</code> și <code>fin_tiny_staff</code> (suma firmei) și proporțiile din <code>summary</code> la toate cele cinci tipuri marcate.</p>
                  <p>La <code>award_concentration</code>, <code>value_ron</code> e totalul instituției, neestimat. La celelalte tipuri nu intră părți estimate: valorile sunt ale achizițiilor directe sau ale procedurilor întregi.</p>
                </dd>
              </div>
              <div className="lg-row">
                <dt>Firme</dt>
                <dd>
                  <p>API-ul nu dă totaluri pe firmă și nici liste de contracte. Pe site, totalul unei firme e ce a câștigat singură plus valoarea întreagă a contractelor câștigate cu alți câștigători; nu îl reface adunând semnale.</p>
                </dd>
              </div>
            </dl>
            <p>Câmpul <code>uses_estimated_shares</code> a fost adăugat pe 15 decembrie 2026. Niciun câmp existent nu și-a schimbat înțelesul.</p>
          </section>

          <section>
            <h2>Parametri</h2>
            <dl className="lg-rows">
              <div className="lg-row">
                <dt><code>county</code></dt>
                <dd><p>Unul sau mai multe județe, cu sau fără diacritice, despărțite prin virgulă: <code>county=Dolj,Gorj,Mehedinti,Olt,Valcea</code>.</p></dd>
              </div>
              <div className="lg-row">
                <dt><code>locality</code></dt>
                <dd><p>Codul SIRUTA al localității, din <code>/localities</code>: <code>locality=69900</code>.</p></dd>
              </div>
              <div className="lg-row">
                <dt><code>type</code></dt>
                <dd><p>Unul sau mai multe coduri din <code>/signal-types</code>: <code>type=da_split,da_round</code>.</p></dd>
              </div>
              <div className="lg-row">
                <dt><code>limit</code>, <code>cursor</code></dt>
                <dd>
                  <p>O pagină are {API_PAGE_DEFAULT} de rânduri, cel mult {API_PAGE_MAX}. Când mai urmează rânduri, răspunsul are <code>next_cursor</code>; îl trimiți neschimbat în <code>cursor</code> și primești pagina următoare.</p>
                  <p>O pagină poate avea mai puține rânduri decât <code>limit</code>. S-a terminat când <code>next_cursor</code> e <code>null</code>.</p>
                </dd>
              </div>
            </dl>
          </section>

          <section>
            <h2>Erori</h2>
            <p>O eroare are un cod și un mesaj care spune ce e de schimbat:</p>
            <pre><code>{`{ "error": { "code": "bad_request", "message": "Județ necunoscut: „Oltenia”. …" } }`}</code></pre>
            <dl className="lg-rows">
              <div className="lg-row"><dt><code>400</code> <code>bad_request</code></dt><dd><p>Un parametru greșit sau necunoscut.</p></dd></div>
              <div className="lg-row"><dt><code>401</code> <code>unauthorized</code></dt><dd><p>Cheia lipsește, e greșită, a expirat sau a fost revocată.</p></dd></div>
              <div className="lg-row"><dt><code>404</code> <code>not_found</code></dt><dd><p>Nicio instituție cu acel CUI.</p></dd></div>
              <div className="lg-row"><dt><code>429</code> <code>rate_limited</code></dt><dd><p>Peste limita pe minut sau pe zi.</p></dd></div>
              <div className="lg-row"><dt><code>503</code> <code>busy</code></dt><dd><p>Serverul e ocupat sau datele se actualizează. Încearcă după <code>Retry-After</code>.</p></dd></div>
            </dl>
          </section>

          <section>
            <h2>Condiții de folosire</h2>
            <ul>
              <li><b>Citezi sursa.</b> Unde afișezi datele scrii „Sursa: cinecastiga.ro”, cu link.</li>
              <li><b>Un semnal e o pistă, nu o dovadă.</b> Oriunde arăți un semnal spui asta și dai linkul cazului (<code>url</code>), unde se văd achizițiile din spatele lui.</li>
              <li><b>Valorile sunt contractate, nu plătite.</b> Vin din SEAP și TED, cum le-au declarat instituțiile.</li>
              <li><b>Fără persoane fizice.</b> API-ul nu dă administratori, iar un PFA sau un cabinet individual nu e numit. Nu le adăuga tu din alte surse lângă semnale.</li>
              <li><b>Păstrezi datele la tine</b> și le iei din nou cel mult o dată pe zi.</li>
              <li><b>Cheia e a proiectului tău.</b> Nu o dai mai departe.</li>
            </ul>
            <p>O cheie folosită altfel poate fi revocată.</p>
          </section>

          <p className="lg-stamp">Ultima actualizare: {UPDATED}.</p>
        </div>

        <aside className="lg-side" aria-labelledby="lg-short">
          <h2 id="lg-short">Pe scurt</h2>
          <ul className="lg-points">
            <li>Cheie la cerere, trimisă în antet.</li>
            <li>{per(API_DEFAULT_PER_MINUTE)} de cereri pe minut, {per(API_DEFAULT_PER_DAY)} pe zi.</li>
            <li>Datele se schimbă o dată pe zi.</li>
            <li>Semnalele sunt piste, nu dovezi.</li>
          </ul>
          <p className="lg-other"><Link href="/metodologie">Metodologie</Link> · <Link href="/despre">Despre și contact</Link></p>
        </aside>
      </div>
    </article>
  );
}
