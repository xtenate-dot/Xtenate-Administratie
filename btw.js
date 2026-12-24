// btw.js — BTW-aangifte-overzicht per kwartaal (fase 4, indicatief).
//
// Dit vervangt geen echte aangifte. Zie de vaste waarschuwing bovenaan het
// scherm zelf (index.html, #p-btw) — die staat expliciet ook zichtbaar in de
// interface, niet alleen hier als commentaar.
//
// Privé-opnames en -stortingen tellen nooit mee, ongeacht wat er op zo'n
// boeking staat: btwRelevant() filtert op isInkomst()/isUitgave(), niet op
// de aan-/afwezigheid van btw_bedrag. Zo blijft een eventuele fout elders
// (een privé-boeking die per ongeluk toch een btw_bedrag zou dragen) hier
// zonder gevolg.

import { isInkomst, isUitgave, fmt, esc } from './helpers.js?v=20261224a';
import { state, BTW_INSTELLINGEN, saveBtwInstellingen, saveGrootboek, zetPeriodeVergrendeld, periodeLabel, korActief, btwVerlegdVan, uitAdministratie } from './storage.js?v=20261224a';
import { bevestig } from './dialoog.js?v=20261224a';
import { downloadModelPdf } from './pdf.js?v=20261224a';
import { korStatus, KOR_GRENS, korExtraRegel, korOpbouw, korKaartPlek } from './kor.js?v=20261224a';
import { lopendJaar } from './jaren.js?v=20261224a';

const el = id => document.getElementById(id);

let gekozenKwartaal = null; // 'JJJJ-Q#'; wordt bij de eerste render op "nu" gezet

function alleBoekingen() {
  return [...state.HIST_TX, ...state.TX];
}

/** 'JJJJ-Q#' voor een datum 'JJJJ-MM-DD'. */
function kwartaalVan(datum) {
  const jaar = datum.slice(0, 4);
  const maand = Number(datum.slice(5, 7));
  return `${jaar}-Q${Math.ceil(maand / 3)}`;
}

function kwartaalNu() {
  const nu = new Date();
  return `${nu.getFullYear()}-Q${Math.ceil((nu.getMonth() + 1) / 3)}`;
}

function kwartaalLabel(kwartaal) {
  const [jaar, q] = kwartaal.split('-Q');
  return `${q}e kwartaal ${jaar}`;
}

/** Eerste en laatste kalenderdag van een kwartaal, als 'JJJJ-MM-DD'. */
function kwartaalGrenzen(kwartaal) {
  const [jaarTekst, qTekst] = kwartaal.split('-Q');
  const jaar = Number(jaarTekst), q = Number(qTekst);
  const eersteMaand = (q - 1) * 3 + 1;
  const laatsteMaand = eersteMaand + 2;
  const laatsteDag = new Date(jaar, laatsteMaand, 0).getDate();
  const pad = n => String(n).padStart(2, '0');
  return {
    start: `${jaar}-${pad(eersteMaand)}-01`,
    eind: `${jaar}-${pad(laatsteMaand)}-${pad(laatsteDag)}`
  };
}

/** Alle kwartalen waarin minstens één boeking valt, plus altijd het huidige. */
function beschikbareKwartalen() {
  const set = new Set(alleBoekingen().map(t => kwartaalVan(t.datum)));
  set.add(kwartaalNu());
  return [...set].sort().reverse();
}

/**
 * Valt de omslagdatum binnen dit kwartaal? Dan is dit het overgangskwartaal:
 * boekingen van vóór en na de grens staan er dan allebei in, en die worden
 * bewust apart getoond — nooit als één gemengd totaal met alleen een
 * waarschuwing erbij.
 */
function isOvergangskwartaal(kwartaal) {
  const vanaf = BTW_INSTELLINGEN?.btwPlichtigVanaf;
  if (!vanaf) return false;
  const { start, eind } = kwartaalGrenzen(kwartaal);
  return vanaf >= start && vanaf <= eind;
}

