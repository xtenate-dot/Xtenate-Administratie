// Filament-voorraad: een eigen lijst, los van de gewone artikelen.
// Filament is grondstof op rekening 7030: kosten in het jaar dat je betaalt, niet op de
// balans en niet in de handelsvoorraad. Deze module is alleen een overzicht (rollen op
// voorraad, wat je per soort betaalde) en verandert niets aan bankregels of berekeningen.

import { blokkeerVergrendeld, state, saveFilament } from './storage.js?v=20261231b';
import { esc, fmt, isFilamentRetour, isKoppelbaarFilament, FILAMENT_REKENING } from './helpers.js?v=20261231b';
import { lopendJaar } from './jaren.js?v=20261231b';

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const el = id => document.getElementById(id);
const vandaag = () => new Date().toISOString().slice(0, 10);
const nieuwId = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** De gegevens, altijd in de vorm { items, regels, log }. */
export function filamentData() {
  const d = state.FILAMENT && typeof state.FILAMENT === 'object' ? state.FILAMENT : {};
  if (!Array.isArray(d.items)) d.items = [];
  if (!Array.isArray(d.regels)) d.regels = [];
  if (!Array.isArray(d.log)) d.log = [];
  state.FILAMENT = d;
  return d;
}

const alleTx = () => [...(state.HIST_TX || []), ...(state.TX || [])];
export const filamentVan = id => filamentData().items.find(i => String(i.id) === String(id));
export const filamentRegelsVanTx = txId => filamentData().regels.filter(r => String(r.txId) === String(txId));
export const filamentBetalingen = () => alleTx().filter(isKoppelbaarFilament);
export const filamentNaam = i => i ? [i.naam, i.kleur && !String(i.naam).toLowerCase().includes(String(i.kleur).toLowerCase()) ? i.kleur : ''].filter(Boolean).join(' ') : '—';

function logRegel(item, van, naar, reden) {
  const d = filamentData();
  d.log.unshift({ datum: vandaag(), tijd: new Date().toISOString(), itemId: item.id, naam: item.naam, van, naar, reden });
  if (d.log.length > 500) d.log.length = 500;
}

function bewaar() { saveFilament(); window.hertekenHuidigePagina?.(); }

// ─── Soorten beheren ───────────────────────────────────────────────────────

const VELDEN = ['naam', 'materiaal', 'kleur', 'gewicht', 'minimum', 'notitie'];

/** Voegt een filamentsoort toe. Geeft het nieuwe item terug (of null zonder naam). */
export function voegFilamentToe(v, { opslaan = true } = {}) {
  const naam = String(v?.naam || '').trim();
  if (!naam) return null;
  const item = { id: nieuwId('f'), naam, materiaal: String(v.materiaal || '').trim(), kleur: String(v.kleur || '').trim(),
    gewicht: Number(v.gewicht) || null, voorraad: Math.max(0, Number(v.voorraad) || 0), minimum: v.minimum === '' || v.minimum == null ? null : Math.max(0, Number(v.minimum) || 0),
    notitie: String(v.notitie || '').trim() };
  filamentData().items.push(item);
  if (item.voorraad) logRegel(item, 0, item.voorraad, 'Beginstand');
  if (opslaan) bewaar();
  return item;
}

export function wijzigFilament(id, v) {
  const i = filamentVan(id);
  if (!i) return;
  for (const k of VELDEN) if (k in v) {
    if (k === 'gewicht') i.gewicht = Number(v.gewicht) || null;
    else if (k === 'minimum') i.minimum = v.minimum === '' || v.minimum == null ? null : Math.max(0, Number(v.minimum) || 0);
    else i[k] = String(v[k] || '').trim();
  }
  if (!i.naam) i.naam = 'Naamloos';
  bewaar();
}

/** Verwijdert een soort, alleen als er geen betalingen aan hangen. */
export function verwijderFilament(id) {
  const d = filamentData();
  const i = filamentVan(id);
  if (!i) return false;
  if (d.regels.some(r => String(r.itemId) === String(id))) { alert('Aan deze grondstof hangen nog betalingen. Haal die koppelingen eerst weg (bij de betaling: Grondstof verdelen → Koppeling weghalen).'); return false; }
  if (!confirm(`"${filamentNaam(i)}" verwijderen uit de grondstoffenlijst?`)) return false;
  d.items = d.items.filter(x => x !== i);
  bewaar();
  return true;
}

