// boluitbetaling.js — koppelt een Bol-uitbetaling op de bank aan de Bol-factuur (of facturen) erachter.
//
// Voorbeeld: Bol stort € 80. De factuur zegt: € 100 verkocht, € 20 commissie en andere kosten. Met de koppeling
// weet de app dus de bruto omzet en de Bol-kosten achter de storting.
//
// De bankboeking zelf verandert NIET (bedrag, datum, grootboek) en winst, balans en aangifte rekenen hier nog niet
// mee: de koppeling staat apart in app_data 'bol_koppel' en de vergelijking hieronder is alleen om te bekijken.
// De cijfers van de factuur worden bij het koppelen meebewaard, zodat het overzicht ook klopt als de facturen
// niet geladen zijn.

import { state, saveBolKoppel, blokkeerVergrendeld, jaarIsVergrendeld } from './storage.js?v=20270101b';
import { esc, fmt, gbCode, isInkomst, isOmzet, isUitgave, MND_KORT } from './helpers.js?v=20270101b';
import { leesBolFacturen } from './bol-facturen.js?v=20270101b';
import { aangifteModel } from './belasting.js?v=20270101b';

/** Eerdere jaren blijven zoals ze zijn. */
export const KOPPEL_VANAF = '2026-01-01';
const MAX_DAGEN = 45;   // Bol betaalt de maandfactuur normaal rond de 4e van de maand erna

const el = id => document.getElementById(id);
const cent = n => Math.round((Number(n) || 0) * 100);
const euro = c => c / 100;
const dagNr = d => Date.parse(`${String(d).slice(0, 10)}T00:00:00Z`) / 86400000;
const alleTx = () => [...(state.TX || []), ...(state.HIST_TX || [])];
export const factuurSleutel = f => `${f.account || '1'}:${f.id}`;

/** Test-haak: levert facturen aan zonder Supabase. */
export const bolUitTestHaak = { facturen: undefined };

/** Is dit geld van (of aan) Bol op een omzetrekening? */
export function isBolBetaling(t) {
  if (!t || !(isInkomst(t) || isUitgave(t)) || !isOmzet(t.gb)) return false;
  const naam = /bol\.?com/i.test(`${t.naam || ''} ${t.omschr || ''}`);
  return isInkomst(t) ? gbCode(t.gb) === '8010' || naam : naam;   // geld eruit op 8010 kan ook een terugbetaling aan een klant zijn
}
export const kanKoppelen = t => isBolBetaling(t) && String(t.datum) >= KOPPEL_VANAF;
/** Bedrag vanuit jou gezien, in centen: positief = ontvangen. */
const bankCent = t => (isInkomst(t) ? 1 : -1) * cent(t.bedrag);

/**
 * De koppeling van een boeking, of null. Een koppeling telt alleen als de boeking nog dezelfde is: na een nieuwe
 * import kan hetzelfde nummer bij een andere betaling horen. Datum of bedrag mag wel zijn verbeterd, niet allebei.
 */
export function koppelingVan(t) {
  const k = t && (state.BOL_KOPPEL || {})[String(t.id)];
  if (!k || !Array.isArray(k.facturen) || !k.facturen.length || !kanKoppelen(t)) return null;
  return k.datum === t.datum || cent(k.bedrag) === bankCent(t) ? k : null;
}

/** Factuursleutels die al bij een (andere) bestaande boeking horen. */
function bezet(behalveTxId = null) {
  const s = new Set();
  for (const t of alleTx()) {
    if (String(t.id) === String(behalveTxId)) continue;
    for (const f of koppelingVan(t)?.facturen || []) s.add(factuurSleutel(f));
  }
  return s;
}