/**
 * Nooit privé, ongeacht wat er verder op de boeking staat. Geëxporteerd zodat
 * export.js dezelfde functie rechtstreeks kan gebruiken voor de BTW-kolom in
 * het Excel-bestand — geen eigen, evenwijdige berekening daar.
 */
export function btwRelevant(t) {
  return isInkomst(t) || isUitgave(t);
}

function totalenVan(boekingen) {
  const afTeDragen = boekingen.filter(isInkomst)
    .reduce((s, t) => s + (Number(t.btw_bedrag) || 0), 0);
  const voorbelasting = boekingen.filter(isUitgave)
    .reduce((s, t) => s + (Number(t.btw_bedrag) || 0), 0);
  return { afTeDragen, voorbelasting, saldo: afTeDragen - voorbelasting };
}

function saldoTekst(saldo) {
  if (Math.abs(saldo) < 0.005) return 'Niets te betalen of te ontvangen.';
  return saldo > 0
    ? `Te betalen aan de Belastingdienst: ${fmt(saldo)}.`
    : `Te ontvangen van de Belastingdienst: ${fmt(Math.abs(saldo))}.`;
}

function totalenKaart(titel, boekingen) {
  const t = totalenVan(boekingen);
  return `
    <div class="card">
      ${titel ? `<div class="card-title">${titel}</div>` : ''}
      <div class="metrics">
        <div class="metric"><div class="lbl">Af te dragen (verkopen)</div><div class="val neg">${fmt(t.afTeDragen)}</div></div>
        <div class="metric"><div class="lbl">Voorbelasting (inkopen/kosten)</div><div class="val pos">${fmt(t.voorbelasting)}</div></div>
        <div class="metric"><div class="lbl">Saldo</div><div class="val ${t.saldo > 0 ? 'neg' : 'pos'}">${fmt(t.saldo)}</div></div>
      </div>
      <div class="muted" style="font-size:13px;margin-top:8px">${saldoTekst(t.saldo)} ${boekingen.length} boeking(en) meegeteld.</div>
    </div>`;
}