/** Zet het aantal rollen op voorraad (geteld). */
export function zetFilamentVoorraad(id, waarde, reden = 'Geteld') {
  const i = filamentVan(id);
  if (!i) return;
  const naar = Math.max(0, Math.round(Number(waarde) || 0));
  const van = Number(i.voorraad) || 0;
  if (naar === van) return;
  i.voorraad = naar;
  logRegel(i, van, naar, reden);
  bewaar();
}

/** Eén rol opgebruikt. */
export function rolOp(id) {
  const i = filamentVan(id);
  if (!i || !(Number(i.voorraad) > 0)) return;
  zetFilamentVoorraad(id, Number(i.voorraad) - 1, 'Rol op');
}

/** Wat je per soort hebt ingekocht: rollen (min teruggestuurde), betaald (min terugbetaald), gemiddelde prijs per rol, laatste aankoop. */
export function filamentTotalen(id) {
  const rg = filamentData().regels.filter(r => String(r.itemId) === String(id));
  const rollen = rg.reduce((s, r) => s + (Number(r.aantal) || 0), 0);
  const betaald = r2(rg.reduce((s, r) => s + (Number(r.bedrag) || 0), 0));
  const aankopen = rg.filter(r => Number(r.bedrag) > 0).sort((a, b) => String(b.datum).localeCompare(String(a.datum)));
  const laatst = aankopen[0] ? { datum: aankopen[0].datum, leverancier: aankopen[0].leverancier || '' } : null;
  return { rollen, betaald, prijsPerRol: rollen > 0 ? r2(betaald / rollen) : null, laatst };
}

/**
 * Gemiddelde prijs van een filamentsoort voor de rekenhulp Marge: { perRol, perGram, gewicht }, of null zolang er geen
 * ingekochte rollen aan gekoppeld zijn of het rolgewicht ontbreekt. Alleen lezen; verandert niets.
 */
export function filamentPrijsPerGram(id) {
  const i = id ? filamentVan(id) : null;
  if (!i) return null;
  const t = filamentTotalen(i.id);
  const gewicht = Number(i.gewicht) || 0;
  if (!(t.prijsPerRol > 0) || !(gewicht > 0)) return null;
  return { perRol: t.prijsPerRol, perGram: t.prijsPerRol / gewicht, gewicht };
}

/** Soorten op of onder het minimum. */
export const filamentOnderMinimum = () => filamentData().items.filter(i => i.minimum != null && i.minimum > 0 && (Number(i.voorraad) || 0) <= i.minimum);

// ─── Betaling verdelen ─────────────────────────────────────────────────────

/**
 * Verdeelt het bedrag over de rijen: een rij met een eigen bedrag houdt dat, de rest gaat
 * naar rato van het aantal rollen naar de rijen zonder bedrag (bij 0 rollen: gelijk verdeeld).
 * Geeft [{ itemId, aantal, bedrag }] terug, bedragen positief.
 */
export function verdeelBedrag(totaal, rijen) {
  totaal = r2(Math.abs(Number(totaal) || 0));
  const rs = rijen.filter(r => r.itemId).map(r => ({ itemId: String(r.itemId), aantal: Math.max(0, Math.round(Number(r.aantal) || 0)),
    vast: r.bedrag === '' || r.bedrag == null ? null : r2(Math.abs(Number(String(r.bedrag).replace(',', '.')) || 0)) }));
  const vast = r2(rs.reduce((s, r) => s + (r.vast ?? 0), 0));
  const open = rs.filter(r => r.vast == null);
  let rest = r2(totaal - vast);
  const gewicht = open.reduce((s, r) => s + r.aantal, 0);
  open.forEach((r, n) => {
    if (n === open.length - 1) { r.vast = Math.max(0, rest); return; }
    const deel = Math.max(0, r2((totaal - vast) * (gewicht ? r.aantal / gewicht : 1 / open.length)));
    r.vast = deel; rest = r2(rest - deel);
  });
  return rs.map(r => ({ itemId: r.itemId, aantal: r.aantal, bedrag: r.vast ?? 0 }));
}

/** Stuks per soort die bij deze betaling eerder bij de voorraad zijn opgeteld (bij retour negatief). */
function opgeteldPerItem(txId) {
  const m = new Map();
  for (const r of filamentRegelsVanTx(txId)) if (r.opVoorraad) m.set(String(r.itemId), (m.get(String(r.itemId)) || 0) + (Number(r.aantal) || 0));
  return m;
}

