// bankimport.js — Revolut-afschrift (CSV) inlezen en als voorstel tonen.
//
// Er wordt niets geboekt voordat je op "Importeer" klikt. Boekingen die al in
// de administratie staan (zelfde datum, bedrag en richting) worden herkend en
// niet nog eens voorgesteld. Grootboek en soort worden afgeleid uit eerdere
// boekingen met dezelfde naam; wat onbekend is kies je zelf.

import { state, saveTxData, jaarIsVergrendeld, blokkeerVergrendeld } from './storage.js?v=20270101c';
import { isTxJaar, jaarVan, EERSTE_TX_JAAR, vandaagIso } from './jaren.js?v=20270101c';
import { esc, fmt } from './helpers.js?v=20270101c';
import { addToPendingQueue } from './supabase-client-v2.js?v=20270101c';
import { maakHerstelpunt } from './herstelpunt.js?v=20270101c';
import { facturenVan, isOpenstaand, koppelBetaling, vindFactuur, restBedrag, isDeelsBetaald } from './facturen.js?v=20270101c';
import { vindRelatie, relatieNummer } from './relaties.js?v=20270101c';
import { telInbox, haalInboxOp, zetInboxStatus } from './bankinbox.js?v=20270101c';

import { zorgVoorAi } from './ai.js?v=20270101c';
import { genereerBankVoorstellen } from './aibank.js?v=20270101c';
import { zetBtwVerlegd, btwVerlegdVan } from './storage.js?v=20270101c';
const REK = '1010';          // dagboek "Bank" (rekening 1010)
const el = id => document.getElementById(id);
let nurOpen = false;        // toon alleen regels die nog niet in de administratie staan
let voorstel = null;         // { bestand, rijen, ontbreekt, overgeslagen }
let melding = '';
let inboxAantal = null;     // aantal nieuwe regels in de inbox (null = onbekend)
let inboxGelezen = 0;       // tijdstip van de laatste telling
let inboxKaart = new Map(); // voorstelsleutel -> id van de inboxregel (alleen als het voorstel uit de inbox komt)
let inBehandeling = [];   // bankregels die de bank nog niet definitief heeft geboekt (alleen tonen, niet boeken)

// ----------------------------------------------------------------- inlezen

/** Eenvoudige CSV-lezer met aanhalingstekens en komma's in velden. */
export function leesCsv(tekst) {
  const rijen = []; let rij = [], veld = '', inQ = false;
  for (let i = 0; i < tekst.length; i++) {
    const c = tekst[i];
    if (inQ) {
      if (c === '"') { if (tekst[i + 1] === '"') { veld += '"'; i++; } else inQ = false; }
      else veld += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { rij.push(veld); veld = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && tekst[i + 1] === '\n') i++;
      rij.push(veld); veld = '';
      if (rij.length > 1 || rij[0] !== '') rijen.push(rij);
      rij = [];
    } else veld += c;
  }
  if (veld !== '' || rij.length) { rij.push(veld); rijen.push(rij); }
  return rijen;
}

const tel = x => { const n = Number(String(x).replace(',', '.')); return Number.isFinite(n) ? n : NaN; };

/** Zet Revolut-regels om naar neutrale rijen. Gooit een fout als het geen Revolut-bestand lijkt. */
export function leesRevolut(tekst) {
  const r = leesCsv(tekst.replace(/^﻿/, ''));
  if (!r.length) throw new Error('Het bestand is leeg.');
  const kop = r[0].map(x => x.trim());
  const nodig = ['Date started (UTC)', 'Type', 'State', 'Description', 'Total amount'];
  const ontbreekt = nodig.filter(n => !kop.includes(n));
  if (ontbreekt.length) throw new Error('Dit lijkt geen Revolut-afschrift (CSV). Ontbrekende kolommen: ' + ontbreekt.join(', '));
  const k = n => kop.indexOf(n);
  const rijen = [], overgeslagen = [];
  for (const v of r.slice(1)) {
    if (v.length < kop.length - 3) continue;
    const g = n => (v[k(n)] || '').trim();
    const o = {
      id: g('ID'), datum: g('Date started (UTC)').slice(0, 10), soort: g('Type'), status: g('State'),
      omschrijving: g('Description'), referentie: g('Reference'),
      totaal: tel(g('Total amount')), saldo: tel(g('Balance')), begunstigde: g('Beneficiary name')
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.datum) || !Number.isFinite(o.totaal)) { overgeslagen.push({ ...o, reden: 'onleesbaar' }); continue; }
    if (o.status !== 'COMPLETED') { overgeslagen.push({ ...o, reden: 'niet afgerond (' + o.status + ')' }); continue; }
    rijen.push(o);
  }
  return { rijen, overgeslagen };
}

// ------------------------------------------------------------ voorstel maken

const sleutel = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const richtingPlus = t => t.type === 'inkomst' || t.type === 'prive_storting';
const eigen = t => `${t.datum}|${Math.round(t.bedrag * 100)}|${richtingPlus(t) ? '+' : '-'}`;

/** Alle eerdere boekingen op deze rekening met een naam, oud naar nieuw. */
function geleerd() {
  const alle = [...state.HIST_TX, ...state.TX].filter(t => t.rek === REK && t.naam && t.gb
    && !state.GROOTBOEK.find(g => String(g.nummer) === String(t.gb))?.gearchiveerd);
  alle.sort((a, b) => String(a.datum).localeCompare(String(b.datum)));
  return alle.map(t => ({ verlegd: btwVerlegdVan(t.id)?.rubriek || '', sleutel: sleutel(t.naam), eerste: sleutel(String(t.naam).split(/[\s*]/)[0]), naam: t.naam, gb: String(t.gb), type: t.type, plus: richtingPlus(t) }));
}