/** Omzet, kosten en verschil (in euro's) voor een bankbedrag met deze facturen. omzet − kosten + verschil = bank, altijd. */
export function opbouw(facturen, bankInCent) {
  const som = k => facturen.reduce((s, f) => s + cent(f[k]), 0);
  const omzet = som('omzet'), commissie = som('commissie'), overig = som('overig'), uitbetaling = som('uitbetaling');
  const btw = omzet - commissie - overig - uitbetaling;   // factuurregels zijn excl. btw, de uitbetaling incl.
  const kosten = omzet - uitbetaling;
  // De btw hoort tussen 0 en 21% van de Bol-kosten te liggen; anders zit er iets anders in (50 cent speling: Bol rondt per regel af).
  const grens = (Math.abs(commissie) + Math.abs(overig)) * 0.21 + 50;
  return { omzet: euro(omzet), commissie: euro(commissie), overig: euro(overig), btw: euro(btw), kosten: euro(kosten),
    uitbetaling: euro(uitbetaling), bank: euro(bankInCent), verschil: euro(bankInCent - uitbetaling), btwRaar: Math.abs(btw) > grens };
}

/** Vrije facturen die qua datum bij deze boeking kunnen horen, de best passende eerst. */
export function kandidaten(t, facturen) {
  const weg = bezet(t.id), dag = dagNr(t.datum), doel = bankCent(t);
  return (facturen || []).filter(f => {
    if (weg.has(factuurSleutel(f))) return false;
    const eind = dagNr(f.tot || f.uitgegeven || `${f.maand}-28`);
    // 3 dagen speling: een maandfactuur zonder dag krijgt de 28e, terwijl er dan nooit eerder betaald is.
    return Number.isFinite(eind) && dag >= eind - 3 && dag - eind <= MAX_DAGEN;
  }).sort((a, b) => Math.abs(cent(a.uitbetaling) - doel) - Math.abs(cent(b.uitbetaling) - doel));
}

/**
 * Het voorstel: precies één factuur met hetzelfde bedrag, anders precies één tweetal van hetzelfde account dat samen
 * klopt (Bol verrekent bijvoorbeeld een advertentiefactuur). Is er twijfel, dan geen voorstel.
 */
export function voorstel(t, facturen) {
  const k = kandidaten(t, facturen).filter(f => f.klopt !== false), doel = bankCent(t);
  const een = k.filter(f => cent(f.uitbetaling) === doel);
  if (een.length) return een.length === 1 ? een : null;
  const twee = [];
  for (let i = 0; i < k.length; i++) for (let j = i + 1; j < k.length; j++) {
    if (String(k[i].account) === String(k[j].account) && cent(k[i].uitbetaling) && cent(k[j].uitbetaling) &&
      cent(k[i].uitbetaling) + cent(k[j].uitbetaling) === doel) twee.push([k[i], k[j]]);
  }
  return twee.length === 1 ? twee[0] : null;
}

/** Voorstellen voor alle ongekoppelde boekingen; een factuur die bij twee boekingen past, wordt bij geen van beide voorgesteld. */
export function alleVoorstellen(boekingen, facturen) {
  const lijst = boekingen.filter(t => kanKoppelen(t) && !koppelingVan(t) && !jaarIsVergrendeld(t.datum))
    .map(tx => ({ tx, facturen: voorstel(tx, facturen) })).filter(v => v.facturen);
  const tel = {};
  for (const v of lijst) for (const f of v.facturen) tel[factuurSleutel(f)] = (tel[factuurSleutel(f)] || 0) + 1;
  return lijst.filter(v => v.facturen.every(f => tel[factuurSleutel(f)] === 1));
}

const foto = f => ({ id: String(f.id), account: String(f.account || '1'), maand: f.maand || '', omzet: f.omzet, commissie: f.commissie, overig: f.overig, uitbetaling: f.uitbetaling });

