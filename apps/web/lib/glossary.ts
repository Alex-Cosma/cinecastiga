/**
 * The single source of beginner definitions. Every <Term> explanation and the
 * methodology's "Pe scurt" lane read these texts, so a wording change happens here once.
 * Keep each definition to plain Romanian a first-time visitor can follow;
 * the methodology keeps the exact rules and their limits.
 */
import { PRICE_BASE_YEAR, REAL_UNIT } from "./price-index";

export interface GlossaryEntry {
  /** Short name, the term's title in "Pe scurt" and in <Term>. */
  title: string;
  /** One or two sentences, shown in "Pe scurt" and in the <Term> explanation. A text of several rules may have
   *  lines: a line break starts a new one and a line that begins with „– ” is a point (lib/tip-text.ts, TipText). */
  text: string;
}

export const GLOSSARY = {
  "achizitie-directa": {
    title: "Achiziție directă",
    text: "Cumpărare fără licitație, cu valoarea estimată fără TVA sub pragul legal, numit pe site și plafon.\n– Pentru majoritatea instituțiilor (Legea 98/2016), din 10.09.2022 plafonul este 270.120 lei pentru produse și servicii și 900.400 lei pentru lucrări.\n– Înainte era mai mic, iar utilitățile pot avea alte praguri.\n– În totaluri intră cele acceptate în catalog și cele offline, la orice valoare. Una iese doar prin decizie, când suma e greșită în sursă; rămâne pe pagina instituției, cu motivul.",
  },
  "contract-procedura": {
    title: "Contract din licitație sau procedură",
    text: "Un contract atribuit printr-o procedură, de exemplu o licitație: de obicei instituția publică un anunț, iar firmele depun oferte. Există și proceduri fără anunț prealabil, de exemplu negocierea fără publicare prealabilă; procedura nu garantează că au existat mai mulți ofertanți.",
  },
  // The header's „Afișare” → „Ajustare la inflație” (owner, 9–10 December 2026; lib/price-index.ts, /metodologie#inflatie).
  "ajustare-inflatie": {
    title: `Ajustat la inflație (${REAL_UNIT})`,
    text: `Sumele care adună mai multe achiziții, aduse la prețurile din ${PRICE_BASE_YEAR} cu indicele prețurilor de consum (INS, medie anuală). Ajustarea se pornește și se oprește din „Afișare”, în antet, unde se vede și când e pornită. O achiziție singură își păstrează valoarea din SEAP.`,
  },
  "valoare-inregistrata": {
    title: "Valoare înregistrată, nu plată",
    text: "Arătăm valori calculate pornind de la suma din sursă a contractului sau a achiziției directe, de exemplu convertite în lei. O achiziție directă sau un contract semnat nu dovedește că banii au fost plătiți.",
  },
  semnal: {
    title: "Semnal",
    text: "Un tipar din date care merită verificat. Este o pistă, nu o acuzație și nu dovedește o ilegalitate.\nDe exemplu, „Adunate, trec de plafon”: cel puțin 3 achiziții directe ale aceleiași instituții de la aceeași firmă, în același an, cu aceeași clasă CPV și același tip, fiecare sub plafonul ei de achiziție directă, dar care împreună depășesc cel mai mare plafon aplicabil grupului.",
  },
  cpv: {
    title: "Subiect (cod CPV)",
    text: "Categoria oficială a ce s-a cumpărat, din nomenclatorul european CPV, de exemplu „Iluminat stradal” (34993000). Codul îl alege instituția, așa că uneori e prea general sau nepotrivit.",
  },
  // Contracts with several winners (owner, 15 December 2026; lib/consortium.ts has the short forms, /metodologie
  // #mai-multi-castigatori the rule). The source says neither each winner's part nor whether they tendered together,
  // so the site says „cu alți câștigători”, never a word for an association. The three ids below („consortiu”,
  // „in-asociere”, „inregistrari-consortiu”) are older than this wording and are kept because other files refer to them.
  consortiu: {
    title: "Contract cu mai mulți câștigători",
    text: "O înregistrare arată valoarea întreagă a contractului și pe ceilalți câștigători: SEAP nu publică partea fiecăruia. Când o sumă se împarte între firme, se împarte egal: o estimare, marcată „estimat”. Mai mulți câștigători nu înseamnă mereu o asociere.",
  },
  // A firm's own total: its two parts and why firms' totals are not added up.
  "in-asociere": {
    title: "Cu alți câștigători",
    text: "Totalul unei firme are două părți: ce a câștigat singură (achiziții directe și contracte cu un singur câștigător) și ce a câștigat cu alți câștigători, la valoarea întreagă a contractelor. SEAP nu publică partea fiecăruia. Totalurile firmelor nu se adună între ele: același contract apare la fiecare câștigător al lui.",
  },
  "inregistrare-contract-furnizor": {
    title: "Înregistrare contract–furnizor",
    text: "Un rând pentru fiecare firmă câștigătoare a unui contract. Un contract cu 3 câștigători apare pe 3 rânduri, așa că rândurile pot fi mai multe decât contractele; în totalul țării, valoarea lui intră o singură dată.",
  },
  "selectie-precisa": {
    title: "Selecție precisă",
    text: "Condițiile de aici se adaugă celor de mai sus, iar răspunsul, sursele și exportul folosesc aceeași selecție. O excludere păstrează înregistrările cu identitate sau categorie necunoscută.",
  },
  "sediul-institutiei": {
    title: "Județul de pe hartă",
    text: "Harta include doar înregistrările cu județ cunoscut și pune fiecare achiziție în județul unde are sediul instituția care cumpără, nu unde se face lucrarea sau se livrează produsul. Un minister din București apare la București, chiar dacă lucrarea e în alt județ.",
  },
  "sediul-firmei": {
    title: "Sediul firmei",
    text: "Județul ultimei înmatriculări a firmei la Registrul Comerțului; unde lipsește, județul din SEAP. Firmele străine apar separat. Nu e locul lucrării: multe firme mari au sediul în București.",
  },
  "lista-titluri": {
    title: "Lista de titluri",
    text: "Fiecare contract apare o dată, chiar dacă are mai mulți furnizori. Unele importuri vechi nu au titlu, așa că lista nu e completă; achizițiile lor sunt pe paginile instituțiilor și firmelor.",
  },
  "recalculare-semnale": {
    title: "Recalculare",
    text: "Semnalele se recalculează săptămânal. Datele și statisticile din restul site-ului se actualizează separat, deci pot fi mai noi.",
  },
  "aparitie-anunt": {
    title: "Apariție pe anunț",
    text: "Un anunț se numără o singură dată, oricâte versiuni are în SEAP, cu anul primului contract.\n– Un contract republicat sub alt număr de anunț, sau un acord-cadru și subsecventul lui, pot apărea separat.\n– Valoarea e a anunțului, nu a unui lot sau a fiecărei firme.\n– Când anunțul conține doar un acord-cadru, valoarea e plafonul lui, nu o cheltuială.\n– Filtrul pe județul firmei păstrează anunțurile cu cel puțin un câștigător din județ și îi arată pe toți câștigătorii.",
  },
  "data-si-pragul": {
    title: "Data și pragul",
    text: "Data inițierii e aproximată prin publicare, altfel prin finalizare. Pragul și tipul fiecărei achiziții sunt cele aplicabile la acea dată.",
  },
  "captura-selectie": {
    title: "Salvare în anchetă",
    text: "Captura include toate înregistrările selecției, nu doar pagina afișată.",
  },
  "atlas-navigare": {
    title: "Cum navighezi",
    text: "Zona deschide subdomeniile; la ultimul nivel, deschide detaliile. Un domeniu ales are detaliile la „Detalii despre domeniu”.",
  },
  "rezultat-lot-ted": {
    title: "Rezultat de lot TED",
    text: "Un anunț poate conține mai multe loturi; un lot poate reuni mai multe rezultate publicate.",
  },
  "ted-tari": {
    title: "Țara câștigătorului",
    text: "Numărul de rezultate cu cel puțin un câștigător din țara indicată. Un rezultat cu câștigători din mai multe țări apare la fiecare dintre ele; țările nu se însumează.",
  },
  "ted-fara-potrivire": {
    title: "Fără potrivire SEAP",
    text: "Nu am identificat încă o înregistrare corespunzătoare în datele SEAP analizate. Atribuirea poate exista în SEAP chiar dacă potrivirea lipsește.",
  },
  "ted-valori": {
    title: "Valori TED",
    text: "Valorile rămân în moneda și forma publicate: ofertă, interval sau plafon; nu calculăm un total comun. Sortarea după valoare compară numai valori de ofertă/rezultat și de contract publicate în RON, fără intervale, oferte multiple, plafoane sau tipuri încă neverificate.",
  },
  "potrivire-ted": {
    title: "Potrivire cu SEAP",
    text: "Potrivirile cu SEAP folosesc cumpărătorul, câștigătorii, valori comparabile în aceeași monedă, data și codul CPV. Legăturile posibile sunt marcate separat de cele confirmate automat.",
  },
  "institutiile-lor": {
    title: "Cu instituțiile lor",
    text: "Fiecare primărie și consiliu județean, împreună cu:\n– instituțiile publice pe care le finanțează ca ordonator principal de credite (lista Ministerului Finanțelor, 1 noiembrie 2026);\n– companiile ei (singurul acționar sau cel majoritar), verificate de mână pe sursă.\nInstituțiile consiliului județean se adună la județ, ale unei primării în UAT-ul ei.\nȘcolile și spitalele nu intră: au hărțile lor; nici operatorii regionali de apă și asociațiile de UAT-uri.",
  },
  "scolile-harta": {
    title: "Școlile și grădinițele pe hartă",
    text: "Școlile și grădinițele publice cu personalitate juridică din rețeaua Ministerului Educației (2025–2026), legate prin CIF.\n– Cu școlile comasate în ele în 2025.\n– Fără universități, creșe, palate și cluburi ale copiilor sau inspectorate.\n– Harta arată ce cumpără școala însăși: renovările și școlile noi le cumpără de obicei primăria sau consiliul județean.\n– Elevii sunt cei din anul școlar 2024–2025, preșcolarii incluși.",
  },
  "plafoane-totaluri": {
    title: "Ce intră în totaluri",
    text: "Achizițiile directe (acceptate în catalog sau offline; la orice valoare, dacă nu au fost scoase prin decizie) și contractele din proceduri. Un contract de peste 1 miliard lei intră doar dacă anunțul lui nu-i contrazice valoarea. Un contract cu valoarea probabil greșită în sursă rămâne afară, oricât de mic; în liste e marcat.",
  },
  "cronologie-redactie": {
    title: "Cronologie",
    text: "Datele evenimentelor sunt introduse de redacție.",
  },
  "data-validarii": {
    title: "Data validării",
    text: "Data verificării tehnice a datelor, nu a achizițiilor. Sursele pot fi mai vechi.",
  },
  "reper-urmarire": {
    title: "Reper",
    text: "Prima verificare păstrează situația de acum. O înregistrare mai veche observată ulterior va fi etichetată separat.",
  },
  "valoare-minima-alerta": {
    title: "Valoarea minimă",
    text: "0 include toate valorile; la un contract cu mai mulți câștigători se aplică valorii întregi. La corecții folosim valoarea mai mare dintre cele două versiuni. Schimbările de metodologie rămân separate.",
  },
  // Detail pages: entity, contract, award notice, direct acquisition, documents, radiografie, comparisons.
  "semnale-numarare": {
    title: "Cum se numără semnalele",
    text: "Doar tiparele din achizițiile directe intră în risc. Aparițiile se pot suprapune și nu se adună. Semnalele din proceduri se numără o dată pe anunț, indiferent de versiuni, cu anul primului contract.",
  },
  "criteriu-neindeplinit": {
    title: "Sub prag",
    text: "Un tipar poate avea apariții fără să intre în risc: „Multe sume imediat sub plafon” cere o pondere minimă din achizițiile directe, iar „Declarate directe, peste plafon” cel puțin două cazuri.",
  },
  "prag-vs-fractionare": {
    title: "Imediat sub plafon sau adunate peste plafon",
    text: "Multe sume imediat sub plafon: fiecare achiziție față de plafonul ei. Adunate, trec de plafon: suma unui grup față de plafon. Aceeași achiziție poate apărea în ambele; niciunul nu arată intenția de a evita o procedură.",
  },
  "conducere-onrc": {
    title: "Conducere",
    text: "Reprezentanți legali din Registrul Comerțului (ONRC), instantaneu lunar. Nu sunt neapărat asociații sau proprietarii firmei.",
  },
  "excluse-total": {
    title: "Excluse din total",
    text: "Achiziții directe fără valoare pozitivă sau cu suma greșită în sursă, scoase prin decizie. Rămân verificabile, dar nu intră în total.",
  },
  "act-aditional": {
    title: "Act adițional",
    text: "Suma poate fi totalul actualizat, o diferență sau o repetare; impactul real se verifică în documente.",
  },
  "plafon-acord-cadru": {
    title: "Plafon de acord-cadru",
    text: "Totalurile includ doar contractele și comenzile identificate. Dacă lipsesc subsecventele, acoperirea e incompletă; nu înseamnă că nu s-a contractat nimic.",
  },
  "valoare-atribuita": {
    title: "Valoare atribuită",
    text: "Cifra declarată pe anunț.",
  },
  "comenzi-identificate": {
    title: "Contracte și comenzi identificate",
    text: "Contractele și subsecventele acestei publicații. Plafoanele, actele adiționale și tipurile neclare sunt separate. Lipsa comenzilor nu înseamnă zero lei contractați.",
  },
  "dependenta-firma": {
    title: "Partea instituției",
    text: "Cât din valoarea achizițiilor publice înregistrate ale firmei (achiziții directe și contracte din proceduri) e de la această instituție. Nu e venitul firmei: clienții privați lipsesc, iar plafoanele acordurilor-cadru nu intră.",
  },
  "estimare-ted": {
    title: "Estimarea din TED",
    text: "Valoarea estimată publicată în TED pentru lot, fără TVA. La atribuire, SEAP repetă valoarea câștigătoare ca „estimare”, de aceea arătăm doar estimarea din TED.",
  },
  "oferta-refuzata": {
    title: "Ofertă refuzată sau neacceptată",
    text: "SEAP păstrează și achizițiile directe în care oferta n-a fost acceptată. Nu sunt cumpărări: nu intră în totaluri sau clasamente.",
  },
  "versiuni-anunt": {
    title: "Versiuni ale anunțului",
    text: "SEAP republică anunțul sub același număr, de regulă când adaugă contracte subsecvente; fiecare versiune are propriile înregistrări.",
  },
  "semnatura-neverificata": {
    title: "Semnătură neverificată",
    text: "Verificarea criptografică a semnăturii a eșuat. Conținutul a fost extras fără validarea semnăturii; originalul P7S este păstrat.",
  },
  "descarcare-automata": {
    title: "Fișierele din SEAP",
    text: "Fișierele din SEAP, pe categorii. Cele pregătite se citesc fără cont; ca să ceri altele, intră în cont.",
  },
  "titlu-cpv": {
    title: "Titlu din categoria CPV",
    text: "Titlul original lipsește din arhivă; afișăm denumirea categoriei CPV.",
  },
  "grafic-dependenta": {
    title: "Graficul relației",
    text: "Procentul de pe axa verticală arată cât din tot ce a câștigat firma, contracte și achiziții directe, vine de la această autoritate; un procent mare nu exclude clienți privați. Mărimea cercului arată valoarea firmei la această autoritate, cu părți estimate la contractele cu mai mulți câștigători. Ctrl/⌘ + scroll mărește graficul, tragerea îl deplasează, un clic deschide detaliile.",
  },
  "interval-detectat": {
    title: "Banda aurie",
    text: "Arată intervalul detectat. Selectează un punct pentru detalii.",
  },
  "grup-populatie": {
    title: "Grup după populație",
    text: "Grupul depinde doar de populație, nu de anul sau domeniul ales. Comunele, orașele și municipiile pot fi în același grup; consiliile județene se compară după populația județului. Pe hartă, o primărie e comparată cu primăriile din județul ei; aici, cu administrații de aceeași mărime din toată țara.",
  },
  "grup-activitate": {
    title: "Grup după activitate",
    text: "Grupul reunește entități cu un număr asemănător de înregistrări în selecție. Asta nu presupune firme egale ca mărime sau număr de angajați, nici bugete sau populații egale.",
  },
  // Kit G9: the one (?) text of the kind, in Întreabă and in the comparisons; /metodologie#tip-institutie has the rules.
  "tip-institutie": {
    title: "Tipul instituției",
    text: "Primăriile: după registrul localităților, apoi după nume. Consiliile județene: toate cele 41. Spitale (cu institutele clinice) și școli: după nume, aproximativ.",
  },
  mediana: {
    title: "Mediana",
    text: "Valoarea din mijloc după ordonare (sau media celor două din mijloc). Exclude entitatea analizată și membrii fără înregistrări.",
  },
  "subdomenii-cpv": {
    title: "Domeniul CPV",
    text: "Un domeniu CPV ales include toate subdomeniile sale.",
  },
  // Ask comparison of two entities.
  // The risk score (rf-2026.20, owner decisions of 3 November 2026): the (?) beside "70 din 100 · risc · puternic".
  "scor-risc": {
    title: "Riscul, din 100",
    text: "Nu este o probabilitate de corupție. Arată cât de pronunțate sunt tiparele din achizițiile directe.\n– Un scor din 100, nu un procent.\n– Se calculează de la 10 achiziții directe.\n– Sub 10 puncte: fără semnal în scor.\n– 10–39 slab · 40–67 moderat · 68 și peste pronunțat.\n– O familie de tipare ajunge singură cel mult la 80; decembrie singur, la 25.",
  },
  // ONRC's other names for the CUI (owner, 1 November 2026).
  "nume-registru": {
    title: "Alt nume în Registrul Comerțului",
    text: "Registrul Comerțului ține acest CUI și sub alt nume, de obicei după o redenumire sau o mutare în alt județ. SEAP păstrează numele din anunțuri, iar căutarea găsește firma după oricare dintre ele.",
  },
  // Variant B (owner, 1 November 2026): an individual practice's holder found only by name.
  "acelasi-nume": {
    title: "Același nume, nu aceeași persoană",
    text: "Cabinetele individuale, PFA-urile și întreprinderile individuale nu au administrator în Registrul Comerțului. Arătăm persoana din registru cu același nume doar când e una singură; titularul poate fi totuși alt om cu același nume. Legătura apare și la «conduse azi de», marcată „după nume”, dar nu intră în semnale și nici în risc.",
  },
  "profil-risc": {
    title: "Profil de risc",
    text: "Riscul și semnalele sunt calculate pe tot istoricul de achiziții directe al entității, nu pe selecția de mai sus. Un semnal este o pistă de verificat, nu o acuzație și nu dovedește o ilegalitate.",
  },
  // Kit §4 "Prima înregistrare a firmei" (trusa 6): "Prima dată", never "La prima apariție"; the (?) never says
  // "din aprilie 2018": 953 suppliers have older records (entity_card §3.7).
  "prima-data": {
    title: "Prima dată",
    text: "Prima înregistrare a firmei în datele noastre, nu data înființării ei. Anul înmatriculării vine din Registrul Comerțului.",
  },
  "oferte-cunoscute": {
    title: "O singură ofertă",
    text: "Numărul de oferte este publicat doar pentru o parte din contracte, mai ales pentru cele din TED. Procentul se calculează numai pe acestea.",
  },
  // Ask's change between two years (trend, F2): the groups' tips.
  "firma-noua": {
    title: "Noi",
    text: "Fără nicio înregistrare în primul an comparat și cu înregistrări în al doilea, în selecția aleasă. Poate avea înregistrări mai vechi sau în afara selecției.",
  },
  "nu-mai-apare": {
    title: "Nu mai apar",
    text: "Cu înregistrări în primul an comparat și fără niciuna în al doilea, în aceeași selecție. Un contract intră întreg în anul atribuirii, deci firma poate executa încă unul atribuit înainte.",
  },
  // The trend's group (trend final §3.8), its one (?) on the strip, in the sentence and under the rows
  // (defs/trend.ts firstTimeTip adds FIRST_TIME_NARROWED); "prima-data" above is the firm's first record on its profile line.
  "trend-prima-data": {
    title: "Prima dată",
    text: "Dintre cele noi, cele a căror primă înregistrare în datele noastre e în al doilea an comparat. Nu e data înființării.",
  },
  // Ask's distribution (distribution-2, final distribution §7.9): the group, the population band and the criteria.
  "fata-de-cine": {
    title: "Față de cine?",
    text: "Grupul cu care se compară entitatea: același tip sau populație apropiată, același județ, activitate apropiată ori toată țara. Intră doar profilurile cu cel puțin 10 achiziții directe; comparația cere cel puțin 5 alți membri.",
  },
  "populatie-apropiata": {
    title: "Populație apropiată",
    text: "Primăriile cu între jumătate și dublul populației rezidente (INS, RPL 2021). Comunele, orașele și municipiile stau în același grup: contează populația, nu rangul.",
  },
  "criterii-risc": {
    title: "Tiparele riscului",
    text: "Cinci tipare la instituții și șapte la firme, mai ales din achizițiile directe ale întregii arhive, în cinci familii. Fiecare adaugă puncte după cât de pronunțat e; o familie singură ajunge cel mult la 80. Un semnal de verificat, nu o dovadă.",
  },
  // Ask's verification (fact_check-2, final fact_check §4.1, §4.4): its third verdict and its line "Concurență".
  "acord-cadru": {
    title: "Acord-cadru",
    text: "Acordul-cadru fixează condițiile și un plafon; cumpărarea se face prin contracte subsecvente. Lipsa lor din date poate fi o lipsă de acoperire, nu „nimic cumpărat”.",
  },
  "concurenta-oferte": {
    title: "Concurență",
    text: "Numărul ofertelor e cunoscut doar pentru contractele găsite și în TED. Socotim licitațiile deschise și restrânse. „Nu știm” nu înseamnă cu concurență; achizițiile directe nu au oferte.",
  },
  "aceleasi-luni": {
    title: "Aceleași luni",
    text: "Când al doilea an nu e încheiat în date, ambii ani se compară pe aceleași luni: din ianuarie până la ultima lună completă. Altfel un an parțial ar părea o scădere.",
  },
  // F4, the comparison (final compare §3–§4, plan §8): the (?) of its switch, presets and context rows.
  "clienti-comuni": {
    title: "Doar clienții comuni",
    text: "Instituțiile care au cumpărat de la amândouă, în selecția aleasă; nu neapărat la aceeași licitație sau în același an. Include contractele câștigate împreună, arătate separat. Nu înseamnă că au concurat.",
  },
  "perioada-comuna": {
    title: "Perioada comună",
    text: "De la primul la ultimul an în care apar amândouă în arhivă, în selecția aleasă. Nu e vechimea firmei sau a instituției.",
  },
  "coduri-generale": {
    title: "Coduri mai generale",
    text: "Codul CPV îl alege instituția. Lucrările codate general (de exemplu 45000000 „Lucrări de construcții”) nu intră în domeniul ales; cardul arată cât e pe ele. Înregistrările fără cod CPV ies.",
  },
  "doar-primaria": {
    title: "Doar primăria",
    text: "Direcțiile, regiile și companiile orașului sunt instituții separate, cu achizițiile lor.",
  },
  "sediu-furnizori": {
    title: "Sediul furnizorilor",
    text: "Sediul social al firmei, nu locul lucrării: ultima înmatriculare la Registrul Comerțului, apoi județul din SEAP. Firmele cu sediul în București apar „în alt județ”.",
  },
  // F3's common selection (plan §8; S4 review: their (?) texts lived inline in „Din care”, the windows and the breakdown).
  "marimea-achizitiei": {
    title: "Mărimea achiziției",
    text: "Valoarea întregului contract sau a achiziției directe, oricâți câștigători are. Limita de jos intră în plajă, cea de sus nu. Plajele nu sunt praguri legale.",
  },
  procedura: {
    title: "Procedura",
    text: "Procedura declarată în SEAP, doar la contractele din proceduri. Negocierea fără publicare e permisă în cazuri anume: o pistă, nu o abatere.",
  },
  "tip-achizitie": {
    title: "Tipul achiziției",
    text: "Tipul vine din codul CPV ales de cumpărător: 45 lucrări, 50–98 servicii, restul produse.",
  },
  "angajati-benzi": {
    title: "Angajați",
    text: "Din ultimul bilanț depus la Ministerul Finanțelor, nu din anul atribuirii. Firmele fără bilanț (străine, PFA, înființate recent) nu intră în nicio bandă.",
  },
  // Owner, 3 December 2026: a description of the record, never a signal (packages/db/src/opaque-packages.ts).
  "in-afara-totalurilor": {
    title: "În afara totalurilor",
    text: "Înregistrările de aici nu intră în sumele de mai sus. Coloana „Motiv” spune de ce: un acord-cadru e doar un plafon, o valoare e cel mai probabil greșită în SEAP sau un anunț repetă o achiziție deja numărată.",
  },
  "pachet-fara-detalii": {
    title: "Pachet fără detalii",
    text: "Instituția a trecut în SEAP un singur „pachet”. Nu se vede ce produse conține și la ce preț. Lista se poate cere instituției, prin Legea 544/2001.",
  },
  // Owner, 17 December 2026: direct acquisitions outside the catalogue, from their award notices (migration 0128).
  "achizitie-offline": {
    title: "Achiziție directă offline",
    text: "Făcută în afara catalogului electronic SEAP; instituția a publicat doar anunțul de atribuire. Intră în totaluri și în tiparele care adună sume, nu în cele despre plafon. Fără listă de produse.",
  },
  "inregistrari-consortiu": {
    title: "Mai mulți câștigători",
    text: "Un contract cu mai mulți câștigători are câte o înregistrare pentru fiecare dintre ei. De aceea înregistrările pot fi mai multe decât contractele.",
  },
  // Ask's ranking (F5, final table §3.3, §3.6, §3.7; kit §4): the ranked winners' chips, each a lead, never a signal.
  "firme-noi": {
    title: "Firme noi",
    text: "Furnizori noi: prima înregistrare a firmei cu instituția aleasă e în anul ales sau după. Prima dată: prima înregistrare în datele noastre, nu data înființării. Înmatriculate: anul din Registrul Comerțului (după o mutare de sediu, poate fi anul mutării; firmele străine nu au număr).",
  },
  "client-principal": {
    title: "Principalul lor client public",
    text: "Cel puțin jumătate din tot ce a câștigat firma în achiziții publice (toată arhiva, cel puțin 3 înregistrări) vine de la această instituție. Vânzările private nu se văd aici. E un punct de plecare, nu o abatere.",
  },
  "o-firma-ia-jumatate": {
    title: "O firmă ia peste jumătate",
    text: "Cea mai mare firmă are cel puțin jumătate din valoarea instituției în selecție, din cel puțin 3 înregistrări. Des la școli (alimente), utilități și acorduri-cadru; e un punct de plecare.",
  },
  // "Cine conduce?" (entity_card-2, F6c, final entity_card §3.9–§3.10).
  "indice-egalitate": {
    title: "La egalitate",
    text: "Riscul ia valori de la 0 la 100, deci egalitățile sunt rare. Când mai multe profiluri au același scor, le ordonăm după valoarea achizițiilor directe. Semnal statistic, nu dovadă.",
  },
  "ordinea-valorii": {
    title: "În ordinea valorii",
    text: "Cei de pe listă au același scor de risc. Îi ordonăm după valoarea achizițiilor directe din profil: locul în listă nu spune cine ar fi mai riscant.",
  },
  "diferenta-locul-doi": {
    title: "Diferența față de locul 2",
    text: "O parte din valoare vine din contracte câștigate cu alți câștigători, socotite la valoarea lor întreagă; același contract poate apărea și la locul 2. Valoarea e înregistrată, nu plătită.",
  },
  "cumparator-societate": {
    title: "Nume de societate sau asociație",
    text: "Cumpărător înregistrat în SEAP cu nume de societate sau asociație. Poate fi o companie a unei instituții, o asociație de dezvoltare a mai multor primării sau un cumpărător privat. Doar numele ne spune asta, nu o clasificare.",
  },
} as const satisfies Record<string, GlossaryEntry>;

export type GlossaryId = keyof typeof GLOSSARY;

/** The ideas of the beginner guide, in reading order. */
/** The terms the methodology's "Pe scurt" lane adds to its eight points (the guide's, until 5 Nov 2026). */
export const BRIEF_TERMS: readonly GlossaryId[] = ["contract-procedura", "valoare-inregistrata", "consortiu"];

export function glossaryEntry(id: GlossaryId): GlossaryEntry {
  return GLOSSARY[id];
}