/**
 * Zoekt een eerdere boeking met dezelfde naam. Alleen boekingen in dezelfde
 * richting (bij of af) tellen mee, en de beste overeenkomst wint: eerst
 * dezelfde naam, dan een naam die erin zit, dan hetzelfde eerste woord. Bij
 * gelijke overeenkomst de nieuwste.
 */
function zoekGeleerd(lijst, naam, plus) {
  const s = sleutel(naam);
  if (!s) return null;
  const eerste = sleutel(String(naam).split(/[\s*]/)[0]);
  const passend = lijst.filter(x => x.plus === plus);
  const trap = [
    x => x.sleutel === s,
    x => x.sleutel.length >= 5 && s.length >= 5 && (x.sleutel.includes(s) || s.includes(x.sleutel)),
    x => eerste.length >= 5 && x.eerste === eerste
  ];
  for (const ok of trap) {
    const raak = passend.filter(ok);
    if (raak.length) return raak[raak.length - 1];
  }
  return null;
}

/** Naam van de tegenpartij uit een Revolut-regel. */
function tegenpartij(o) {
  const d = o.omschrijving;
  if (/^To /i.test(d)) return d.replace(/^To /i, '');
  if (/^Money added from /i.test(d)) return d.replace(/^Money added from /i, '');
  if (/^From /i.test(d)) return d.replace(/^From /i, '');
  return d;
}

/** Je eigen herkenningsregels (bijvoorbeeld privé-stortingen op naam) staan in je account, niet in de code. */
const eigenRegels = () => (state.EIGEN?.bankRegels || []).map(r => {
  const patroon = new RegExp(r.patroon, 'i');
  return { test: o => patroon.test(o.omschrijving) && (!r.alleenBij || o.totaal > 0), naam: r.naam, gb: r.gb, type: r.type };
});

const vasteRegels = () => [
  { test: o => o.soort === 'FEE', naam: 'Revolutkosten', gb: '4350', type: 'uitgave' },
  { test: o => /→ Xtenate spaar/i.test(o.omschrijving), naam: 'Spaarrekening', gb: '1015', type: 'uitgave' },
  ...eigenRegels(),
  { test: o => /bolcom/i.test(o.omschrijving) && o.totaal > 0, naam: 'Bol.com', gb: '8010', type: 'inkomst' },
  { test: o => /online payment stichting/i.test(o.omschrijving) && o.totaal > 0, naam: 'Online Payment Stichting', gb: '8000', type: 'inkomst' },
  { test: o => /derdengelden hnvi/i.test(o.omschrijving) && o.totaal < 0, naam: 'HNVI', gb: '7010', type: 'uitgave' },
  { test: o => /aliexpress|alipay/i.test(o.omschrijving) && o.totaal < 0, naam: 'Aliexpress', gb: '7000', type: 'uitgave' }
];

const dagenVerschil = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 86400000);

/** Zoekt twee tot zes boekingen die samen precies het bankbedrag zijn; liefst met dezelfde naam. Anders null. */
function zoekSplitsing(rij, kandidaten) {
  const doel = Math.round(rij.bedrag * 100);
  const sl = sleutel(rij.naam);
  const eerstOpNaam = kandidaten.filter(t => sl && sleutel(t.naam) && (sleutel(t.naam).includes(sl) || sl.includes(sleutel(t.naam))));
  for (const pool of [eerstOpNaam, kandidaten]) {
    if (pool.length < 2 || pool.length > 14) continue;
    const bedragen = pool.map(t => Math.round(t.bedrag * 100));
    let gevonden = null;
    const zoek = (start, som, gekozen) => {
      if (gevonden) return;
      if (som === doel && gekozen.length >= 2) { gevonden = gekozen.slice(); return; }
      if (som >= doel || gekozen.length >= 6) return;
      for (let i = start; i < pool.length; i++) { gekozen.push(i); zoek(i + 1, som + bedragen[i], gekozen); gekozen.pop(); if (gevonden) return; }
    };
    zoek(0, 0, []);
    if (gevonden) return gevonden.map(i => pool[i]);
  }
  return null;
}

export function maakVoorstel(uit, bestaand = [...state.TX, ...state.HIST_TX], bestandsnaam = '') {
  const kaart = geleerd();
  const eerder = new Map();
  for (const t of bestaand.filter(t => t.rek === REK)) {
    const s = eigen(t); eerder.set(s, (eerder.get(s) || []).concat(t));
  }
  const rijen = [];
  const regels = vasteRegels();
  for (const o of uit.rijen) {
    const vast = regels.find(r => r.test(o));
    const naamBron = tegenpartij(o);
    const leer = vast ? null : zoekGeleerd(kaart, naamBron, o.totaal > 0);
    const naam = vast ? vast.naam : (leer ? leer.naam : naamBron);
    let gb = vast ? vast.gb : (leer ? leer.gb : '');
    let type = vast ? vast.type : (leer ? leer.type : (o.totaal > 0 ? 'inkomst' : 'uitgave'));
    const rij = {
      sleutel: o.id, datum: o.datum, bedrag: Math.round(Math.abs(o.totaal) * 100) / 100,
      naam, omschr: o.referentie.slice(0, 80), type, gb, rek: REK,
      herkomst: vast ? 'vaste regel' : leer ? 'eerder zo geboekt' : 'onbekend', staatAl: false, kies: true,
      verlegd: leer && type === 'uitgave' ? leer.verlegd : ''   // eerder als verlegde btw (4a/4b) geboekt? Dan nu ook
    };
    // De database accepteert geen boeking van €0 (boekingen_bedrag_check): zo'n regel is er niets te boeken en wordt gewoon als afgehandeld getoond.
    if (rij.bedrag === 0) { rij.staatAl = true; rij.kies = false; rij.nul = true; rijen.push(rij); continue; }
    const s = eigen(rij);
    const lijst = eerder.get(s);
    if (lijst && lijst.length) { lijst.pop(); rij.staatAl = true; rij.kies = false; }
    rijen.push(rij);
  }
  // Eén bankbetaling die in de administratie is gesplitst (bijvoorbeeld Makro: inkoop + kosten + privé):
  // de boekingen samen zijn gelijk aan het bankbedrag. Dan staat die betaling er al en boeken we niets dubbel.
  for (const rij of rijen.filter(r => !r.staatAl)) {
    const rest = [...eerder.values()].flat().filter(t => richtingPlus(t) === richtingPlus(rij) && Math.abs(dagenVerschil(t.datum, rij.datum)) <= 3);
    const deel = zoekSplitsing(rij, rest);
    if (!deel) continue;
    for (const t of deel) { for (const l of eerder.values()) { const k = l.indexOf(t); if (k >= 0) l.splice(k, 1); } }
    rij.staatAl = true; rij.kies = false; rij.gesplitst = deel.length;
  }
  // Wat in de app staat maar niet in het bestand, binnen dezelfde periode
  const data = uit.rijen.map(r => r.datum).sort();
  const van = uit.van || data[0], tot = uit.tot || data[data.length - 1];
  const ontbreekt = van ? [...eerder.values()].flat().filter(t => t.datum >= van && t.datum <= tot) : [];
  return { bestand: bestandsnaam, rijen, ontbreekt, overgeslagen: uit.overgeslagen, van, tot };
}