/** Past de voorraad aan met het verschil tussen oud en nieuw (zo telt opnieuw opslaan nooit dubbel). */
function verwerkVerschil(oud, nieuw, tx) {
  const ids = new Set([...oud.keys(), ...nieuw.keys()]);
  const notitie = `${isFilamentRetour(tx) ? 'Retour' : 'Inkoop'} ${String(tx.datum).split('-').reverse().join('-')} ${String(tx.naam || '').slice(0, 30)}`;
  for (const id of ids) {
    const delta = (nieuw.get(id) || 0) - (oud.get(id) || 0);
    const i = filamentVan(id);
    if (!delta || !i) continue;
    const van = Number(i.voorraad) || 0;
    i.voorraad = Math.max(0, van + delta);
    logRegel(i, van, i.voorraad, notitie);
  }
}

/**
 * Slaat de verdeling van één 7030-betaling op. rijen = [{ itemId, aantal, bedrag? }].
 * Bij geld terug worden aantal en bedrag negatief opgeslagen. opVoorraad: rollen ook bij de voorraad optellen/afhalen.
 */
export function bewaarFilamentVerdeling(txId, rijen, opVoorraad) {
  const tx = alleTx().find(t => String(t.id) === String(txId));
  if (!tx || !isKoppelbaarFilament(tx)) return false;
  const retour = isFilamentRetour(tx);
  const teken = retour ? -1 : 1;
  const verdeeld = verdeelBedrag(tx.bedrag, rijen);
  const d = filamentData();
  const oud = opgeteldPerItem(tx.id);
  const nieuweRegels = verdeeld.map(r => ({ id: nieuwId('fr'), txId: tx.id, itemId: r.itemId, datum: tx.datum, leverancier: String(tx.naam || '').slice(0, 60),
    aantal: teken * r.aantal, bedrag: teken * r.bedrag, opVoorraad: !!opVoorraad }));
  const nieuw = new Map();
  for (const r of nieuweRegels) if (r.opVoorraad) nieuw.set(r.itemId, (nieuw.get(r.itemId) || 0) + r.aantal);
  d.regels = [...d.regels.filter(r => String(r.txId) !== String(tx.id)), ...nieuweRegels];
  verwerkVerschil(oud, nieuw, tx);
  bewaar();
  return true;
}

/** Haalt de koppeling van een betaling weg; rollen die toen bij de voorraad zijn opgeteld gaan er weer af. */
export function verwijderFilamentVerdeling(txId) {
  const tx = alleTx().find(t => String(t.id) === String(txId));
  const d = filamentData();
  const oud = opgeteldPerItem(txId);
  d.regels = d.regels.filter(r => String(r.txId) !== String(txId));
  if (tx) verwerkVerschil(oud, new Map(), tx);
  bewaar();
}

/**
 * Betalingen op 7030 die aandacht vragen in een jaar: { soort: 'filament' | 'filamentDeels', tx, reden }.
 * Wordt gebruikt in het overzicht "Niet te koppelen betalingen".
 */
export function filamentProblemen(jaar) {
  const uit = [];
  for (const t of filamentBetalingen()) {
    if (!String(t.datum || '').startsWith(String(jaar))) continue;
    const rg = filamentRegelsVanTx(t.id);
    const retour = isFilamentRetour(t);
    if (!rg.length) { uit.push({ soort: 'filament', tx: t, reden: retour ? 'Geld terug op 7030, nog niet over grondstoffen verdeeld' : 'Grondstof op 7030, nog niet over soorten verdeeld' }); continue; }
    const som = r2(rg.reduce((s, r) => s + Math.abs(Number(r.bedrag) || 0), 0));
    const verschil = r2(Math.abs(Number(t.bedrag) || 0) - som);
    if (Math.abs(verschil) > 0.01) uit.push({ soort: 'filamentDeels', tx: t, reden: `Verdeeld voor ${fmt(som)} van ${fmt(Math.abs(t.bedrag))}: ${fmt(Math.abs(verschil))} ${verschil > 0 ? 'niet verdeeld' : 'te veel verdeeld'}` });
  }
  return uit;
}

// ─── Knoppen bij een bankregel ─────────────────────────────────────────────

/** Klein knopje in een tabelrij (Bank, Dagboeken). */
export function filamentKnopHtml(t) {
  if (!isKoppelbaarFilament(t)) return '';
  const klaar = filamentRegelsVanTx(t.id).length > 0;
  return ` <button type="button" class="btn-details" style="margin-left:6px;padding:1px 8px;font-size:12px" title="Deze betaling over je grondstoffen verdelen" onclick="event.stopPropagation();openFilamentVerdelen('${esc(String(t.id))}')">Filament${klaar ? ' ✓' : ''}</button>`;
}

