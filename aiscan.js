// aiscan.js — bon of factuur laten uitlezen door AI en als voorstel in het formulier zetten.
//
// Werking:
//   1. Jij kiest een foto of pdf. Die gaat (met je grootboekschema en een korte lijst van je vaste leveranciers)
//      naar Claude, die datum, leverancier, bedragen, btw en een grootboek voorstelt.
//   2. De app controleert het antwoord zelf nog: het grootboek moet in jouw schema staan, 4a of 4b volgt uit het
//      land van de leverancier, een bedrag in vreemde valuta wordt niet als euro ingevuld.
//   3. De uitkomst komt als voorstel in het boekingsformulier, gemarkeerd als "door AI ingevuld". Er wordt niets
//      opgeslagen; Opslaan is jouw klik, en een vergrendelde periode blijft geblokkeerd.

import { state, btwVerlegdVan, vergrendeldePeriode, periodeLabel, isBtwPlichtig } from './storage.js?v=20270101c';
import { esc, fmt, isUitgave } from './helpers.js?v=20270101c';
import { vraagAi, leesJson, bestandBlok, zorgVoorAi, AiFout } from './ai.js?v=20270101c';
import { voegWachtendToe } from './bonnetjes.js?v=20270101c';
import { openTxModal, bewerkBoeking, syncTxBtw } from './bank.js?v=20270101c';
import { VRAAGPOST_GB } from './dagboeken.js?v=20270101c';

const EU = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const el = id => document.getElementById(id);
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const RECHTSVORM = new Set(['ltd', 'limited', 'bv', 'b', 'v', 'nv', 'n', 'inc', 'llc', 'gmbh', 'pbc', 'sa', 'sarl', 'ag', 'co', 'corp', 'the', 'com']);
const kern = s => norm(s).split(' ').filter(w => w && !RECHTSVORM.has(w));

/** 4b voor een land in de EU, 4a daarbuiten; leeg als het land onbekend of Nederland is. */
export function landRubriek(land) {
  const l = String(land || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(l) || l === 'NL') return '';
  return EU.has(l) ? '4b' : '4a';
}

/** Dezelfde partij? "Meta Platforms Ireland Ltd" en "Meta Platforms Ireland Limited" zijn dezelfde; "Meta" en "Metabo" niet. */
export function zelfdeNaam(a, b) {
  const x = kern(a), y = kern(b);
  if (!x.length || !y.length) return false;
  if (x.join(' ') === y.join(' ')) return true;
  const kort = x.length <= y.length ? x : y, lang = x.length <= y.length ? y : x;
  return kort.join(' ').length >= 4 && lang.slice(0, kort.length).join(' ') === kort.join(' ');
}

// ─── Context voor AI (alleen wat nodig is) ─────────────────────────────────

/** Jouw grootboekschema als tekst; privé-rekeningen laten we weg, een bon is zakelijk. */
export function schemaTekst() {
  return (state.GROOTBOEK || []).filter(g => !g.gearchiveerd && g.nummer !== '600' && g.nummer !== '601')
    .sort((a, b) => String(a.nummer).localeCompare(String(b.nummer)))
    .map(g => `${g.nummer} ${g.naam}`).join('\n');
}

/**
 * Per leverancier (uitgaven) het meest gebruikte grootboek en of er verlegde btw op stond.
 * Geeft een lijst van de vaste namen, meest voorkomend eerst.
 */