// ----------------------------------------------------------------------- UI

/** Zet transacties die de bank-koppeling heeft opgehaald om in hetzelfde voorstel als een CSV-afschrift. */
export function laadVoorstelUitBank(transacties, label = 'Bank (automatisch)', wachtend = [], bereik = {}) {
  inBehandeling = wachtend;
  inboxKaart = new Map();
  const rijen = transacties.map(t => {
    const naam = String(t.naam || '').trim();
    const tekst = naam || String(t.omschr || '').trim() || 'Onbekend';
    const fee = /fee|kosten|abonnement.*revolut|revolut.*abonnement/i.test(tekst) && /revolut/i.test(tekst);
    return {
      id: 'api:' + t.id, datum: t.datum, soort: fee ? 'FEE' : 'CARD_PAYMENT', status: 'COMPLETED',
      omschrijving: (t.totaal < 0 ? 'To ' : 'From ') + tekst, referentie: String(t.omschr || ''),
      totaal: Number(t.totaal), saldo: NaN, begunstigde: naam
    };
  }).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.datum) && Number.isFinite(r.totaal));
  voorstel = maakVoorstel({ rijen, overgeslagen: [], van: bereik.van, tot: bereik.tot }, undefined, label);
  melding = bereik.opmerking || '';
  renderBankimport();
  const d0 = document.getElementById('bank-verwerken'); if (d0) d0.open = true;
}


/** Telt de inbox (hooguit eens per minuut) en tekent opnieuw als het aantal veranderd is. */
export async function ververseInbox(forceer = false) {
  if (!(state.BANK_KOPPELINGEN || []).length) return;
  if (!forceer && Date.now() - inboxGelezen < 60000) return;
  inboxGelezen = Date.now();
  const n = await telInbox();
  if (n !== inboxAantal) { inboxAantal = n; renderBankimport(); }
}

/** Zet de regels uit de inbox in het voorstel; boeken gebeurt pas bij "Importeer". */
export async function laadInboxVoorstel() {
  try {
    const rijen = await haalInboxOp();
    if (!rijen.length) { melding = 'De inbox is leeg.'; inboxAantal = 0; renderBankimport(); return; }
    const t = rijen.map(r => ({
      id: r.entry_reference, datum: r.datum, naam: r.naam, omschr: r.omschr,
      totaal: (r.richting === 'uitgave' ? -1 : 1) * Number(r.bedrag)
    }));
    laadVoorstelUitBank(t, 'Inbox (ochtendronde)', [], { opmerking: `Inbox: ${rijen.length} regels die de ochtendronde heeft opgehaald.` });
    inboxKaart = new Map(rijen.map(r => ['api:' + r.entry_reference, r.id]));
  } catch {
    melding = 'De inbox kon niet gelezen worden. Probeer het later opnieuw.';
    renderBankimport();
  }
}

// ------------------------------------------------------------ periodekeuze

const PERIODES = [
  ['recent', 'Laatste 45 dagen'], ['week', 'Deze week'], ['vorigeWeek', 'Vorige week'],
  ['maand', 'Deze maand'], ['vorigeMaand', 'Vorige maand'], ['kwartaal', 'Dit kwartaal'],
  ['vorigKwartaal', 'Vorig kwartaal'], ['jaar', 'Dit jaar'], ['vorigJaar', 'Vorig jaar'], ['eigen', 'Eigen periode…']
];
let periodeSoort = 'recent', eigenVan = '', eigenTot = '';

const isoDatum = d => d.toISOString().slice(0, 10);
const dag = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return isoDatum(d); };