/** Beantwoordt in gewone taal: "moet ik btw afdragen?" (kleineondernemersregeling, grens op jaaromzet). */
function btwCheckKaart() {
  try {
    const jaar = lopendJaar();
    const k = korStatus(jaar);
    const vorigJaar = String(Number(jaar) - 1);
    const vorig = Number(vorigJaar) >= 2026 ? korStatus(vorigJaar) : null;
    const pct = Math.max(0, Math.min(100, Math.round(k.pct * 100)));
    const klasse = k.niveau === 'over' ? 'alert-error' : k.niveau === 'let-op' ? 'alert-warn' : 'alert-ok';
    const kop = k.niveau === 'over'
      ? `Je omzet in ${jaar} is boven de KOR-grens van ${fmt(KOR_GRENS)}`
      : k.niveau === 'let-op'
        ? k.voorOver ? `Let op: vóór retouren zit je boven de KOR-grens van ${fmt(KOR_GRENS)}` : `Nog geen btw af te dragen, maar de grens van ${fmt(KOR_GRENS)} komt in zicht`
        : `Nee, over ${jaar} hoef je (nu) geen btw af te dragen`;
    const uitleg = k.niveau === 'over'
      ? 'Zodra de omzet boven de grens komt, vervalt de kleineondernemersregeling en moet je btw rekenen en aangifte doen. Volgens de Belastingdienst geldt dat vanaf het moment van overschrijding. Neem snel contact op met de Belastingdienst of je boekhouder.'
      : k.niveau === 'let-op'
        ? `Op koers van het huidige tempo kom je uit op ongeveer ${fmt(k.prognose ?? k.omzet)} voor heel ${jaar}. Houd de omzet in de gaten voordat je grote verkopen doet.`
        : 'Zolang de omzet per kalenderjaar onder de grens blijft, val je onder de KOR: je rekent geen btw, draagt geen btw af en trekt ook geen voorbelasting af.';
    return `<div class="card" style="margin-bottom:var(--spacing-4)">
      <div class="card-title">Moet ik btw afdragen?</div>
      <div class="alert ${klasse}" style="margin-bottom:12px"><b>${esc(kop)}</b><div style="margin-top:4px;font-size:13px">${esc(uitleg)}</div></div>
      <div class="metrics">
        <div class="metric"><div class="lbl">Omzet ${esc(jaar)} na retouren</div><div class="val">${fmt(k.omzet)}</div></div>
        <div class="metric"><div class="lbl">Bruto vóór retouren</div><div class="val ${k.voorOver ? 'neg' : ''}">${fmt(k.omzetVoor)}</div></div>
        <div class="metric"><div class="lbl">Ruimte tot ${fmt(KOR_GRENS)}</div><div class="val ${k.ruimte < 0 ? 'neg' : 'pos'}">${fmt(k.ruimte)}</div></div>
        ${k.prognose !== null ? `<div class="metric"><div class="lbl">Prognose heel ${esc(jaar)}</div><div class="val ${k.prognose > KOR_GRENS ? 'neg' : ''}">${fmt(k.prognose)}</div></div>` : ''}
        ${vorig ? `<div class="metric"><div class="lbl">Omzet ${esc(vorigJaar)}</div><div class="val">${fmt(vorig.omzet)}</div></div>` : ''}
      </div>
      <div class="kor-meter-balk ${k.niveau === 'ok' ? '' : k.niveau}"><span style="width:${pct}%"></span></div>
      <div class="muted" style="font-size:12.5px">${pct}% van de grens. De meter telt wat klanten betaalden, dus Bol inclusief commissie. Welke omzet precies meetelt (bijvoorbeeld verkoop buiten Nederland, van bedrijfsmiddelen of retouren) stem je af met de Belastingdienst of je boekhouder.</div>
      ${korExtraRegel(k)}${korOpbouw(k, true)}
    </div>`;
  } catch (e) {
    console.warn('Btw-check kon niet worden berekend:', e);
    return '';
  }
}

// ─── Buitenland-btw: verlegd (rubriek 4a/4b) en voorbelasting (5b) ──────────
// Een zakelijke inkoop bij een buitenlandse leverancier zonder btw (advertenties, software):
// jij moet de btw zelf aangeven, in 4a (buiten de EU) of 4b (binnen de EU). Mag je die btw
// terugvragen, dan komt hij ook in 5b. Met de KOR mag dat niet: 5b blijft dan altijd 0.
// Dit raakt je winst en je boekingen niet; het is alleen wat je op het btw-overzicht ziet.

/** De verlegde btw van een lijst boekingen, per rubriek, met 5b volgens de KOR-instelling. */
export function verlegdVan(boekingen) {
  const rijen = boekingen.filter(isUitgave)
    .map(t => ({ t, v: btwVerlegdVan(t.id) })).filter(x => x.v)
    .sort((a, b) => a.t.datum.localeCompare(b.t.datum));
  const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
  const som = rub => {
    const l = rijen.filter(x => x.v.rubriek === rub);
    return { grondslag: r2(l.reduce((s, x) => s + (Number(x.t.bedrag) || 0), 0)), btw: r2(l.reduce((s, x) => s + (Number(x.v.bedrag) || 0), 0)), aantal: l.length };
  };
  const a4 = som('4a'), b4 = som('4b');
  const verschuldigd = r2(a4.btw + b4.btw);
  const kor = korActief();
  const voorbelasting5b = kor ? 0 : verschuldigd;
  return { rijen, a4, b4, verschuldigd, voorbelasting5b, saldo: r2(verschuldigd - voorbelasting5b), kor };
}

const INVOERRECHTEN_NAAM = 'Invoerrechten en inklaringskosten';
const invoerrechtenRekening = () => (state.GROOTBOEK || []).find(g => /invoerrecht/i.test(g.naam));