/** Legt koppelingen vast: [{ tx, facturen }]. Lege facturen = koppeling weghalen. De boeking zelf blijft ongemoeid. */
export function bewaarKoppelingen(lijst) {
  if (!lijst.length || lijst.some(v => !kanKoppelen(v.tx))) return false;
  if (blokkeerVergrendeld(lijst.map(v => v.tx.datum), 'koppelen', 'Bol-uitbetaling')) return false;
  const nieuw = { ...(state.BOL_KOPPEL || {}) };
  for (const { tx, facturen } of lijst) {
    if (facturen.length) nieuw[String(tx.id)] = { datum: tx.datum, bedrag: euro(bankCent(tx)), facturen: facturen.map(foto) };
    else delete nieuw[String(tx.id)];
  }
  state.BOL_KOPPEL = nieuw;
  saveBolKoppel();
  return true;
}

// ─── Facturen laden ────────────────────────────────────────────────────────

let geladen = null;
/** Alle Bol-facturen (API plus ingelezen maandcijfers), of null als lezen niet lukt. */
export async function haalFacturen(opnieuw = false) {
  if (bolUitTestHaak.facturen !== undefined) return bolUitTestHaak.facturen;
  if (geladen && !opnieuw) return geladen;
  const api = await leesBolFacturen();
  if (api === null) return null;
  const ids = new Set(api.map(f => String(f.id)));
  const extra = Object.entries(state.BOL_MAAND || {}).filter(([id]) => !ids.has(String(id)))
    .map(([id, m]) => ({ id, account: '1', maand: m.maand, omzet: m.omzet, commissie: m.commissie, overig: m.overig, uitbetaling: m.uitbetaling, klopt: true }));
  const alles = [...api, ...extra];
  geladen = alles.length ? alles : null;   // leeg niet onthouden: er kan zo iets opgehaald worden
  return alles;
}
export function vergeetFacturen() { geladen = null; }

// ─── Knop in de banktabel ──────────────────────────────────────────────────

export function bolKnopHtml(t) {
  if (!kanKoppelen(t)) return '';
  const klaar = !!koppelingVan(t);
  return ` <button type="button" class="btn-details" style="margin-left:6px;padding:1px 8px;font-size:12px" title="${klaar ? 'Bekijk omzet en Bol-kosten achter deze uitbetaling' : 'Kies de Bol-factuur die bij deze uitbetaling hoort'}" onclick="event.stopPropagation();openBolKoppel('${esc(String(t.id))}')">${klaar ? 'Bol-factuur \u2713' : 'Bol-factuur'}</button>`;
}

// ─── Venster ───────────────────────────────────────────────────────────────

let huidig = null;   // { tx, lijst, gekozen: Set }