export function leveranciersHistorie(boekingen = [...(state.TX || []), ...(state.HIST_TX || [])], max = 60) {
  const per = new Map();
  for (const t of boekingen) {
    if (!isUitgave(t) || !t.naam) continue;
    const k = norm(t.naam); if (!k) continue;
    const e = per.get(k) || { naam: t.naam, n: 0, gb: new Map(), verlegd: new Map(), laatste: '' };
    e.n++; e.gb.set(String(t.gb || ''), (e.gb.get(String(t.gb || '')) || 0) + 1);
    const v = btwVerlegdVan(t.id); if (v) e.verlegd.set(v.rubriek, (e.verlegd.get(v.rubriek) || 0) + 1);
    if (t.datum > e.laatste) e.laatste = t.datum;
    per.set(k, e);
  }
  const top = m => [...m.entries()].sort((a, b) => b[1] - a[1])[0];
  return [...per.values()].sort((a, b) => b.n - a.n).slice(0, max).map(e => {
    const gb = top(e.gb), v = top(e.verlegd);
    return { naam: e.naam, aantal: e.n, gb: gb && gb[0] && gb[0] !== VRAAGPOST_GB ? gb[0] : '', gbAantal: gb ? gb[1] : 0, verlegd: v ? v[0] : '' };
  });
}

function historieTekst(lijst) {
  return lijst.length
    ? lijst.map(h => `${h.naam} | ${h.gb || '?'} | ${h.aantal}x${h.verlegd ? ' | verlegd ' + h.verlegd : ''}`).join('\n')
    : '(nog geen boekingen)';
}

const SYSTEEM = `Je helpt een Nederlandse eenmanszaak (KOR, geen btw-afdracht, kasstelsel) met het uitlezen van bonnen en facturen.
Je krijgt één document. Lees het zorgvuldig en geef ALLEEN een JSON-object terug, zonder uitleg eromheen.

Velden:
{
 "datum": "YYYY-MM-DD" (factuur- of bondatum),
 "leverancier": "naam van de verkoper/leverancier (de partij die de factuur of bon uitgeeft)",
 "omschrijving": "korte omschrijving, max 60 tekens",
 "soort": "uitgave" of "inkomst" (inkomst alleen als de eigen zaak de factuur uitgeeft),
 "valuta": "EUR" of een andere ISO-code,
 "totaal": getal, het totaalbedrag zoals op het document,
 "btw_bedrag": getal of null, het btw-bedrag op het document,
 "btw_percentage": 21, 9 of 0, of null als er geen btw staat,
 "btw_type": "nl" | "verlegd" | "buitenlands" | "geen",
 "land": "tweeletterige landcode van de leverancier (NL, IE, US, ...) of null",
 "factuurnummer": tekst of null,
 "vervaldatum": "YYYY-MM-DD" of null,
 "grootboek": "nummer uit het schema hieronder, of null als je het niet zeker weet",
 "toelichting": "één korte zin in het Nederlands waarom dit grootboek en dit btw-type",
 "zekerheid": "hoog" | "midden" | "laag"
}

Regels voor btw_type:
- "nl": Nederlandse btw staat op het document (21%, 9% of 0%).
- "verlegd": een buitenlandse leverancier levert een zakelijke DIENST (advertenties zoals Meta Ads of Google Ads, software of abonnementen zoals Anthropic/Claude, hosting) en rekent geen btw. De btw wordt dan door de afnemer verlegd.
- "buitenlands": op het document staat btw van een ander land (bijvoorbeeld Iers 23%). Dat is geen Nederlandse btw en wordt niet verlegd.
- "geen": geen btw (bijvoorbeeld bankkosten, goederen uit een land buiten de EU waarvan de btw al bij de kassa of douane is betaald, of niet te bepalen).
Kies "land" naar de entiteit die op de factuur als leverancier staat (bijvoorbeeld Meta Platforms Ireland Ltd = IE).

Grootboek: kies uitsluitend een nummer uit het schema. Past een leverancier in de lijst "vaste leveranciers", gebruik dan bij voorkeur het grootboek dat daar het vaakst bij staat. Verzin nooit een nummer.
Bedragen als getal met punt als decimaalteken, zonder valutateken. Staat iets er niet op, geef dan null; verzin niets.`;

// ─── Antwoord controleren en aanvullen ─────────────────────────────────────