function buitenlandKaart(kwartaal) {
  const boekingen = alleBoekingen().filter(t => kwartaalVan(t.datum) === kwartaal);
  const m = verlegdVan(boekingen);
  const rij = x => `<tr><td>${esc(x.t.datum)}</td><td>${esc(x.t.naam || '')}</td><td>${esc(x.v.rubriek)}</td>
    <td style="text-align:right">${fmt(x.t.bedrag)}</td><td style="text-align:right">${fmt(x.v.bedrag)}</td></tr>`;
  const gb = invoerrechtenRekening();
  const korTekst = m.kor
    ? 'KOR actief: je trekt de btw niet af, dus rubriek 5b blijft € 0,00. De btw in 4a/4b moet je mogelijk wel aangeven en betalen (een incidentele aangifte).'
    : 'KOR niet actief: de verlegde btw tel je ook mee als voorbelasting (5b), dus er is per saldo niets te betalen.';
  return `<div class="card" style="margin-top:var(--spacing-4)">
    <div class="card-title">Buitenland: verlegde btw (4a/4b) en voorbelasting (5b) — ${esc(kwartaalLabel(kwartaal))}</div>
    <div class="metrics">
      <div class="metric"><div class="lbl">4a Buiten de EU · grondslag</div><div class="val">${fmt(m.a4.grondslag)}</div><div class="sub">btw ${fmt(m.a4.btw)}</div></div>
      <div class="metric"><div class="lbl">4b Binnen de EU · grondslag</div><div class="val">${fmt(m.b4.grondslag)}</div><div class="sub">btw ${fmt(m.b4.btw)}</div></div>
      <div class="metric"><div class="lbl">5b Voorbelasting</div><div class="val pos">${fmt(m.voorbelasting5b)}</div></div>
      <div class="metric"><div class="lbl">${m.saldo > 0 ? 'Op te geven en te betalen' : 'Saldo buitenland'}</div><div class="val ${m.saldo > 0 ? 'neg' : 'pos'}">${fmt(m.saldo)}</div></div>
    </div>
    ${m.rijen.length ? `<div class="table-wrap" style="margin-top:8px"><table class="tbl-compact"><thead><tr><th>Datum</th><th>Naam</th><th>Rubriek</th><th style="text-align:right">Bedrag</th><th style="text-align:right">Btw</th></tr></thead><tbody>${m.rijen.map(rij).join('')}</tbody></table></div>`
      : '<div class="muted" style="font-size:13px;margin-top:8px">Geen boekingen met verlegde btw in dit kwartaal. Kies bij het boeken van een uitgave “BTW verlegd / buitenland”.</div>'}
    <div class="muted" style="font-size:13px;margin-top:8px">${esc(korTekst)}</div>
    <label style="display:flex;gap:8px;align-items:center;margin-top:10px;font-size:14px"><input type="checkbox" ${m.kor ? 'checked' : ''} onchange="btwZetKor(this.checked)"> KOR actief (geen aftrek van voorbelasting)</label>
    <div class="muted" style="font-size:12.5px;margin-top:8px">Dit is indicatief. Of en hoe je btw moet aangeven (bijvoorbeeld bij advertenties of software uit het buitenland, of bij goederen uit de EU) en wanneer, bepaal je met de Belastingdienst of een boekhouder. Goederen van buitenlandse webwinkels hebben meestal al btw aan de kassa (IOSS) of bij de douane betaald; die horen hier meestal niet bij.</div>
    <div style="margin-top:10px;font-size:13px">${gb
      ? `Grootboekrekening voor invoerrechten: <strong>${esc(gb.nummer)} ${esc(gb.naam)}</strong>. Boek invoerrechten en inklaringskosten hierop met 0% btw.`
      : `<button class="btn btn-sm" type="button" onclick="btwVoegInvoerrechtenToe()">Grootboekrekening “${INVOERRECHTEN_NAAM}” toevoegen</button> <span class="muted">voor invoerrechten en inklaringskosten (0% btw)</span>`}</div>
  </div>`;
}