/** Begin- en einddatum (inclusief) van de gekozen periode; einde nooit na vandaag. */
export function periodeBereik(soort = periodeSoort) {
  const nu = vandaagIso();
  const j = Number(nu.slice(0, 4)), m = Number(nu.slice(5, 7));
  const maandStart = (jj, mm) => `${jj}-${String(mm).padStart(2, '0')}-01`;
  const maandEinde = (jj, mm) => isoDatum(new Date(Date.UTC(jj, mm, 0, 12)));
  let van = null, tot = null;
  if (soort === 'week' || soort === 'vorigeWeek') {
    const wd = (new Date(nu + 'T12:00:00Z').getUTCDay() + 6) % 7;      // maandag = 0
    van = dag(nu, -wd - (soort === 'vorigeWeek' ? 7 : 0)); tot = dag(van, 6);
  } else if (soort === 'maand') { van = maandStart(j, m); tot = maandEinde(j, m); }
  else if (soort === 'vorigeMaand') { const pj = m === 1 ? j - 1 : j, pm = m === 1 ? 12 : m - 1; van = maandStart(pj, pm); tot = maandEinde(pj, pm); }
  else if (soort === 'kwartaal' || soort === 'vorigKwartaal') {
    let q = Math.floor((m - 1) / 3), jj = j;
    if (soort === 'vorigKwartaal') { q -= 1; if (q < 0) { q = 3; jj -= 1; } }
    van = maandStart(jj, q * 3 + 1); tot = maandEinde(jj, q * 3 + 3);
  } else if (soort === 'jaar') { van = `${j}-01-01`; tot = `${j}-12-31`; }
  else if (soort === 'vorigJaar') { van = `${j - 1}-01-01`; tot = `${j - 1}-12-31`; }
  else if (soort === 'eigen') { van = eigenVan || null; tot = eigenTot || null; }
  if (tot && tot > nu) tot = nu;
  return { soort, van, tot };
}

export function zetPeriode(soort) { periodeSoort = soort; renderBankimport(); }
export function zetEigenPeriode(veld, waarde) { if (veld === 'van') eigenVan = waarde; else eigenTot = waarde; }