const maandNaam = m => (/^\d{4}-\d{2}/.test(m || '') ? `${MND_KORT[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : 'onbekende maand');
const regel = (naam, bedrag, vet = false) => `<tr${vet ? ' style="font-weight:700"' : ''}><td>${naam}</td><td style="text-align:right">${fmt(bedrag)}</td></tr>`;

export function sluitBolKoppel() { el('bolkoppel-laag')?.remove(); huidig = null; }

export async function openBolKoppel(txId) {
  const tx = alleTx().find(t => String(t.id) === String(txId));
  if (!tx || !kanKoppelen(tx)) return;
  sluitBolKoppel();
  const mijn = huidig = { tx, lijst: null, gekozen: new Set() };
  teken();
  const facturen = await haalFacturen();
  if (huidig !== mijn) return;   // intussen gesloten of een andere geopend
  const nu = koppelingVan(tx)?.facturen || [];
  if (facturen === null) mijn.fout = 'De Bol-facturen konden niet gelezen worden. Controleer je verbinding en probeer het opnieuw.';
  const sleutels = new Set(nu.map(factuurSleutel));
  mijn.lijst = [...nu, ...kandidaten(tx, facturen || []).filter(f => !sleutels.has(factuurSleutel(f)))];
  const v = nu.length ? nu : voorstel(tx, facturen || []) || [];
  mijn.voorgesteld = !nu.length && v.length > 0;
  mijn.gekozen = new Set(v.map(factuurSleutel));
  teken();
}

const gekozenFacturen = () => (huidig?.lijst || []).filter(f => huidig.gekozen.has(factuurSleutel(f)));

function opbouwHtml() {
  const f = gekozenFacturen();
  if (!f.length) return '<p class="muted" style="font-size:14px;margin:12px 0 0">Kies de factuur die bij deze uitbetaling hoort.</p>';
  const o = opbouw(f, bankCent(huidig.tx));
  return `<table class="pm-tabel" style="margin-top:12px;display:table;width:100%"><tbody>
    ${regel('Omzet volgens factuur', o.omzet)}
    ${regel('Commissie', -o.commissie)}
    ${o.overig ? regel('Overige Bol-kosten', -o.overig) : ''}
    ${o.btw ? regel('Btw op Bol-kosten', -o.btw) : ''}
    ${o.verschil ? regel('Verschil met de bank', o.verschil) : ''}
    ${regel('Uitbetaald op de bank', o.bank, true)}</tbody></table>
    ${o.verschil ? `<p style="font-size:13px;margin:8px 0 0;color:var(--semantic-danger-bright)">De factuur en de bank verschillen ${fmt(Math.abs(o.verschil))}. Misschien hoort er nog een factuur bij, of is dit de verkeerde.</p>` : ''}
    ${o.btwRaar ? '<p style="font-size:13px;margin:8px 0 0;color:var(--semantic-danger-bright)">De btw past niet bij de Bol-kosten op deze factuur. Kijk de factuur bij Bol na.</p>' : ''}`;
}

function teken() {
  if (!huidig) return;
  const { tx, lijst } = huidig;
  const had = !!koppelingVan(tx);
  el('bolkoppel-laag')?.remove();
  const laag = document.createElement('div');
  laag.className = 'pm-laag'; laag.id = 'bolkoppel-laag';
  const meer = new Set((lijst || []).map(f => String(f.account || '1'))).size > 1;
  const inhoud = huidig.fout && !lijst?.length ? `<p>${esc(huidig.fout)}</p>`
    : lijst === null ? '<p class="muted">Facturen laden…</p>'
    : !lijst.length ? '<p>Er is geen vrije Bol-factuur uit de weken vóór deze uitbetaling. Haal de facturen op via Bol.com, bij "Oudere periode ophalen via Bol-facturen".</p>'
    : `${huidig.voorgesteld ? '<p style="font-size:14px;margin:0 0 8px">Voorstel op bedrag en datum. Klopt het, klik dan op Koppelen.</p>' : ''}
      ${lijst.map(f => { const s = factuurSleutel(f); return `<label style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--border-default);cursor:pointer">
        <input type="checkbox" data-bk="${esc(s)}"${huidig.gekozen.has(s) ? ' checked' : ''} style="width:18px;height:18px;flex:none">
        <span style="flex:1;min-width:0">${esc(maandNaam(f.maand))}${meer ? ` <span class="muted">· account ${esc(f.account || '1')}</span>` : ''}<span class="muted" style="display:block;font-size:12px;overflow-wrap:anywhere">factuur ${esc(f.id)}${f.klopt === false ? ' · ⚠️ onvolledig ingelezen' : ''}</span></span>
        <span style="text-align:right;white-space:nowrap">${fmt(f.uitbetaling)}</span></label>`; }).join('')}
      <div id="bk-opbouw">${opbouwHtml()}</div>`;
  laag.innerHTML = `<div class="pm-venster" role="dialog" aria-modal="true" aria-label="Bol-factuur koppelen" style="max-width:560px">
    <div class="pm-kop"><div><h3 style="margin:0">Bol-factuur koppelen</h3>
      <div class="pm-sub">${esc(tx.datum)} · ${esc(tx.naam || '—')} · <b>${fmt(euro(bankCent(tx)))}</b></div></div>
      <button type="button" class="pm-kruis" data-bk-sluit aria-label="Sluiten">×</button></div>
    <div class="pm-inhoud" style="padding:14px 16px">${inhoud}
      <p class="muted" style="font-size:13px;margin:12px 0 0">Je bankboeking verandert niet. Je winst en aangifte rekenen hier nog niet mee.</p></div>
    <div class="pm-voet">${had ? '<button type="button" class="btn" id="bk-los">Losmaken</button>' : ''}<button type="button" class="btn" data-bk-sluit>Annuleren</button>
      <button type="button" class="btn btn-primary" id="bk-ok"${huidig.gekozen.size ? '' : ' disabled'}>Koppelen</button></div></div>`;
  document.body.appendChild(laag);
  laag.addEventListener('mousedown', e => { if (e.target === laag) sluitBolKoppel(); });
  laag.querySelectorAll('[data-bk-sluit]').forEach(k => k.addEventListener('click', sluitBolKoppel));
  laag.querySelectorAll('[data-bk]').forEach(k => k.addEventListener('change', () => {
    if (k.checked) huidig.gekozen.add(k.dataset.bk); else huidig.gekozen.delete(k.dataset.bk);
    el('bk-opbouw').innerHTML = opbouwHtml();
    el('bk-ok').disabled = !huidig.gekozen.size;
  }));
  const klaar = facturen => { if (bewaarKoppelingen([{ tx, facturen }])) { sluitBolKoppel(); window.hertekenHuidigePagina?.(); } };
  el('bk-ok').addEventListener('click', () => {
    const f = gekozenFacturen(), o = opbouw(f, bankCent(tx));
    if (o.verschil && !window.confirm(`De factuur en de bank verschillen ${fmt(Math.abs(o.verschil))}. Toch koppelen?`)) return;
    klaar(f);
  });
  el('bk-los')?.addEventListener('click', () => klaar([]));
}

// ─── Vergelijking oud en nieuw ─────────────────────────────────────────────

/** Per boeking en opgeteld wat er zou veranderen in een jaar. Leest alleen. */
export function vergelijkJaar(jaar) {
  const lijst = alleTx().filter(t => kanKoppelen(t) && String(t.datum).startsWith(String(jaar))).sort((a, b) => a.datum.localeCompare(b.datum));
  const t = { oud: 0, omzet: 0, commissie: 0, overig: 0, btw: 0, kosten: 0, verschil: 0, open: 0, aantalOpen: 0 };
  const plus = (k, v) => { t[k] = euro(cent(t[k]) + cent(v)); };
  const rijen = lijst.map(tx => {
    const k = koppelingVan(tx), bank = bankCent(tx);
    plus('oud', euro(bank));
    if (!k) { plus('open', euro(bank)); t.aantalOpen++; return { tx, bank: euro(bank), o: null }; }
    const o = opbouw(k.facturen, bank);
    for (const s of ['omzet', 'commissie', 'overig', 'btw', 'kosten', 'verschil']) plus(s, o[s]);
    return { tx, bank: euro(bank), o };
  });
  // Zonder koppeling telt een uitbetaling zoals nu; een verschil blijft bij de omzet, zodat de winst nooit schuift.
  t.nieuw = euro(cent(t.omzet) + cent(t.verschil) + cent(t.open));
  t.winstVerschil = euro(cent(t.nieuw) - cent(t.kosten) - cent(t.oud));
  return { rijen, totaal: t };
}

let voorstellen = [];

/** Kaart op de Bol-pagina. facturen: null = nog niet geladen. */
export function vergelijkingHtml(gekozenJaar, facturen) {
  const jaren = [...new Set(alleTx().filter(kanKoppelen).map(t => String(t.datum).slice(0, 4)))].sort();
  if (!jaren.length) return '';
  const jaar = jaren.includes(String(gekozenJaar)) ? String(gekozenJaar) : jaren[jaren.length - 1];
  const { rijen, totaal: t } = vergelijkJaar(jaar);
  voorstellen = facturen ? alleVoorstellen(rijen.map(r => r.tx), facturen) : [];
  const kan = new Set(voorstellen.map(v => String(v.tx.id)));
  const m = aangifteModel(jaar).resultaat;
  const r = n => euro(cent(n));
  const rij = (naam, oud, nieuw, vet = false) => `<tr${vet ? ' style="font-weight:700"' : ''}><td>${naam}</td><td style="text-align:right">${fmt(oud)}</td><td style="text-align:right">${fmt(nieuw)}</td></tr>`;
  const getal = (o, k) => `<td style="text-align:right">${o ? fmt(o[k]) : '—'}</td>`;
  return `<div class="section-head"><div class="section-titel">Omzet en Bol-kosten ${esc(jaar)}: nu en straks</div></div>
    <div class="card" style="margin-bottom:var(--spacing-4)" id="bol-vergelijking">
      <p class="muted" style="font-size:13px;margin:0 0 10px">Alleen een vergelijking: je winst en aangifte rekenen nog zoals in de kolom Nu.</p>
      <div class="table-wrap"><table class="tbl-compact" style="max-width:560px"><thead><tr><th></th><th style="text-align:right">Nu</th><th style="text-align:right">Straks</th></tr></thead><tbody>
        ${rij('Bol-omzet', t.oud, t.nieuw)}
        ${rij('Commissie en andere Bol-kosten', 0, t.kosten)}
        ${rij('Hele omzet in je aangifte', r(m.omzet), r(m.omzet - t.oud + t.nieuw))}
        ${rij('Winst', r(m.winst), r(m.winst + t.winstVerschil), true)}</tbody></table></div>
      <p style="font-size:14px;margin:10px 0">${t.aantalOpen ? `${rijen.length - t.aantalOpen} van ${rijen.length} uitbetalingen gekoppeld. De andere ${t.aantalOpen} (${fmt(t.open)}) tellen in Straks nog als netto bedrag, dus omzet en kosten zijn nog te laag.` : `Alle ${rijen.length} uitbetalingen zijn gekoppeld.`}
        ${t.verschil ? ` Er zit nog ${fmt(t.verschil)} verschil tussen de facturen en de bank.` : ''}</p>
      ${voorstellen.length ? `<button class="btn btn-primary" onclick="bolVoorstellenOvernemen()">${voorstellen.length} ${voorstellen.length === 1 ? 'voorstel' : 'voorstellen'} overnemen</button>` : ''}
      <details style="margin-top:12px"${t.aantalOpen ? ' open' : ''}><summary style="cursor:pointer;font-weight:600">Per uitbetaling</summary>
      <div class="table-wrap" style="margin-top:8px"><table class="tbl-compact"><thead><tr><th>Datum</th><th style="text-align:right">Op de bank</th><th style="text-align:right">Omzet</th><th style="text-align:right">Bol-kosten</th><th style="text-align:right">Verschil</th><th></th></tr></thead><tbody>
        ${rijen.map(x => `<tr><td style="white-space:nowrap">${esc(x.tx.datum)}</td><td style="text-align:right">${fmt(x.bank)}</td>${getal(x.o, 'omzet')}${getal(x.o, 'kosten')}${getal(x.o, 'verschil')}
          <td style="white-space:nowrap">${bolKnopHtml(x.tx)}${!x.o && kan.has(String(x.tx.id)) ? ' <span class="muted" style="font-size:12px">voorstel klaar</span>' : ''}</td></tr>`).join('')}</tbody></table></div></details>
    </div>`;
}

export function bolVoorstellenOvernemen() {
  if (!voorstellen.length) return;
  const n = voorstellen.length;
  if (!window.confirm(`${n} ${n === 1 ? 'uitbetaling' : 'uitbetalingen'} koppelen aan de factuur met precies hetzelfde bedrag?\n\nJe bankboekingen veranderen niet en je kunt elke koppeling weer losmaken.`)) return;
  if (bewaarKoppelingen(voorstellen)) window.hertekenHuidigePagina?.();
}

Object.assign(window, { openBolKoppel, bolVoorstellenOvernemen });