/** Blok in het detailpaneel van een boeking. */
export function filamentBlokHtml(t) {
  if (!isKoppelbaarFilament(t)) return '';
  const rg = filamentRegelsVanTx(t.id);
  return `<div class="dl-row"><span class="dl-key">Grondstof</span><span class="dl-val">${rg.length ? esc(rg.map(r => `${Math.abs(Number(r.aantal) || 0)}\u00d7 ${filamentNaam(filamentVan(r.itemId))}`).join(', ')) : 'nog niet verdeeld'}</span></div>
    <button type="button" class="btn" style="width:100%;justify-content:center;margin-top:var(--spacing-5)" onclick="sluitDrawer();openFilamentVerdelen('${esc(String(t.id))}')">${rg.length ? 'Grondstofverdeling wijzigen' : 'Grondstof verdelen'}</button>`;
}

// ─── Vensters ──────────────────────────────────────────────────────────────

let sluitVenster = null;
function toonVenster(html, breed = false) {
  sluitVenster?.();
  const laag = document.createElement('div');
  laag.className = 'pm-laag'; laag.id = 'fil-venster';
  laag.innerHTML = `<div class="pm-venster" role="dialog" aria-modal="true" style="max-width:${breed ? 820 : 520}px">${html}</div>`;
  document.body.appendChild(laag);
  const sluit = () => { document.removeEventListener('keydown', opToets, true); laag.remove(); if (sluitVenster === sluit) sluitVenster = null; };
  function opToets(e) { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); sluit(); } }
  document.addEventListener('keydown', opToets, true);
  laag.addEventListener('mousedown', e => { if (e.target === laag) sluit(); });
  laag.querySelectorAll('[data-fil-sluit]').forEach(k => k.addEventListener('click', sluit));
  sluitVenster = sluit;
}
export const sluitFilamentVenster = () => sluitVenster?.();

const kop = (titel, sub = '') => `<div class="pm-kop"><div><h3 style="margin:0">${titel}</h3>${sub ? `<div class="pm-sub">${sub}</div>` : ''}</div>
  <button type="button" class="pm-kruis" data-fil-sluit aria-label="Sluiten">×</button></div>`;

/** Venster om een soort toe te voegen of te wijzigen. */
export function openFilamentSoort(id = null) {
  const i = id ? filamentVan(id) : null;
  const v = i || { naam: '', materiaal: 'PLA', kleur: '', gewicht: 1000, voorraad: 0, minimum: '', notitie: '' };
  const veld = (k, label, type = 'text', extra = '') => `<label style="display:block;margin-bottom:10px;font-size:14px">${label}
    <input id="fil-${k}" type="${type}" value="${esc(v[k] ?? '')}" ${extra} style="display:block;width:100%;margin-top:4px"></label>`;
  toonVenster(`${kop(i ? 'Grondstof wijzigen' : 'Grondstof toevoegen')}
    <div class="pm-inhoud" style="padding:14px 20px">
      ${veld('naam', 'Naam (bijv. "PLA zwart 1 kg")', 'text', 'autofocus')}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">${veld('materiaal', 'Materiaal')}${veld('kleur', 'Kleur')}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">${veld('gewicht', 'Gewicht per rol (gram)', 'number', 'min="0" step="1"')}${veld('minimum', 'Minimum op voorraad (leeg = geen melding)', 'number', 'min="0" step="1"')}</div>
      ${i ? '' : veld('voorraad', 'Rollen nu op voorraad', 'number', 'min="0" step="1"')}
      ${veld('notitie', 'Notitie (bijv. merk of waar je het koopt)')}
    </div>
    <div class="pm-voet"><button type="button" class="btn" data-fil-sluit>Annuleren</button>
      ${i ? `<button type="button" class="btn" style="margin-right:auto" onclick="if(verwijderFilament('${esc(i.id)}'))sluitFilamentVenster()">Verwijderen</button>` : ''}
      <button type="button" class="btn btn-primary" onclick="bewaarFilamentSoort(${i ? `'${esc(i.id)}'` : 'null'})">Opslaan</button></div>`);
}