const getal = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/\s/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const datumOk = d => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d)) ? String(d) : '');

/**
 * Maakt van het ruwe AI-antwoord een nette uitlezing. Alles wat AI niet zeker of niet geldig heeft, blijft leeg;
 * `opmerkingen` zegt waarom. Geen netwerk of scherm nodig, dus los te testen.
 */
export function normaliseerUitlezing(ruw, { grootboek = state.GROOTBOEK, historie = leveranciersHistorie(), boekingen = [...(state.TX || []), ...(state.HIST_TX || [])] } = {}) {
  const opmerkingen = [];
  const u = { leverancier: String(ruw?.leverancier || '').trim(), omschrijving: String(ruw?.omschrijving || '').trim().slice(0, 70),
    factuurnummer: ruw?.factuurnummer ? String(ruw.factuurnummer).trim() : '', toelichting: String(ruw?.toelichting || '').trim(),
    zekerheid: ['hoog', 'midden', 'laag'].includes(ruw?.zekerheid) ? ruw.zekerheid : 'midden' };
  u.soort = ruw?.soort === 'inkomst' ? 'inkomst' : 'uitgave';
  u.datum = datumOk(ruw?.datum);
  if (!u.datum) opmerkingen.push('De datum kon niet worden gelezen.');
  u.vervaldatum = datumOk(ruw?.vervaldatum);
  u.valuta = String(ruw?.valuta || 'EUR').toUpperCase().slice(0, 3);
  const totaal = getal(ruw?.totaal);
  u.totaalOrigineel = totaal;
  if (totaal === null || totaal <= 0) { u.totaal = null; opmerkingen.push('Het totaalbedrag kon niet worden gelezen.'); }
  else if (u.valuta !== 'EUR') { u.totaal = null; opmerkingen.push(`De factuur is in ${u.valuta} (${totaal}). Vul het bedrag in euro in zoals het van je bank is afgeschreven.`); }
  else u.totaal = r2(totaal);

  // Btw
  u.land = /^[A-Za-z]{2}$/.test(String(ruw?.land || '')) ? String(ruw.land).toUpperCase() : '';
  let type = ['nl', 'verlegd', 'buitenlands', 'geen'].includes(ruw?.btw_type) ? ruw.btw_type : 'geen';
  if (u.soort === 'inkomst' && type === 'verlegd') type = 'geen';   // verleggen kan alleen bij een inkoop
  u.btwType = type;
  u.btwBedrag = getal(ruw?.btw_bedrag);
  let pct = getal(ruw?.btw_percentage);
  if (type === 'nl') {
    if (![21, 9, 0].includes(pct) && u.btwBedrag !== null && u.totaal > 0 && u.totaal > u.btwBedrag) {
      const afgeleid = u.btwBedrag / (u.totaal - u.btwBedrag) * 100;
      pct = [21, 9, 0].reduce((b, c) => Math.abs(c - afgeleid) < Math.abs(b - afgeleid) ? c : b, 21);
    }
    u.btwPct = [21, 9, 0].includes(pct) ? pct : null;
    if (u.btwPct !== null && u.totaal) {
      const verwacht = r2(u.totaal * u.btwPct / (100 + u.btwPct));
      if (u.btwBedrag !== null && Math.abs(verwacht - u.btwBedrag) > 0.05) opmerkingen.push(`Het btw-bedrag op het document (${fmt(u.btwBedrag)}) wijkt af van ${u.btwPct}% over het totaal (${fmt(verwacht)}). Controleer het.`);
      if (u.btwBedrag === null) u.btwBedrag = verwacht;
    }
  } else { u.btwPct = null; if (type !== 'buitenlands') u.btwBedrag = type === 'verlegd' ? 0 : u.btwBedrag; }
  // 4a of 4b volgt uit het land, niet uit het gevoel van AI
  u.verlegdRubriek = '';
  if (type === 'verlegd') {
    if (!u.land) opmerkingen.push('Het land van de leverancier is onbekend: kies zelf 4a (buiten de EU) of 4b (binnen de EU).');
    else if (u.land === 'NL') { u.btwType = 'geen'; opmerkingen.push('De leverancier zit in Nederland, dus de btw wordt niet verlegd.'); }
    else u.verlegdRubriek = EU.has(u.land) ? '4b' : '4a';
  }
  if (u.btwType === 'buitenlands') opmerkingen.push('Op het document staat buitenlandse btw. Die kun je niet in Nederland aangeven of aftrekken; de boeking blijft zonder verlegde btw.');

  // Grootboek: alleen uit jouw schema; eerdere boekingen bij dezelfde leverancier gaan voor
  const bekend = new Set((grootboek || []).filter(g => !g.gearchiveerd).map(g => String(g.nummer)));
  u.grootboek = ruw?.grootboek && bekend.has(String(ruw.grootboek)) && !['600', '601'].includes(String(ruw.grootboek)) ? String(ruw.grootboek) : '';
  if (ruw?.grootboek && !u.grootboek) opmerkingen.push(`Het voorgestelde grootboek (${ruw.grootboek}) staat niet in je schema; kies zelf.`);
  const k = norm(u.leverancier);
  const hist = k.length >= 4 ? historie.find(h => zelfdeNaam(h.naam, u.leverancier)) : null;
  u.vanHistorie = false;
  if (hist && hist.gb && bekend.has(hist.gb) && hist.gbAantal >= 1) {
    u.grootboek = hist.gb; u.vanHistorie = true;
  }
  // Mogelijk al geboekt
  u.mogelijkDubbel = [];
  if (u.totaal && u.datum) {
    const d0 = Date.parse(u.datum);
    u.mogelijkDubbel = boekingen.filter(t => Math.abs(Math.abs(Number(t.bedrag)) - u.totaal) < 0.005 && Math.abs(Date.parse(t.datum) - d0) <= 5 * 86400000
      && (!k || norm(t.naam).includes(k.split(' ')[0]) || k.includes(norm(t.naam).split(' ')[0] || '#'))).slice(0, 3);
  }
  u.opmerkingen = opmerkingen;
  return u;
}