export function btwZetKor(aan) {
  saveBtwInstellingen({ korActief: !!aan });
  renderBtw();
}

/** Voegt de rekening toe (eerste vrije nummer vanaf 4295), alleen als je op de knop klikt. */
export function btwVoegInvoerrechtenToe() {
  if (invoerrechtenRekening()) { renderBtw(); return; }
  const bezet = new Set((state.GROOTBOEK || []).map(g => String(g.nummer)));
  const nummer = ['4295', '4296', '4297', '4298', '4299'].find(n => !bezet.has(n));
  if (!nummer) { window.alert('De nummers 4295 t/m 4299 zijn al in gebruik. Voeg de rekening zelf toe bij Grootboek.'); return; }
  state.GROOTBOEK.push({ nummer, naam: INVOERRECHTEN_NAAM });
  saveGrootboek();
  renderBtw();
}

/** Blokken voor de pdf: alleen als er verlegde btw in dit kwartaal is. */
function buitenlandBlokken(kwartaal) {
  const m = verlegdVan(alleBoekingen().filter(t => kwartaalVan(t.datum) === kwartaal));
  if (!m.rijen.length) return [];
  return [
    { type: 'kop', tekst: 'Buitenland: verlegde btw' },
    { type: 'regel', label: `Rubriek 4a, buiten de EU (grondslag ${fmt(m.a4.grondslag)})`, bedrag: m.a4.btw },
    { type: 'regel', label: `Rubriek 4b, binnen de EU (grondslag ${fmt(m.b4.grondslag)})`, bedrag: m.b4.btw },
    { type: 'regel', label: 'Rubriek 5b, voorbelasting', bedrag: m.voorbelasting5b, aftrek: true },
    { type: 'regel', label: 'Saldo buitenland', bedrag: m.saldo, totaal: true },
    { type: 'tekst', tekst: m.kor ? 'KOR actief: geen aftrek van voorbelasting, 5b is € 0,00.' : 'KOR niet actief: de verlegde btw is ook als voorbelasting meegeteld.' }
  ];
}

/** Kaart om het gekozen kwartaal of jaar op slot te zetten, plus een lijst van wat nu op slot zit. */
function periodeSlotKaart(kwartaal) {
  const lijst = state.VERGRENDELD || [];
  const jaar = kwartaal.slice(0, 4);
  const knop = (sleutel, aan) => `<button class="btn btn-sm" type="button" onclick="btwWisselSlot('${esc(sleutel)}')">${aan ? 'Ontgrendel' : 'Vergrendel'} ${esc(periodeLabel(sleutel))}</button>`;
  const kOp = lijst.includes(kwartaal), jOp = lijst.includes(jaar);
  const status = jOp ? `🔒 Het hele jaar ${esc(jaar)} is vergrendeld, dus ook dit kwartaal.`
    : kOp ? `🔒 ${esc(kwartaalLabel(kwartaal))} is vergrendeld.` : `${esc(kwartaalLabel(kwartaal))} is niet vergrendeld.`;
  const alle = lijst.length ? `<div class="muted" style="font-size:13px;margin-top:8px">Nu vergrendeld: ${lijst.map(k => `🔒 ${esc(periodeLabel(k))}`).join(' · ')}</div>` : '';
  return `<div class="card" style="margin-top:var(--spacing-4)">
    <div class="card-title">Periode op slot zetten</div>
    <div style="margin-bottom:8px">${status}</div>
    <div class="muted" style="font-size:13px;margin-bottom:10px">Zet een kwartaal of jaar op slot zodra de aangifte is ingediend. Boekingen in een vergrendelde periode kun je niet meer wijzigen, verwijderen of toevoegen. Een correctie boek je als nieuwe boeking in de huidige periode.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">${knop(kwartaal, kOp)}${knop(jaar, jOp)}</div>${alle}</div>`;
}

