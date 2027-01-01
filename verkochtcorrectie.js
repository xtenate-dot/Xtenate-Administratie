// Verkocht corrigeren: één compact lijstje om de verkochte aantallen van het lopende jaar
// in één keer recht te trekken (bijv. oudere Bol-orders die de Bol-API niet meer teruggeeft).
// Er verandert niets zonder jouw bevestiging, en alleen de artikelen die je aanpast.

import { blokkeerJaar } from './storage.js?v=20270101b';
import { state, saveCoversData } from './storage.js?v=20270101b';
import { saveCoverToSupabase, addToPendingQueue } from './supabase-client-v2.js?v=20270101b';
import { legVast } from './voorraadlog.js?v=20270101b';
import { leesBestellingen } from './bol.js?v=20270101b';
import { bolPerEan, eansVan } from './bolartikelen.js?v=20270101b';
import { esc, oudAantal, OUDE_VELDEN_JAAR } from './helpers.js?v=20270101b';
import { lopendJaar } from './jaren.js?v=20270101b';
import { toonVenster, sluitArtikelVenster } from './artikelregels.js?v=20270101b';

const el = id => document.getElementById(id);
const heel = v => { const s = String(v ?? '').trim(); if (s === '') return null; const n = Number(s.replace(',', '.')); return Number.isInteger(n) && n >= 0 ? n : NaN; };

/** Wat er nu als verkocht staat in het jaar (zelfde bron als de Voorraad-pagina). */
export const verkochtNu = (a, jaar = String(lopendJaar())) => Number(a.jaren?.[jaar]?.verkocht ?? oudAantal(a, jaar, 'verkoop')) || 0;

/** Bol-stuks van dit jaar per artikel (som over de gekoppelde EAN's). Null als er geen koppeling is. */
export function bolStuksPerArtikel(covers, bestellingen, jaar = String(lopendJaar())) {
  const perEan = new Map(bolPerEan(bestellingen || [], jaar).map(e => [e.ean, e.jaar]));
  const uit = new Map();
  for (const a of covers) { const eans = eansVan(a); if (eans.length) uit.set(String(a.id), eans.reduce((s, e) => s + (perEan.get(e) || 0), 0)); }
  return uit;
}

/**
 * Past de nieuwe verkochte aantallen toe. wijzigingen = [{ artikelId, nieuw }].
 * - verkocht van het jaar wordt `nieuw`; de eindstand van dat jaar schuift mee (alleen als die was vastgelegd);
 * - de huidige voorraad verandert alleen met voorraadMee (dan met het verschil, via het logboek);
 * - voor Bol-gekoppelde artikelen gelden de Bol-verkopen als verwerkt voor zover het nieuwe aantal ze dekt,
 *   zodat "Nieuwe Bol-verkopen" ze niet nog eens bovenop jouw getal telt (bolPerEanMap: ean → stuks dit jaar).
 * Geeft de gewijzigde artikelen terug. Slaat zelf niets op en praat niet met de cloud.
 */
export function pasVerkochtToe(wijzigingen, { voorraadMee = false, bolPerEanMap = null, jaar = String(lopendJaar()) } = {}) {
  const geraakt = [];
  for (const w of wijzigingen) {
    const a = (state.COVERS || []).find(x => String(x.id) === String(w.artikelId));
    if (!a || !Number.isInteger(w.nieuw) || w.nieuw < 0) continue;
    const oud = a.jaren?.[jaar] || {};
    const verkochtOud = verkochtNu(a, jaar);
    const delta = w.nieuw - verkochtOud;
    const bolKlopt = bolPerEanMap && eansVan(a).length;
    if (!delta && !bolKlopt) continue;
    if (delta) {
      const nieuwJaar = { ...oud, verkocht: w.nieuw };
      if (oud.eind != null && oud.eind !== '') nieuwJaar.eind = Number(oud.eind) - delta;
      a.jaren = { ...(a.jaren || {}), [jaar]: nieuwJaar };
      if (jaar === OUDE_VELDEN_JAAR && String(a.verkoop ?? '') === String(verkochtOud)) a.verkoop = w.nieuw;
      if (jaar === OUDE_VELDEN_JAAR) a.omzet2026 = w.nieuw;
      if (voorraadMee) {
        const van = Number(a.voorraad) || 0;
        a.voorraad = Math.max(0, van - delta);
        legVast({ artikelId: a.id, artikel: a.artikel, van, naar: a.voorraad, reden: 'Correctie', notitie: `Verkocht ${jaar} gecorrigeerd: ${verkochtOud} → ${w.nieuw}`, bron: 'verkocht corrigeren' });
      }
    }
    if (bolKlopt) {
      let ruimte = w.nieuw;   // zoveel verkopen heb je vastgelegd; Bol-stuks tellen als verwerkt tot dat aantal
      const bv = { ...(a.bolVerwerkt || {}) };
      for (const e of eansVan(a)) {
        const stuks = bolPerEanMap.get(e) || 0, dek = Math.min(stuks, ruimte);
        bv[e] = { ...(bv[e] || {}), [jaar]: dek }; ruimte -= dek;
      }
      a.bolVerwerkt = bv;
    }
    geraakt.push(a);
  }
  return geraakt;
}