// ─── Uitlezen ──────────────────────────────────────────────────────────────

let laatste = null;   // { u, bestand } van de laatste uitlezing, voor de knoppen in het bonnetjesvenster

/** Leest één bon of factuur uit. Gooit AiFout met een leesbare tekst als het niet lukt. */
export async function leesDocumentMetAi(bestand) {
  const blok = await bestandBlok(bestand);
  const historie = leveranciersHistorie();
  const tekst = await vraagAi({
    taak: 'lezen', maxTokens: 1200, system: SYSTEEM,
    inhoud: [blok, { type: 'text', text: `Grootboekschema:\n${schemaTekst()}\n\nVaste leveranciers (naam | meest gebruikt grootboek | aantal boekingen | verlegde btw):\n${historieTekst(historie)}\n\nLees het document en geef het JSON-object.` }]
  });
  const u = normaliseerUitlezing(leesJson(tekst), { historie });
  u.bestandNaam = bestand.name || '';
  laatste = { u, bestand };
  return u;
}

export const laatsteUitlezing = () => laatste;

/** Korte weergave voor in het bonnetjesvenster. */
export function aiSamenvattingHtml(u) {
  const btw = u.btwType === 'verlegd' ? `btw verlegd${u.verlegdRubriek ? ' ' + u.verlegdRubriek : ''}`
    : u.btwType === 'nl' ? `btw ${u.btwPct ?? '?'}%${u.btwBedrag != null ? ' (' + fmt(u.btwBedrag) + ')' : ''}`
    : u.btwType === 'buitenlands' ? 'buitenlandse btw' : 'geen btw';
  const gb = u.grootboek ? `${u.grootboek} ${(state.GROOTBOEK.find(g => String(g.nummer) === u.grootboek) || {}).naam || ''}` : 'geen grootboek voorgesteld';
  return `<div class="card" style="padding:10px 12px;margin-bottom:12px;font-size:14px;border-left:3px solid var(--semantic-info-bright)">
    <div><b>✨ AI las:</b> ${esc(u.leverancier || '(leverancier onbekend)')} · ${u.datum ? esc(u.datum) : 'datum onbekend'} · <b>${u.totaal != null ? fmt(u.totaal) : 'bedrag onbekend'}</b> · ${esc(btw)}</div>
    <div class="muted" style="font-size:13px;margin-top:4px">Grootboek: ${esc(gb)}${u.vanHistorie ? ' (zoals eerdere boekingen bij deze leverancier)' : ''}${u.toelichting ? ' · ' + esc(u.toelichting) : ''}</div>
    ${u.opmerkingen.map(o => `<div style="font-size:13px;margin-top:4px">⚠️ ${esc(o)}</div>`).join('')}
    <div class="muted" style="font-size:12.5px;margin-top:4px">AI kan zich vergissen: controleer alles in het formulier voordat je opslaat.</div></div>`;
}