/** Klapt het blok "Bank verwerken" op de Bank-pagina open en scrolt ernaartoe. */
export function openBankVerwerken() {
  const d = document.getElementById('bank-verwerken');
  if (!d) return;
  d.open = true;
  renderBankimport();
  d.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
window.openBankVerwerken = openBankVerwerken;
window.zetPeriode = zetPeriode;
window.laadInboxVoorstel = laadInboxVoorstel;
window.zetEigenPeriode = zetEigenPeriode;

export function kiesRevolutBestand() {
  const veld = el('bankimport-bestand');
  if (veld) { veld.value = ''; veld.click(); }
}

export async function leesRevolutBestand(event) {
  const f = event.target.files && event.target.files[0];
  if (!f) return;
  try {
    const uit = leesRevolut(await f.text());
    inboxKaart = new Map();
    voorstel = maakVoorstel(uit, undefined, f.name);
    melding = '';
  } catch (e) { voorstel = null; melding = '❌ ' + e.message; }
  renderBankimport();
}


// ------------------------------------------------- facturen koppelen aan bankregels

/** Welke soort factuur hoort bij deze regel? Ontvangst → verkoopfactuur, betaling → inkoopfactuur. */
const factuurSoortVan = r => r.type === 'inkomst' ? 'debiteur' : r.type === 'uitgave' ? 'crediteur' : null;

const woordenVan = t => new Set(String(t || '').toLowerCase().split(/[^a-z0-9à-ÿ]+/).filter(w => w.length >= 3));

/** Open facturen die bij deze regel passen, met een score: bedrag gelijk, factuurnummer of naam in de omschrijving. */
function factuurKandidaten(r) {
  const soort = factuurSoortVan(r);
  if (!soort) return [];
  const bron = woordenVan(r.naam + ' ' + r.omschr);
  const tekst = (r.naam + ' ' + r.omschr).toLowerCase();
  return facturenVan(soort).filter(f => isOpenstaand(f)).map(f => {
    let score = 0;
    const bedragGelijk = Math.abs(restBedrag(f) - r.bedrag) < 0.005;
    if (bedragGelijk) score += 3;
    if (f.factuurnummer && tekst.includes(f.factuurnummer.toLowerCase())) score += 4;
    const naamWoorden = woordenVan(f.relatie);
    if ([...naamWoorden].some(w => bron.has(w))) score += 2;
    return { f, score, bedragGelijk };
  }).sort((a, b) => b.score - a.score || (a.f.vervaldatum || '').localeCompare(b.f.vervaldatum || ''));
}

/** Zet een voorstel voor elke regel zonder keuze: alleen als precies één factuur duidelijk past (bedrag + naam of nummer). */
function stelFacturenVoor() {
  if (!voorstel) return;
  const gebruikt = new Set(voorstel.rijen.filter(r => r.factuurId).map(r => r.factuurId));
  for (const r of voorstel.rijen) {
    if (r.staatAl || r.factuurId !== undefined) continue;
    r.factuurId = '';
    const k = factuurKandidaten(r).filter(x => !gebruikt.has(x.f.id));
    const sterk = k.filter(x => x.score >= 5 || (x.bedragGelijk && x.score >= 3 && k.filter(y => y.bedragGelijk).length === 1));
    if (sterk.length === 1 || (sterk.length > 1 && sterk[0].score > sterk[1].score)) {
      r.factuurId = sterk[0].f.id; r.factuurVoorstel = true; gebruikt.add(sterk[0].f.id);
      if (!r.gb && sterk[0].f.gb) r.gb = sterk[0].f.gb;
    }
  }
}

const factuurLabel = f => {
  const rel = f.relatieId ? vindRelatie(f.relatieId) : null;
  const nr = rel ? relatieNummer(rel, f.soort) : null;
  return `${nr ? nr + ' · ' : ''}${f.relatie || '(geen relatie)'}${f.factuurnummer ? ' · ' + f.factuurnummer : ''} · ${isDeelsBetaald(f) ? `rest ${fmt(restBedrag(f))} van ${fmt(f.bedrag)}` : fmt(f.bedrag)}`;
};

/** Keuzelijst met open facturen voor één regel; het voorstel staat bovenaan. */
function factuurKeuze(r, i) {
  const soort = factuurSoortVan(r);
  if (!soort) return '<span class="muted">—</span>';
  const k = factuurKandidaten(r);
  if (!k.length && !r.factuurId) return '<span class="muted" style="font-size:13px">geen open facturen</span>';
  return `<select onchange="zetBankimportKeuze(${i},'factuur',this.value)" style="font-size:13px;max-width:230px">
      <option value="">— geen factuur —</option>
      ${k.map(x => `<option value="${esc(x.f.id)}"${x.f.id === r.factuurId ? ' selected' : ''}>${x.bedragGelijk ? '✓ ' : ''}${esc(factuurLabel(x.f))}</option>`).join('')}
    </select>${r.factuurVoorstel && r.factuurId ? '<div class="muted" style="font-size:12px">voorstel op bedrag en naam</div>' : ''}`;
}

export function zetBankimportKeuze(i, veld, waarde) {
  const r = voorstel && voorstel.rijen[i];
  if (!r) return;
  if (veld === 'kies') r.kies = !!waarde;
  if (veld === 'gb') {
    r.gb = waarde;
    if (waarde === '600') r.type = 'prive_storting';
    else if (waarde === '601') r.type = 'prive_opname';
    else if (r.type === 'prive_storting' || r.type === 'prive_opname') r.type = r.type === 'prive_storting' ? 'inkomst' : 'uitgave';
  }
  if (veld === 'type') { r.type = waarde; r.factuurId = undefined; r.factuurVoorstel = false; if (waarde !== 'uitgave') r.verlegd = ''; }
  if (veld === 'verlegd') r.verlegd = waarde === '4a' || waarde === '4b' ? waarde : '';
  if (veld === 'factuur') {
    r.factuurId = waarde; r.factuurVoorstel = false;
    const f = waarde && vindFactuur(waarde);
    if (f && !r.gb && f.gb) r.gb = f.gb;
  }
  renderBankimport();
}

export function zetBankimportFilter(w) { nurOpen = w === 'open'; renderBankimport(); }

export function selecteerAlleBankimport(aan) {
  if (!voorstel) return;
  for (const r of voorstel.rijen) if (!r.staatAl) r.kies = !!aan;
  renderBankimport();
}

/** Haalt alle aangevinkte regels in één keer uit het voorstel (er wordt niets geboekt of verwijderd uit de administratie). */
export function verwijderGeselecteerdeBankimport() {
  if (!voorstel) return;
  const weg = voorstel.rijen.filter(r => !r.staatAl && r.kies);
  if (!weg.length) return;
  if (!window.confirm(`${weg.length} regels uit dit voorstel halen? Ze worden niet geboekt. Er verandert niets in je administratie.`)) return;
  const inboxIds = weg.map(r => inboxKaart.get(r.sleutel)).filter(Boolean);
  voorstel.rijen = voorstel.rijen.filter(r => !weg.includes(r));
  if (inboxIds.length) zetInboxStatus(inboxIds, 'genegeerd').then(() => { inboxAantal = null; inboxGelezen = 0; });
  renderBankimport();
}

/** Haalt een regel helemaal uit het voorstel (bijvoorbeeld een dubbele of een storno). */
export function verwijderBankimportRegel(i) {
  if (!voorstel || !voorstel.rijen[i]) return;
  const weg = voorstel.rijen.splice(i, 1)[0];
  const inboxId = weg && inboxKaart.get(weg.sleutel);
  if (inboxId) { zetInboxStatus([inboxId], 'genegeerd').then(() => { inboxAantal = null; inboxGelezen = 0; }); }
  renderBankimport();
}

let aiBezig = '';

/** Rijen van het voorstel dat nu op het scherm staat (voor tests en controles). */
export function bankVoorstelRijen() { return voorstel ? voorstel.rijen : []; }

/** Kleine regel onder de naam: wat AI voorstelde en wat de app heeft toegepast. */
function aiRegelInfo(r) {
  if (!r.ai) return '';
  const delen = [...r.ai.toegepast.map(t => `✨ ${esc(t)}`), ...r.ai.notities.map(n => `⚠️ ${esc(n)}`)];
  if (!delen.length && !r.ai.toelichting) return '';
  return `<div style="font-size:12px;margin-top:2px">${delen.join(' · ')}${r.ai.toelichting ? `<span class="muted"> ${delen.length ? '· ' : ''}${esc(r.ai.toelichting)}</span>` : ''}${r.ai.zekerheid === 'laag' ? ' <span class="muted">(AI is onzeker)</span>' : ''}</div>`;
}

/** Past de gecontroleerde AI-voorstellen toe op de regels van het voorstel. Alleen lege velden worden gevuld. */
export function pasAiVoorstellenToe(rijen, voorstellen) {
  let aantal = 0;
  const gebruikteFacturen = new Set(rijen.filter(r => r.factuurId).map(r => r.factuurId));
  for (const [i, v] of Object.entries(voorstellen)) {
    const r = rijen[Number(i)];
    if (!r || r.staatAl) continue;
    const toegepast = [];
    if (v.gb && !r.gb) { r.gb = v.gb; toegepast.push(`grootboek ${v.gb}`); }
    if (v.naam && r.herkomst === 'onbekend') { r.naam = v.naam; toegepast.push('naam'); }
    if (v.relatieId && !r.relatieId) { r.relatieId = v.relatieId; toegepast.push('relatie'); }
    if (v.verlegd && r.type === 'uitgave' && !r.verlegd) { r.verlegd = v.verlegd; toegepast.push(`btw verlegd ${v.verlegd}`); }
    if (v.factuurId && !r.factuurId && !gebruikteFacturen.has(v.factuurId)) {
      r.factuurId = v.factuurId; r.factuurVoorstel = true; gebruikteFacturen.add(v.factuurId); toegepast.push('factuur gekoppeld');
    }
    r.ai = { toegepast, notities: v.notities || [], toelichting: v.toelichting || '', zekerheid: v.zekerheid };
    if (toegepast.length) aantal++;
  }
  return aantal;
}

/** Knop "AI-voorstellen genereren": groepen van 40 regels naar Haiku, daarna controleren en toepassen. */
export async function bankAiVoorstellen() {
  const mijn = voorstel;
  if (!mijn || aiBezig) return;
  const gekozen = mijn.rijen.map((r, i) => ({ r, i })).filter(({ r }) => !r.staatAl && r.herkomst !== 'vaste regel');
  if (!gekozen.length) { melding = 'Geen regels voor AI: alles is al herkend of staat al in de administratie.'; renderBankimport(); return; }
  if (!(await zorgVoorAi('bank'))) return;
  const items = gekozen.map(({ r, i }) => ({
    i, rij: r,
    kandidaten: factuurKandidaten(r).filter(x => x.score > 0).slice(0, 3).map(x => ({ id: x.f.id, relatie: x.f.relatie || '', nummer: x.f.factuurnummer || '', rest: restBedrag(x.f) }))
  }));
  aiBezig = '✨ AI start…'; melding = ''; renderBankimport();
  try {
    const { voorstellen } = await genereerBankVoorstellen(items, t => { aiBezig = t; renderBankimport(); });
    if (voorstel !== mijn) return;   // ondertussen een ander afschrift of al geïmporteerd
    const n = pasAiVoorstellenToe(mijn.rijen, voorstellen);
    melding = `✨ AI deed voorstellen voor ${Object.keys(voorstellen).length} regels; ${n} regels zijn aangevuld. Controleer ze en kies Importeer.`;
  } catch (e) {
    melding = `❌ ${e.message || 'AI-voorstellen mislukten'}`;
  } finally { aiBezig = ''; renderBankimport(); }
}
window.bankAiVoorstellen = bankAiVoorstellen;

export function importeerRevolut() {
  if (!voorstel) return;
  const teDoen = voorstel.rijen.filter(r => r.kies && !r.staatAl);
  const zonderGb = teDoen.filter(r => !r.gb);
  if (zonderGb.length) { melding = `❌ ${zonderGb.length} regels hebben nog geen grootboekrekening. Kies er een of haal het vinkje weg.`; renderBankimport(); return; }
  const buitenJaar = teDoen.filter(r => !isTxJaar(jaarVan(r.datum)));
  if (buitenJaar.length) { melding = `❌ ${buitenJaar.length} regels zijn van vóór ${EERSTE_TX_JAAR}. Oudere jaren importeer je via de Excel-import.`; renderBankimport(); return; }
  if (!teDoen.length) {
    const al = voorstel.rijen.filter(r => r.staatAl && inboxKaart.has(r.sleutel)).map(r => inboxKaart.get(r.sleutel));
    if (al.length) { zetInboxStatus(al, 'omgezet').then(() => { inboxAantal = null; inboxGelezen = 0; ververseInbox(true); }); }
    melding = 'Er is niets nieuws om te importeren.' + (al.length ? ` ${al.length} regels uit de inbox stonden al in de administratie en zijn afgehandeld.` : '');
    renderBankimport(); return;
  }
  const jarenTekst = [...new Set(teDoen.map(r => jaarVan(r.datum)))].sort().join(' en ');
  if (blokkeerVergrendeld(teDoen.map(r => r.datum), 'importeren')) return;   // haal de regels uit de vergrendelde periode weg, of ontgrendel die eerst
  if (!window.confirm(`${teDoen.length} boekingen toevoegen aan ${jarenTekst}?`)) return;

  maakHerstelpunt('vóór Revolut-import');
  let gekoppeld = 0, deels = 0, verschil = 0;
  for (const r of teDoen) {
    const tx = { id: state.nxtTx++, datum: r.datum, bedrag: r.bedrag, naam: r.naam, omschr: r.omschr, type: r.type, rek: r.rek, gb: r.gb, bron: 'handmatig' };
    const fac = r.factuurId ? vindFactuur(r.factuurId) : null;
    if (fac && fac.relatieId) tx.relatieId = fac.relatieId;
    else if (r.relatieId) tx.relatieId = r.relatieId;
    state.TX.push(tx);
    addToPendingQueue(tx, 'create', false);
    if (r.verlegd && r.type === 'uitgave') zetBtwVerlegd(tx.id, { rubriek: r.verlegd, pct: 21 }, tx.bedrag);
    if (fac) { const k = koppelBetaling(fac.id, tx.id, null, { autoAfronden: true }); if (k.ok) { gekoppeld++; if (!k.volledig) deels++; if (k.afgerond) verschil += k.afgerond; } }
  }
  saveTxData();
  // Regels uit de inbox die nu geboekt zijn (of er al stonden) tellen niet meer mee.
  const klaar = voorstel.rijen.filter(r => inboxKaart.has(r.sleutel) && (r.staatAl || r.kies)).map(r => inboxKaart.get(r.sleutel));
  if (klaar.length) zetInboxStatus(klaar, 'omgezet').then(() => { inboxAantal = null; inboxGelezen = 0; ververseInbox(true); });
  inboxKaart = new Map();
  melding = `✅ ${teDoen.length} boekingen toegevoegd.` + (gekoppeld ? ` ${gekoppeld} factu${gekoppeld === 1 ? 'ur' : 'ren'} gekoppeld${deels ? ` (waarvan ${deels} deels betaald)` : ''}${verschil ? `; betalingsverschil ${fmt(verschil)} afgerond` : ''}.` : '');
  voorstel = null;
  renderBankimport();
  window.hertekenHuidigePagina?.();
}

const SOORTEN = [['inkomst', 'Inkomst'], ['uitgave', 'Uitgave'], ['prive_storting', 'Privé-storting'], ['prive_opname', 'Privé-opname']];

/** Onthoudt waar de pagina staat en welk veld de focus had, zodat een nieuwe weergave niet naar boven springt. */
function bewaarPositie(doel) {
  const schuif = [];
  for (let e = doel; e; e = e.parentElement) if (e.scrollTop > 0) schuif.push([e, e.scrollTop]);
  const root = document.scrollingElement;
  if (root && root.scrollTop > 0 && !schuif.some(([e]) => e === root)) schuif.push([root, root.scrollTop]);
  const velden = [...doel.querySelectorAll('select, input, button')];
  const nr = velden.indexOf(document.activeElement);
  return () => {
    for (const [e, top] of schuif) e.scrollTop = top;
    if (nr >= 0) { const nieuw = doel.querySelectorAll('select, input, button')[nr]; if (nieuw && nieuw !== document.activeElement) nieuw.focus({ preventScroll: true }); }
  };
}

export function renderBankimport() {
  const doel = el('bankimport-inhoud');
  if (!doel) return;
  const herstel = bewaarPositie(doel);
  try { tekenBankimport(doel); } finally { herstel(); requestAnimationFrame(herstel); }
}

function tekenBankimport(doel) {
  setTimeout(() => ververseInbox(), 0);
  const knop = `<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:var(--spacing-4)">
    <button class="btn btn-primary" onclick="kiesRevolutBestand()">Revolut-afschrift kiezen (CSV)</button>
    ${(state.BANK_KOPPELINGEN || []).length ? `
      <select onchange="zetPeriode(this.value)" aria-label="Periode" style="font-size:14px">${PERIODES.map(([w, l]) => `<option value="${w}"${w === periodeSoort ? ' selected' : ''}>${l}</option>`).join('')}</select>
      ${periodeSoort === 'eigen' ? `<input type="date" value="${esc(eigenVan)}" onchange="zetEigenPeriode('van',this.value)" aria-label="Van"> <span class="muted">t/m</span> <input type="date" value="${esc(eigenTot)}" onchange="zetEigenPeriode('tot',this.value)" aria-label="Tot">` : ''}
      <button class="btn" onclick="haalBankTransactiesOp()">Ophalen bij de bank</button>
      ${inboxAantal ? `<button class="btn btn-primary" onclick="laadInboxVoorstel()" title="Regels die de ochtendronde automatisch heeft opgehaald">📥 Inbox (${inboxAantal} nieuw)</button>` : ''}` : ''}
    <span class="muted" style="font-size:13px">In Revolut: Rekeningen → Afschrift → CSV, voor de periode die je wilt.</span>
    ${melding ? `<span style="font-size:14px">${esc(melding)}</span>` : ''}</div>`;
  if (!voorstel) {
    doel.innerHTML = knop + `<div class="card"><p>Kies een afschrift. Je ziet eerst een voorstel; er wordt niets geboekt tot je op Importeer klikt.
      Boekingen die er al staan worden herkend en overgeslagen.</p></div>`;
    return;
  }
  stelFacturenVoor();
  const gb = state.GROOTBOEK || [];
  const optGb = sel => `<option value="">— kies —</option>` + gb.map(g => `<option value="${esc(g.nummer)}"${String(g.nummer) === String(sel) ? ' selected' : ''}>${esc(g.nummer)} ${esc(g.naam)}</option>`).join('');
  const optType = sel => SOORTEN.map(([w, l]) => `<option value="${w}"${w === sel ? ' selected' : ''}>${l}</option>`).join('');

  const nieuw = voorstel.rijen.filter(r => !r.staatAl);
  const kies = nieuw.filter(r => r.kies);
  const rijen = voorstel.rijen.map((r, i) => (nurOpen && r.staatAl) ? '' : r.staatAl
    ? `<tr style="opacity:.55"><td></td><td>${esc(r.datum.slice(8, 10) + '-' + r.datum.slice(5, 7))}</td><td>${esc(r.naam)}</td>
        <td style="text-align:right">${fmt(r.bedrag)}</td><td colspan="4" class="muted">${r.nul ? 'bedrag \u20ac0,00: er valt niets te boeken' : r.gesplitst ? `staat al, gesplitst in ${r.gesplitst} boekingen` : 'staat al in de administratie'}</td><td></td></tr>`
    : `<tr><td><input type="checkbox" ${r.kies ? 'checked' : ''} onchange="zetBankimportKeuze(${i},'kies',this.checked)"></td>
        <td>${esc(r.datum.slice(8, 10) + '-' + r.datum.slice(5, 7))}</td>
        <td>${esc(r.naam)}<div class="muted" style="font-size:12px">${esc(r.herkomst)}</div>${aiRegelInfo(r)}</td>
        <td style="text-align:right">${fmt(r.bedrag)}</td>
        <td><select onchange="zetBankimportKeuze(${i},'gb',this.value)" style="font-size:13px;max-width:190px"${!r.gb ? ' class="input-fout"' : ''}>${optGb(r.gb)}</select></td>
        <td><select onchange="zetBankimportKeuze(${i},'type',this.value)" style="font-size:13px">${optType(r.type)}</select></td>
        <td>${r.type === 'uitgave' ? `<select onchange="zetBankimportKeuze(${i},'verlegd',this.value)" style="font-size:13px" aria-label="Btw verlegd"${r.verlegd ? ' class="ai-gevuld"' : ''}><option value="">—</option><option value="4a"${r.verlegd === '4a' ? ' selected' : ''}>Verlegd 4a (buiten EU)</option><option value="4b"${r.verlegd === '4b' ? ' selected' : ''}>Verlegd 4b (EU)</option></select>` : '<span class="muted">—</span>'}</td>
        <td>${factuurKeuze(r, i)}</td>
        <td><button class="btn btn-sm btn-ghost" title="Deze regel uit het voorstel halen" onclick="verwijderBankimportRegel(${i})">Verwijder</button></td></tr>`).join('');

  const wacht = inBehandeling.length
    ? `<div style="background:var(--amber-soft,rgba(245,158,11,.12));border:1px solid var(--amber-line,rgba(251,191,36,.45));border-left:4px solid var(--warning,#F59E0B);border-radius:8px;padding:12px 14px;margin-bottom:var(--spacing-4)">
       <div style="font-weight:600;color:var(--warning,#B45309);margin-bottom:6px">⏳ Nog in behandeling bij de bank (${inBehandeling.length})</div>
       <div class="table-wrap"><table class="tbl-compact"><tbody>${inBehandeling.map(t =>
         `<tr style="opacity:.7"><td>${esc(t.datum)}</td><td>${esc(t.naam || t.omschr || '')}</td><td style="text-align:right">${fmt(Math.abs(t.totaal))}</td><td>${t.totaal < 0 ? 'af' : 'bij'}</td></tr>`).join('')}</tbody></table></div>
       <p class="muted" style="font-size:13px;margin-top:6px">Deze zijn nog niet definitief; bedrag of datum kan nog wijzigen. Haal later opnieuw op, dan staan ze in het voorstel.</p></div>`
    : '';
  const ontbreekt = voorstel.ontbreekt.length
    ? `<div class="section-head"><div class="section-titel">Staat in de administratie, niet in het bestand (${voorstel.ontbreekt.length})</div></div>
       <div class="card card-flush"><div class="table-wrap"><table class="tbl-compact"><tbody>${voorstel.ontbreekt.map(t =>
         `<tr><td>${esc(t.datum)}</td><td>${esc(t.naam || '')}</td><td style="text-align:right">${fmt(t.bedrag)}</td><td>${esc(t.type)}</td><td>${esc(t.gb)}</td>
         <td><button class="btn btn-sm" data-bewerk-tx="${esc(t.id)}" title="Open de boeking om te wijzigen of te verwijderen">Openen</button></td></tr>`).join('')}</tbody></table></div></div>
       <p class="muted" style="font-size:13px;margin-top:6px">Controleer deze: ze kunnen een verkeerd bedrag of een verkeerde datum hebben, of er is iets dubbel geboekt. Met <b>Openen</b> kun je een boeking wijzigen of verwijderen. Betalingen die je zelf hebt gesplitst (bijvoorbeeld inkoop en privé) herkent de app en laat ze staan.</p>`
    : '';
  const overg = voorstel.overgeslagen.length
    ? `<p class="muted" style="font-size:13px">${voorstel.overgeslagen.length} regels overgeslagen (niet afgerond of onleesbaar).</p>` : '';

  doel.innerHTML = knop + wacht + `
    <div class="kpi-grid" style="margin-bottom:var(--spacing-4)">
      <div class="kpi kpi--secondary"><div class="kpi-lbl">Regels in bestand</div><div class="kpi-val">${voorstel.rijen.length}</div><div class="kpi-sub">${esc(voorstel.van)} t/m ${esc(voorstel.tot)}</div></div>
      <div class="kpi kpi--secondary"><div class="kpi-lbl">Staat al</div><div class="kpi-val">${voorstel.rijen.length - nieuw.length}</div></div>
      <div class="kpi kpi--secondary"><div class="kpi-lbl">Nieuw</div><div class="kpi-val">${nieuw.length}</div></div>
      <div class="kpi kpi--secondary"><div class="kpi-lbl">Nog zonder rekening</div><div class="kpi-val">${kies.filter(r => !r.gb).length}</div></div>
    </div>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:var(--spacing-3)">
      <select onchange="zetBankimportFilter(this.value)" aria-label="Welke regels tonen" style="font-size:14px">
        <option value="alles"${nurOpen ? '' : ' selected'}>Alle regels (${voorstel.rijen.length})</option>
        <option value="open"${nurOpen ? ' selected' : ''}>Alleen openstaande (${nieuw.length})</option></select>
      <button class="btn btn-sm" onclick="selecteerAlleBankimport(true)">Alles selecteren</button>
      <button class="btn btn-sm" onclick="selecteerAlleBankimport(false)">Niets selecteren</button>
      <button class="btn btn-sm" onclick="bankAiVoorstellen()"${aiBezig || !nieuw.length ? ' disabled' : ''} title="Haiku stelt grootboek, relatie, verlegde btw en facturen voor. Datum, bedrag en omschrijving van de regels gaan daarvoor naar Anthropic.">✨ AI-voorstellen genereren</button>
      ${aiBezig ? `<span class="muted" style="font-size:13px">${esc(aiBezig)}</span>` : ''}
      <button class="btn btn-sm btn-ghost" onclick="verwijderGeselecteerdeBankimport()"${kies.length ? '' : ' disabled'} title="Haalt de aangevinkte regels uit dit voorstel; er wordt niets geboekt">Verwijder ${kies.length} geselecteerde uit voorstel</button>
    </div>
    <div class="card card-flush"><div class="table-wrap"><table class="tbl-compact">
      <thead><tr><th></th><th>Datum</th><th>Naam</th><th style="text-align:right">Bedrag</th><th>Grootboek</th><th>Soort</th><th>Btw</th><th>Factuur</th><th></th></tr></thead>
      <tbody>${rijen}</tbody></table></div></div>
    <div style="margin:var(--spacing-4) 0"><button class="btn btn-primary" onclick="importeerRevolut()">Importeer ${kies.length} geselecteerde boekingen</button></div>
    ${overg}${ontbreekt}`;
}