// ─── Venster ───────────────────────────────────────────────────────────────

let bestellingen = null;
let zoek = '';
let invoer = new Map();   // artikelId → tekst in het veld

export async function openVerkochtCorrectie() {
  invoer = new Map(); zoek = '';
  try { bestellingen = await leesBestellingen(); } catch { bestellingen = null; }
  teken();
}

/** Eén regel over wat er van Bol is opgeslagen: aantal orders dit jaar en de oudste datum. */
export function bolOpslagTekst(best, jaar = String(lopendJaar())) {
  if (!best) return 'Bol-gegevens zijn nu niet beschikbaar.';
  const dit = best.filter(o => String(o.datum || '').startsWith(jaar)).sort((a, b) => String(a.datum).localeCompare(String(b.datum)));
  if (!dit.length) return `Er zijn nog geen Bol-orders van ${jaar} opgeslagen.`;
  const dm = d => String(d).split('-').reverse().join('-');
  return `Opgeslagen Bol-orders van ${jaar}: ${dit.length}, vanaf ${dm(dit[0].datum)}. Wat daarvoor verkocht is, moet je zelf meetellen.`;
}

function rijen() {
  const jaar = String(lopendJaar());
  const q = zoek.trim().toLowerCase();
  return [...(state.COVERS || [])].filter(a => !q || String(a.artikel).toLowerCase().includes(q))
    .sort((a, b) => String(a.artikel).localeCompare(String(b.artikel), 'nl')).map(a => ({ a, nu: verkochtNu(a, jaar) }));
}

function teken() {
  const jaar = String(lopendJaar());
  const lijst = rijen();
  toonVenster(`
    <div class="pm-kop"><div><h3 style="margin:0">Verkocht corrigeren ${esc(jaar)}</h3>
      <div class="pm-sub">Vul het totaal in dat je dit jaar verkocht hebt. Laat leeg wat goed is.</div></div>
      <button type="button" class="pm-kruis" data-ar-sluit aria-label="Sluiten">×</button></div>
    <div class="pm-inhoud" style="padding:14px 20px">
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
        <input type="search" id="vc-zoek" placeholder="Zoek artikel" value="${esc(zoek)}" oninput="vcZoek(this.value)" style="min-width:180px">
        <span class="muted" style="font-size:13px">${esc(bolOpslagTekst(bestellingen, jaar))}</span></div>
      <table class="pm-tabel"><thead><tr><th>Artikel</th><th style="text-align:right">Nu</th><th style="text-align:right">Nieuw totaal</th><th style="text-align:right">Verschil</th></tr></thead>
        <tbody id="vc-rijen">${lijst.map(({ a, nu }) => `<tr data-id="${esc(String(a.id))}"><td>${esc(a.artikel)}</td><td style="text-align:right">${nu}</td>
          <td style="text-align:right"><input type="text" inputmode="numeric" data-vc="${esc(String(a.id))}" value="${esc(invoer.get(String(a.id)) ?? '')}" placeholder="${nu}" oninput="vcInvoer(this)" style="width:72px;text-align:right"></td>
          <td style="text-align:right" id="vc-v-${esc(String(a.id))}"></td></tr>`).join('') || '<tr><td colspan="4" class="muted" style="padding:14px">Geen artikelen gevonden.</td></tr>'}</tbody></table>
      <label style="display:flex;gap:8px;align-items:flex-start;font-size:14px;margin:12px 0 0"><input type="checkbox" id="vc-voorraad" style="margin-top:3px">
        <span>Ook de huidige voorraad aanpassen <span class="muted">(met het verschil; staat dan in het logboek). Laat uit als je de voorraad al hebt geteld.</span></span></label>
      <p class="muted" style="font-size:13px;margin:10px 0 0">De eindstand van ${esc(jaar)} schuift mee als die was vastgelegd. Bij Bol-gekoppelde artikelen tellen de Bol-verkopen daarna als verwerkt, zodat ze niet nog een keer worden opgeteld.</p>
    </div>
    <div class="pm-voet"><span id="vc-samen" class="muted" style="margin-right:auto"></span><button type="button" class="btn" data-ar-sluit>Annuleren</button>
      <button type="button" class="btn btn-primary" id="vc-opslaan" onclick="vcOpslaan()" disabled>Opslaan</button></div>`, true);
  for (const { a, nu } of lijst) vcVerschil(String(a.id), nu);
  vcSamen();
}