// ─── Formulier invullen ────────────────────────────────────────────────────

function markeer(id) { const e = el(id); if (e) { e.classList.add('ai-gevuld'); e.addEventListener('input', () => e.classList.remove('ai-gevuld'), { once: true }); } }
function zet(id, w) { const e = el(id); if (!e || w === '' || w == null) return false; e.value = String(w); markeer(id); return true; }

function toonBanner(regels) {
  el('tx-ai-melding')?.remove();
  const modal = document.querySelector('#modal-tx .modal');
  const raster = modal?.querySelector('.form-grid');
  if (!modal || !raster) return;
  const d = document.createElement('div');
  d.id = 'tx-ai-melding'; d.className = 'ai-melding';
  d.innerHTML = regels.map((r, i) => `<div${i === 0 ? ' style="font-weight:600"' : ''}>${r}</div>`).join('');
  modal.insertBefore(d, raster);
}

/**
 * Zet de uitlezing als voorstel in het boekingsformulier. Zonder txId: een nieuwe boeking, alles ingevuld.
 * Met txId: de bestaande boeking opent; datum, bedrag en naam van de bank blijven staan en AI vult alleen aan
 * wat nog leeg is (grootboek, btw verlegd, omschrijving). De bijlage wordt bewaard bij Opslaan.
 */