/** Vergrendelen of ontgrendelen van een kwartaal ("2026-Q1") of jaar ("2025"). Ontgrendelen vraagt een duidelijke bevestiging. */
export async function btwWisselSlot(sleutel) {
  const aan = !(state.VERGRENDELD || []).includes(sleutel);
  const naam = periodeLabel(sleutel);
  const ok = aan
    ? await bevestig({ titel: `${naam} vergrendelen?`, tekst: `Daarna kun je geen boekingen in ${esc(naam)} meer wijzigen, verwijderen of toevoegen. Je kunt de periode later weer ontgrendelen.`, knop: 'Vergrendelen' })
    : await bevestig({ titel: `${naam} ontgrendelen?`, tekst: `<b>Let op:</b> als de aangifte over ${esc(naam)} al is ingediend, veranderen de cijfers van die periode als je boekingen wijzigt. Een correctie in de huidige periode is veiliger. Ontgrendel alleen als het echt moet.`, knop: 'Ja, ontgrendelen', gevaar: true, typ: 'ONTGRENDEL' });
  if (!ok) return;
  zetPeriodeVergrendeld(sleutel, aan);
  renderBtw();
}

export function renderBtw() {
  const doel = el('btw-inhoud');
  if (!doel) return;

  if (!gekozenKwartaal) gekozenKwartaal = kwartaalNu();

  const kwartalen = beschikbareKwartalen();
  if (!kwartalen.includes(gekozenKwartaal)) gekozenKwartaal = kwartalen[0];
  const kiezer = el('btw-kwartaal');
  if (kiezer) {
    kiezer.innerHTML = kwartalen
      .map(q => `<option value="${q}"${q === gekozenKwartaal ? ' selected' : ''}>${kwartaalLabel(q)}</option>`)
      .join('');
  }

  const check = korKaartPlek('btw', lopendJaar(), btwCheckKaart);
  if (!BTW_INSTELLINGEN?.btwPlichtigVanaf) {
    doel.innerHTML = check + `<div class="card"><div class="muted">
      Er is nog geen BTW-plicht ingesteld. Stel eerst een omslagdatum in bij Beheer → BTW.
    </div></div>` + buitenlandKaart(gekozenKwartaal) + periodeSlotKaart(gekozenKwartaal);
    return;
  }

  const boekingenInKwartaal = alleBoekingen()
    .filter(t => kwartaalVan(t.datum) === gekozenKwartaal && btwRelevant(t));

  if (isOvergangskwartaal(gekozenKwartaal)) {
    const vanaf = BTW_INSTELLINGEN.btwPlichtigVanaf;
    const voor = boekingenInKwartaal.filter(t => t.datum < vanaf);
    const na = boekingenInKwartaal.filter(t => t.datum >= vanaf);
    doel.innerHTML = check + `
      <div class="alert alert-warn" style="margin-bottom:var(--spacing-4)">
        Dit is het overgangskwartaal: de BTW-plicht gaat in op ${vanaf}, middenin dit kwartaal.
        De boekingen van vóór en na die datum staan daarom hieronder apart, niet als één gemengd totaal.
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--spacing-4);align-items:start">
        <div class="card">
          <div class="card-title">Vóór ${vanaf} — buiten de BTW-plicht</div>
          <div class="muted" style="font-size:13px">
            ${voor.length} boeking(en). Geen BTW van toepassing, ongeacht wat er verder op deze
            boekingen staat.
          </div>
        </div>
        ${totalenKaart(`Vanaf ${vanaf} — onder de BTW-plicht`, na)}
      </div>` + buitenlandKaart(gekozenKwartaal) + periodeSlotKaart(gekozenKwartaal);
    return;
  }

  doel.innerHTML = check + totalenKaart(kwartaalLabel(gekozenKwartaal), boekingenInKwartaal) + buitenlandKaart(gekozenKwartaal) + periodeSlotKaart(gekozenKwartaal);
}