function vcVerschil(id, nu) {
  const w = heel(invoer.get(id)), c = el(`vc-v-${id}`);
  if (!c) return;
  if (w == null) c.textContent = '';
  else if (Number.isNaN(w)) c.innerHTML = '<span class="neg">heel getal</span>';
  else { const d = w - nu; c.innerHTML = d ? `<b class="${d < 0 ? 'neg' : ''}">${d > 0 ? '+' : ''}${d}</b>` : '<span class="muted">0</span>'; }
}
function geldig() {
  const uit = []; let fout = false;
  for (const [id, t] of invoer) {
    const w = heel(t);
    if (w == null) continue;
    if (Number.isNaN(w)) { fout = true; continue; }
    const a = (state.COVERS || []).find(x => String(x.id) === id);
    if (a && w !== verkochtNu(a)) uit.push({ artikelId: id, nieuw: w });
  }
  return { uit, fout };
}
function vcSamen() {
  const { uit, fout } = geldig();
  const s = el('vc-samen'), k = el('vc-opslaan');
  if (s) s.textContent = fout ? 'Vul alleen hele getallen in (0 of hoger).' : uit.length ? `${uit.length} artikel${uit.length === 1 ? '' : 'en'} gewijzigd` : '';
  if (k) k.disabled = !uit.length || fout;
}
export function vcInvoer(inp) {
  const id = inp.dataset.vc;
  invoer.set(id, inp.value);
  const a = (state.COVERS || []).find(x => String(x.id) === id);
  vcVerschil(id, a ? verkochtNu(a) : 0); vcSamen();
}
export function vcZoek(v) {
  zoek = v;
  const pos = el('vc-zoek')?.selectionStart;
  teken();
  const z = el('vc-zoek'); if (z) { z.focus(); try { z.setSelectionRange(pos, pos); } catch { /* niet erg */ } }
}

export async function vcOpslaan() {
  const { uit, fout } = geldig();
  if (fout || !uit.length) return;
  const jaar = String(lopendJaar());
  const voorraadMee = !!el('vc-voorraad')?.checked;
  if (blokkeerJaar(jaar)) return;
  const naam = id => (state.COVERS || []).find(x => String(x.id) === String(id));
  const tekst = uit.map(w => { const a = naam(w.artikelId); const d = w.nieuw - verkochtNu(a); return `${a.artikel}: ${verkochtNu(a)} → ${w.nieuw} (${d > 0 ? '+' : ''}${d})${voorraadMee ? `, voorraad ${Number(a.voorraad) || 0} → ${Math.max(0, (Number(a.voorraad) || 0) - d)}` : ''}`; }).join('\n');
  if (!confirm(`Deze verkochte aantallen van ${jaar} aanpassen?\n\n${tekst}${voorraadMee ? '' : '\n\nDe huidige voorraad blijft zoals die is.'}`)) return;
  const bolMap = bestellingen ? new Map(bolPerEan(bestellingen, jaar).map(e => [e.ean, e.jaar])) : null;
  const geraakt = pasVerkochtToe(uit, { voorraadMee, bolPerEanMap: bolMap, jaar });
  saveCoversData();
  for (const a of geraakt) {
    try { if (!await saveCoverToSupabase(a)) addToPendingQueue(a, 'cover', false); } catch { addToPendingQueue(a, 'cover', false); }
  }
  sluitArtikelVenster();
  window.hertekenHuidigePagina?.();
}