export async function vulBoekingsformulier(u, bestand, txId = null) {
  if (txId != null) bewerkBoeking(txId); else openTxModal();
  const bestaand = txId != null;
  const gedaan = [];
  const huidigGb = el('tx-gb')?.value || '';
  const gbLeeg = !huidigGb || huidigGb === VRAAGPOST_GB;
  if (!bestaand) {
    if (zet('tx-d', u.datum)) gedaan.push('datum');
    if (u.totaal != null && zet('tx-b', String(u.totaal).replace('.', ','))) gedaan.push('bedrag');
    if (zet('tx-n', u.leverancier)) gedaan.push('naam');
    el('tx-t').value = u.soort; markeer('tx-t');
    window.syncTxGrootboek?.();
    if (zet('tx-o', [u.omschrijving, u.factuurnummer && `factuur ${u.factuurnummer}`].filter(Boolean).join(' · '))) gedaan.push('omschrijving');
  } else if (!el('tx-o').value.trim() && zet('tx-o', [u.omschrijving, u.factuurnummer && `factuur ${u.factuurnummer}`].filter(Boolean).join(' · '))) gedaan.push('omschrijving');
  if (u.grootboek && (!bestaand || gbLeeg)) {
    const gbSel = el('tx-gb');
    if (gbSel && [...gbSel.options].some(o => o.value === u.grootboek)) { gbSel.value = u.grootboek; markeer('tx-gb'); gedaan.push('grootboek'); }
  }
  if (u.btwType === 'verlegd' && u.verlegdRubriek && el('tx-verlegd') && !el('tx-verlegd').value) {
    el('tx-verlegd').value = u.verlegdRubriek; markeer('tx-verlegd'); el('tx-verlegd-pct').value = '21'; gedaan.push(`btw verlegd ${u.verlegdRubriek}`);
  } else if (u.btwType === 'nl' && u.btwPct !== null && !bestaand && isBtwPlichtig(el('tx-d').value) && el('tx-btw-pct')) {
    el('tx-btw-pct').value = String(u.btwPct); markeer('tx-btw-pct'); gedaan.push(`btw ${u.btwPct}%`);
  }
  syncTxBtw();
  try { if (bestand) await voegWachtendToe(bestand); } catch (e) { console.warn('Bijlage niet toegevoegd:', e); }

  const regels = [`✨ Door AI voorgesteld uit ${esc(u.bestandNaam || 'het bestand')}. Controleer alles voordat je opslaat.`];
  if (gedaan.length) regels.push(`Ingevuld: ${gedaan.join(', ')} (gemarkeerd).`);
  if (bestaand) regels.push('Datum, bedrag en naam van de bank zijn niet aangepast; AI vult alleen aan wat nog leeg was.');
  if (u.btwType === 'nl' && u.btwPct !== null && !isBtwPlichtig(el('tx-d').value)) regels.push(`Op het document staat ${u.btwPct}% Nederlandse btw (${u.btwBedrag != null ? fmt(u.btwBedrag) : 'bedrag onbekend'}). Je bent niet btw-plichtig (KOR), dus die wordt niet apart geboekt.`);
  if (u.btwType === 'verlegd' && u.verlegdRubriek) regels.push(`Buitenlandse dienst (${esc(u.land)}): btw verlegd, rubriek ${u.verlegdRubriek}. Het bedrag is het factuurbedrag zonder btw.`);
  if (u.toelichting) regels.push(esc(u.toelichting) + (u.vanHistorie ? ' (grootboek zoals eerdere boekingen)' : ''));
  u.opmerkingen.forEach(o => regels.push('⚠️ ' + esc(o)));
  const periode = vergrendeldePeriode(u.datum);
  if (periode) regels.push(`🔒 ${esc(u.datum)} valt in ${esc(periodeLabel(periode))}, die is vergrendeld. Opslaan wordt geblokkeerd: kies een datum in de huidige periode (bijvoorbeeld als correctie) of ontgrendel de periode.`);
  if (!bestaand && u.mogelijkDubbel.length) regels.push('⚠️ Mogelijk al geboekt: ' + u.mogelijkDubbel.map(t => `<a href="#" onclick="bewerkBoeking('${esc(t.id)}');return false">${esc(t.datum)} ${esc(t.naam || '')} ${fmt(t.bedrag)}</a>`).join(' · '));
  toonBanner(regels);
}

/** Knop in het bonnetjesvenster: nieuwe boeking, of de gekozen bestaande boeking aanvullen. */
export async function aiOpenFormulier(modus) {
  if (!laatste) return;
  let txId = null;
  if (modus === 'bestaand') {
    const gekozen = document.querySelector('#bonscan-laag input[name=bonscan-keuze]:checked');
    if (!gekozen) return;
    txId = gekozen.value;
  }
  window.sluitBonScan?.();
  await vulBoekingsformulier(laatste.u, laatste.bestand, txId);
}

/** Zorgt voor toestemming en sleutel en leest dan uit; geeft null als de gebruiker niet door wil. */
export async function leesMetAiNaToestemming(bestand) {
  if (!(await zorgVoorAi('lezen'))) return null;
  return leesDocumentMetAi(bestand);
}

Object.assign(window, { aiOpenFormulier });
export { AiFout };