export function bewaarFilamentSoort(id) {
  const w = k => el(`fil-${k}`)?.value ?? '';
  const v = { naam: w('naam'), materiaal: w('materiaal'), kleur: w('kleur'), gewicht: w('gewicht'), minimum: w('minimum'), notitie: w('notitie') };
  if (!String(v.naam).trim()) { alert('Geef de grondstof een naam.'); return; }
  if (id) wijzigFilament(id, v); else voegFilamentToe({ ...v, voorraad: w('voorraad') });
  sluitFilamentVenster();
}

/** Logboek en betalingen van één soort. */
export function openFilamentHistorie(id) {
  const i = filamentVan(id);
  if (!i) return;
  const d = filamentData();
  const rg = d.regels.filter(r => String(r.itemId) === String(id)).sort((a, b) => String(b.datum).localeCompare(String(a.datum)));
  const log = d.log.filter(l => String(l.itemId) === String(id)).slice(0, 60);
  const dm = x => String(x || '').split('-').reverse().join('-');
  toonVenster(`${kop(esc(filamentNaam(i)), `${Number(i.voorraad) || 0} rollen op voorraad`)}
    <div class="pm-inhoud" style="padding:14px 20px">
      <h4 style="margin:0 0 6px">Betalingen</h4>
      ${rg.length ? `<table class="pm-tabel"><thead><tr><th>Datum</th><th>Leverancier</th><th style="text-align:right">Rollen</th><th style="text-align:right">Bedrag</th><th></th></tr></thead><tbody>
        ${rg.map(r => `<tr><td>${esc(dm(r.datum))}</td><td>${esc(r.leverancier || '—')}</td><td style="text-align:right">${Number(r.aantal) || 0}</td><td style="text-align:right">${fmt(r.bedrag)}</td>
          <td style="text-align:right"><button type="button" class="btn-details" onclick="openFilamentVerdelen('${esc(String(r.txId))}')">Wijzig</button></td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">Nog geen betalingen aan deze grondstof gekoppeld.</p>'}
      <h4 style="margin:16px 0 6px">Voorraad-logboek</h4>
      ${log.length ? `<table class="pm-tabel"><thead><tr><th>Datum</th><th style="text-align:right">Van</th><th style="text-align:right">Naar</th><th>Reden</th></tr></thead><tbody>
        ${log.map(l => `<tr><td>${esc(dm(l.datum))}</td><td style="text-align:right">${l.van}</td><td style="text-align:right">${l.naar}</td><td>${esc(l.reden || '')}</td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">Nog geen wijzigingen.</p>'}
    </div>
    <div class="pm-voet"><button type="button" class="btn" data-fil-sluit>Sluiten</button></div>`, true);
}

// Verdeel-venster
let fvTx = null, fvRijen = [];
const opties = gekozen => `<option value="">— kies grondstof —</option>${[...filamentData().items].sort((a, b) => filamentNaam(a).localeCompare(filamentNaam(b), 'nl'))
  .map(i => `<option value="${esc(i.id)}"${String(i.id) === String(gekozen) ? ' selected' : ''}>${esc(filamentNaam(i))}</option>`).join('')}<option value="__nieuw">+ Nieuwe grondstof…</option>`;

function fvRijenHtml() {
  return fvRijen.map((r, n) => `<tr>
    <td><select data-fv="itemId" data-n="${n}" onchange="fvKies(${n},this.value)" style="max-width:260px">${opties(r.itemId)}</select></td>
    <td style="text-align:right"><input data-fv="aantal" data-n="${n}" type="number" min="0" step="1" value="${esc(r.aantal)}" oninput="fvRekenen()" style="width:70px;text-align:right"></td>
    <td style="text-align:right"><input data-fv="bedrag" data-n="${n}" type="text" inputmode="decimal" placeholder="auto" value="${esc(r.bedrag)}" oninput="fvRekenen()" style="width:90px;text-align:right"></td>
    <td style="text-align:right" id="fv-uit-${n}"></td>
    <td style="text-align:right"><button type="button" class="btn-details" onclick="fvVerwijderRij(${n})" aria-label="Rij weghalen">×</button></td></tr>`).join('');
}
function fvLees() {
  document.querySelectorAll('#fv-rijen [data-fv]').forEach(x => { const r = fvRijen[Number(x.dataset.n)]; if (r) r[x.dataset.fv] = x.value; });
}
export function fvRekenen() {
  fvLees();
  if (!fvTx) return;
  const uit = verdeelBedrag(fvTx.bedrag, fvRijen);
  let n = 0;
  fvRijen.forEach((r, i) => { const c = el(`fv-uit-${i}`); if (c) c.textContent = r.itemId ? fmt(uit[n++]?.bedrag || 0) : ''; });
  const som = r2(uit.reduce((s, r) => s + r.bedrag, 0)), tot = r2(Math.abs(fvTx.bedrag));
  const s = el('fv-samen');
  if (s) s.innerHTML = Math.abs(som - tot) <= 0.01 ? `Verdeeld: <b>${fmt(som)}</b> ✓` : `Verdeeld: <b>${fmt(som)}</b> van ${fmt(tot)} <span class="neg">(${fmt(r2(tot - som))} ${som < tot ? 'nog niet verdeeld' : 'te veel'})</span>`;
}
export function fvKies(n, waarde) {
  fvLees();
  if (waarde === '__nieuw') {
    const naam = prompt('Naam van de nieuwe grondstof (bijv. "PLA zwart 1 kg"):', '');
    const item = naam && naam.trim() ? voegFilamentToe({ naam, gewicht: 1000 }, { opslaan: false }) : null;
    if (item) saveFilament();
    fvRijen[n].itemId = item ? item.id : '';
    const t = el('fv-rijen'); if (t) t.innerHTML = fvRijenHtml();
  } else fvRijen[n].itemId = waarde;
  fvRekenen();
}
export function fvRijToevoegen() { fvLees(); fvRijen.push({ itemId: '', aantal: '', bedrag: '' }); const t = el('fv-rijen'); if (t) t.innerHTML = fvRijenHtml(); fvRekenen(); }
export function fvVerwijderRij(n) { fvLees(); fvRijen.splice(n, 1); if (!fvRijen.length) fvRijen.push({ itemId: '', aantal: '', bedrag: '' }); const t = el('fv-rijen'); if (t) t.innerHTML = fvRijenHtml(); fvRekenen(); }

/** Venster om één 7030-betaling over filamentsoorten te verdelen. */
export function openFilamentVerdelen(txId) {
  const t = alleTx().find(x => String(x.id) === String(txId));
  if (!t || !isKoppelbaarFilament(t)) return;
  fvTx = t;
  const R = isFilamentRetour(t);
  const bestaand = filamentRegelsVanTx(t.id);
  fvRijen = bestaand.length
    ? bestaand.map(r => ({ itemId: String(r.itemId), aantal: String(Math.abs(Number(r.aantal) || 0)), bedrag: String(Math.abs(Number(r.bedrag) || 0)) }))
    : [{ itemId: '', aantal: '', bedrag: '' }];
  const aan = bestaand.length ? bestaand.some(r => r.opVoorraad) : true;
  toonVenster(`${kop(R ? 'Retour grondstof verdelen' : 'Grondstof verdelen', `${R ? 'Geld terug · ' : ''}${esc(t.datum)} · ${esc(t.naam || '—')} · <b>${fmt(Math.abs(t.bedrag))}</b>${t.omschr ? ' · ' + esc(String(t.omschr).slice(0, 50)) : ''}`)}
    <div class="pm-inhoud" style="padding:14px 20px">
      <p class="muted" style="font-size:14px;margin:0 0 10px">${R ? 'Voor welke grondstof kreeg je geld terug, en hoeveel rollen stuurde je terug? Vul 0 rollen in als je alleen geld terugkreeg.' : 'Welke rollen zaten in deze bestelling? Laat het bedrag leeg om het naar rato van het aantal rollen te verdelen (bijv. verzendkosten gaan dan mee).'}</p>
      <table class="pm-tabel"><thead><tr><th>Grondstof</th><th style="text-align:right">${R ? 'Teruggestuurd' : 'Rollen'}</th><th style="text-align:right">Bedrag</th><th style="text-align:right">Wordt</th><th></th></tr></thead>
        <tbody id="fv-rijen">${fvRijenHtml()}</tbody></table>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:10px;flex-wrap:wrap">
        <button type="button" class="btn btn-sm" onclick="fvRijToevoegen()">+ Grondstof</button>
        <div id="fv-samen" style="font-size:14px"></div></div>
      <label style="display:flex;gap:8px;align-items:flex-start;font-size:14px;margin:12px 0 0">
        <input type="checkbox" id="fv-voorraad" ${aan ? 'checked' : ''} style="margin-top:3px">
        <span>${R ? 'Teruggestuurde rollen van de voorraad afhalen' : 'Rollen bij de voorraad optellen'} <span class="muted">(laat uit als je de voorraad al zelf hebt bijgewerkt)</span></span></label>
      <p class="muted" style="font-size:13px;margin:10px 0 0">Dit is alleen je grondstoffenoverzicht. De betaling blijft op ${FILAMENT_REKENING} staan en telt als kosten in ${esc(String(t.datum).slice(0, 4))}.</p>
    </div>
    <div class="pm-voet"><button type="button" class="btn" data-fil-sluit>Annuleren</button>
      ${bestaand.length ? `<button type="button" class="btn" style="margin-right:auto" onclick="fvWeghalen()">Koppeling weghalen</button>` : ''}
      <button type="button" class="btn btn-primary" onclick="fvBewaar()">Opslaan</button></div>`, true);
  fvRekenen();
}

export function fvBewaar() {
  fvLees();
  if (!fvTx) return;
  const rijen = fvRijen.filter(r => r.itemId);
  if (!rijen.length) { alert('Kies minstens één grondstof.'); return; }
  if (blokkeerVergrendeld(fvTx.datum, 'wijzigen', 'Grondstofverdeling')) return;
  bewaarFilamentVerdeling(fvTx.id, rijen, !!el('fv-voorraad')?.checked);
  sluitFilamentVenster();
}
export function fvWeghalen() {
  if (!fvTx || blokkeerVergrendeld(fvTx.datum, 'weghalen', 'Grondstofverdeling') || !confirm('De koppeling van deze betaling weghalen? Rollen die toen bij de voorraad zijn opgeteld, gaan er weer af.')) return;
  verwijderFilamentVerdeling(fvTx.id);
  sluitFilamentVenster();
}

// ─── Pagina ────────────────────────────────────────────────────────────────

let paginaJaar = null;
export function zetFilamentJaar(j) { paginaJaar = j; renderFilament(); }

export function renderFilament() {
  const doel = el('filament-inhoud');
  if (!doel) return;
  const d = filamentData();
  const jaar = paginaJaar || String(lopendJaar());
  const items = [...d.items].sort((a, b) => filamentNaam(a).localeCompare(filamentNaam(b), 'nl'));
  const rollen = items.reduce((s, i) => s + (Number(i.voorraad) || 0), 0);
  const betalingen = filamentBetalingen().sort((a, b) => String(b.datum).localeCompare(String(a.datum)));
  const jaren = [...new Set([...betalingen.map(t => String(t.datum).slice(0, 4)), jaar])].filter(Boolean).sort().reverse();
  const vanJaar = betalingen.filter(t => String(t.datum).startsWith(jaar));
  const netto = r2(vanJaar.reduce((s, t) => s + (isFilamentRetour(t) ? -1 : 1) * Math.abs(Number(t.bedrag) || 0), 0));
  const open = vanJaar.filter(t => !filamentRegelsVanTx(t.id).length).length;
  const onder = new Set(filamentOnderMinimum().map(i => i.id));
  const dm = x => x ? String(x).split('-').reverse().join('-') : '—';

  const rijen = items.map(i => {
    const t = filamentTotalen(i.id);
    const sub = [i.materiaal, i.gewicht ? `${i.gewicht} g` : ''].filter(Boolean).join(' · ');
    return `<tr>
      <td style="min-width:150px"><b>${esc(filamentNaam(i))}</b>${onder.has(i.id) ? ' <span class="badge badge-amber">bijna op</span>' : ''}${sub || i.notitie ? `<div class="muted" style="font-size:12px">${esc([sub, i.notitie].filter(Boolean).join(' · '))}</div>` : ''}</td>
      <td style="text-align:right;white-space:nowrap">
        <input type="number" min="0" step="1" value="${Number(i.voorraad) || 0}" aria-label="Rollen op voorraad" style="width:64px;text-align:right" onchange="zetFilamentVoorraad('${esc(i.id)}',this.value)">
        <button type="button" class="btn btn-sm" ${Number(i.voorraad) > 0 ? '' : 'disabled'} onclick="rolOp('${esc(i.id)}')" title="Eén rol opgebruikt">Rol op</button></td>
      <td style="text-align:right">${i.minimum != null ? i.minimum : '—'}</td>
      <td style="text-align:right">${t.rollen}</td>
      <td style="text-align:right">${t.prijsPerRol != null ? fmt(t.prijsPerRol) : '—'}</td>
      <td style="white-space:nowrap">${t.laatst ? `${esc(dm(t.laatst.datum))}<div class="muted" style="font-size:12px">${esc(t.laatst.leverancier)}</div>` : '—'}</td>
      <td style="text-align:right;white-space:nowrap"><button type="button" class="btn-details" onclick="openFilamentHistorie('${esc(i.id)}')">Historie</button>
        <button type="button" class="btn-details" onclick="openFilamentSoort('${esc(i.id)}')">Wijzig</button></td></tr>`;
  }).join('');

  const betRijen = vanJaar.map(t => {
    const rg = filamentRegelsVanTx(t.id);
    const R = isFilamentRetour(t);
    return `<tr><td style="white-space:nowrap">${esc(dm(t.datum))}</td>
      <td>${esc(t.naam || '—')}${t.omschr ? `<div class="muted" style="font-size:12px">${esc(String(t.omschr).slice(0, 50))}</div>` : ''}</td>
      <td style="text-align:right;white-space:nowrap">${R ? '<span class="badge badge-amber">retour</span> +' : ''}${fmt(Math.abs(t.bedrag))}</td>
      <td style="font-size:13px;min-width:140px">${rg.length ? esc(rg.map(r => `${Math.abs(Number(r.aantal) || 0)}× ${filamentNaam(filamentVan(r.itemId))}`).join(', ')) : '<span class="muted">nog niet verdeeld</span>'}</td>
      <td style="text-align:right"><button type="button" class="btn-details" onclick="openFilamentVerdelen('${esc(String(t.id))}')">${rg.length ? 'Wijzig' : 'Verdeel'}</button></td></tr>`;
  }).join('');

  doel.innerHTML = `
    <div class="card" style="margin-bottom:var(--spacing-4);padding:var(--spacing-3) var(--spacing-4)">
      <div style="display:flex;gap:24px;flex-wrap:wrap;align-items:center">
        <div><div class="muted" style="font-size:12px">Soorten</div><b>${items.length}</b></div>
        <div><div class="muted" style="font-size:12px">Rollen op voorraad</div><b>${rollen}</b></div>
        <div><div class="muted" style="font-size:12px">Betaald op ${FILAMENT_REKENING} in ${esc(jaar)}</div><b>${fmt(netto)}</b></div>
        <div><div class="muted" style="font-size:12px">Nog te verdelen</div><b>${open}</b></div>
        <span style="flex:1"></span>
        <button type="button" class="btn btn-primary btn-sm" onclick="openFilamentSoort()">+ Grondstof toevoegen</button>
      </div>
      <p class="muted" style="font-size:13px;margin:8px 0 0">Dit zijn je grondstoffen: betalingen op ${FILAMENT_REKENING} tellen als kosten in het jaar dat je betaalt (in de aangifte bij Inkoop). Het staat niet op de balans en niet in je handelsvoorraad; deze lijst is alleen je eigen overzicht.</p>
    </div>
    <div class="section-head"><div class="section-titel">Grondstoffen op voorraad</div></div>
    <div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact">
      <thead><tr><th>Grondstof</th><th style="text-align:right">Rollen</th><th style="text-align:right">Minimum</th><th style="text-align:right">Ingekocht</th><th style="text-align:right">Gem. per rol</th><th>Laatst gekocht</th><th></th></tr></thead>
      <tbody>${rijen || `<tr><td colspan="7" class="muted" style="padding:16px">Nog geen grondstoffen. Voeg een soort toe, of kies "+ Nieuwe grondstof…" bij het verdelen van een betaling.</td></tr>`}</tbody></table></div></div>
    <div class="section-head" style="display:flex;align-items:center;gap:10px"><div class="section-titel">Betalingen op ${FILAMENT_REKENING}</div>
      <select onchange="zetFilamentJaar(this.value)" aria-label="Jaar">${jaren.map(y => `<option${y === jaar ? ' selected' : ''}>${esc(y)}</option>`).join('')}</select></div>
    <div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact">
      <thead><tr><th>Datum</th><th>Leverancier</th><th style="text-align:right">Bedrag</th><th>Grondstof</th><th></th></tr></thead>
      <tbody>${betRijen || `<tr><td colspan="5" class="muted" style="padding:16px">Geen betalingen op ${FILAMENT_REKENING} in ${esc(jaar)}. Zet een aankoop van grondstof in Bank op grootboekrekening ${FILAMENT_REKENING}; dan verschijnt hij hier.</td></tr>`}</tbody></table></div></div>`;
}