export function wisselBtwKwartaal() {
  const kiezer = el('btw-kwartaal');
  gekozenKwartaal = kiezer?.value || kwartaalNu();
  renderBtw();
}

/**
 * Het pdf-model voor het gekozen kwartaal — bouwt rechtstreeks voort op
 * btwRelevant(), isOvergangskwartaal() en totalenVan() hierboven, dezelfde
 * functies die renderBtw() ook gebruikt. Geen eigen, evenwijdige berekening:
 * wat hier in de pdf komt, komt uit exact dezelfde optelsom als het scherm
 * op dit moment toont. Voor het overgangskwartaal krijgt de pdf dezelfde
 * twee-aparte-blokken-indeling als het scherm, nooit één gemengd totaal.
 */
export function btwModel(kwartaal = gekozenKwartaal || kwartaalNu()) {
  const boekingenInKwartaal = alleBoekingen()
    .filter(t => kwartaalVan(t.datum) === kwartaal && btwRelevant(t));

  const voetTekst = `Opgesteld uit ${uitAdministratie()} op ${new Date().toLocaleDateString('nl-NL')}. ` +
    'Indicatief overzicht, geen vervanging van een echte BTW-aangifte. Internationale verkopen zijn hier niet in meegenomen; verlegde btw alleen voor ' +
    'boekingen die je daarvoor hebt aangemerkt. Raadpleeg een belastingadviseur voordat je aangifte doet.';

  if (isOvergangskwartaal(kwartaal)) {
    const vanaf = BTW_INSTELLINGEN.btwPlichtigVanaf;
    const voor = boekingenInKwartaal.filter(t => t.datum < vanaf);
    const na = boekingenInKwartaal.filter(t => t.datum >= vanaf);
    const t = totalenVan(na);
    return {
      titel: 'BTW-overzicht (indicatief)',
      ondertitel: `${kwartaalLabel(kwartaal)} — overgangskwartaal`,
      blokken: [
        { type: 'kop', tekst: `Vóór ${vanaf} — buiten de BTW-plicht` },
        { type: 'tekst', tekst: `${voor.length} boeking(en). Geen BTW van toepassing, ongeacht wat er verder op deze boekingen staat.` },

        { type: 'kop', tekst: `Vanaf ${vanaf} — onder de BTW-plicht` },
        { type: 'regel', label: 'Af te dragen (verkopen)', bedrag: t.afTeDragen },
        { type: 'regel', label: 'Voorbelasting (inkopen/kosten)', bedrag: t.voorbelasting, aftrek: true },
        { type: 'regel', label: 'Saldo', bedrag: t.saldo, totaal: true },
        { type: 'tekst', tekst: `${saldoTekst(t.saldo)} ${na.length} boeking(en) meegeteld.` },

        ...buitenlandBlokken(kwartaal), { type: 'voet', tekst: voetTekst }
      ]
    };
  }

  const t = totalenVan(boekingenInKwartaal);
  return {
    titel: 'BTW-overzicht (indicatief)',
    ondertitel: kwartaalLabel(kwartaal),
    blokken: [
      { type: 'kop', tekst: 'Totalen' },
      { type: 'regel', label: 'Af te dragen (verkopen)', bedrag: t.afTeDragen },
      { type: 'regel', label: 'Voorbelasting (inkopen/kosten)', bedrag: t.voorbelasting, aftrek: true },
      { type: 'regel', label: 'Saldo', bedrag: t.saldo, totaal: true },
      { type: 'tekst', tekst: `${saldoTekst(t.saldo)} ${boekingenInKwartaal.length} boeking(en) meegeteld.` },

      ...buitenlandBlokken(kwartaal), { type: 'voet', tekst: voetTekst }
    ]
  };
}

export function downloadBtwPdf() {
  const kwartaal = gekozenKwartaal || kwartaalNu();
  downloadModelPdf(btwModel(kwartaal), `btw-${kwartaal}.pdf`);
}
