// splitsen.js — één boeking splitsen in meerdere delen, elk met een eigen grootboekrekening.
//
// Voorbeeld: een AliExpress-betaling van € 100 waarvan € 60 inkoop (7000) en € 40 privé (601) is.
// Het totaal van de delen is altijd gelijk aan het oorspronkelijke bedrag, dus banksaldo en bankimport
// blijven kloppen (de bankimport herkent een gesplitste betaling aan de som).
//
// Deel 1 BLIJFT de oorspronkelijke boeking (zelfde id): daaraan blijven bonnetjes, gekoppelde facturen en
// gekoppelde artikelen hangen. De overige delen zijn nieuwe boekingen met dezelfde datum, naam en rekening.

import { state, grootboekNamen, saveTxData, saveHistTxData, kostenplaatsVan, zetKostenplaats, jaarIsVergrendeld, isBtwPlichtig } from './storage.js?v=20261211i';
import { esc, fmt, isInkomst, isUitgave } from './helpers.js?v=20261211i';
import { addToPendingQueue, syncPendingQueue, isSupabaseReady } from './supabase-client-v2.js?v=20261211i';
import { facturenBijBoeking, toegewezenBedrag } from './facturen.js?v=20261211i';
import { closeTx } from './bank.js?v=20261211i';

const el = id => document.getElementById(id);
const cent = n => Math.round((Number(n) || 0) * 100);
const euro = c => c / 100;

/** Zoekt een boeking in de huidige of historische lijst. */
function vind(id) {
  const t = state.TX.find(x => String(x.id) === String(id));
  if (t) return { tx: t, historisch: false };
  const h = state.HIST_TX.find(x => String(x.id) === String(id));
  return h ? { tx: h, historisch: true } : null;
}

/** Richting van een boeking: 'uit' (geld gaat weg) of 'in' (geld komt binnen). */
const richtingVan = t => (t.type === 'uitgave' || t.type === 'prive_opname' ? 'uit' : 'in');

/** Het type volgt uit de richting en de grootboekrekening (600/601 zijn privé), net als in het boekingsvenster. */
export function typeVoor(richting, gb) {
  if (richting === 'uit') return String(gb) === '601' ? 'prive_opname' : 'uitgave';
  return String(gb) === '600' ? 'prive_storting' : 'inkomst';
}

/** Welke grootboekrekeningen een deel mag krijgen: bij geld eruit geen 600 (privé-storting), bij geld erin geen 601. */
function gbKeuzes(richting) {
  const verboden = richting === 'uit' ? '600' : '601';
  return [...state.GROOTBOEK].filter(g => String(g.nummer) !== verboden)
    .sort((a, b) => String(a.nummer).localeCompare(String(b.nummer)));
}

/**
 * Controleert de delen en geeft een foutmelding terug, of null als alles klopt. Zuivere functie, zonder scherm.
 * delen: [{ bedragCent, gb }]; het totaal moet gelijk zijn aan het bedrag van de boeking.
 */
export function controleerSplitsing(tx, delen) {
  if (delen.length < 2) return 'Maak minstens twee delen.';
  if (delen.some(d => !(d.bedragCent > 0))) return 'Elk deel moet een bedrag boven nul hebben.';
  if (delen.some(d => !d.gb)) return 'Kies bij elk deel een grootboekrekening.';
  const som = delen.reduce((s, d) => s + d.bedragCent, 0);
  if (som !== cent(tx.bedrag)) return `De delen zijn samen ${fmt(euro(som))}, maar de betaling is ${fmt(tx.bedrag)}.`;
  const eerste = delen[0];

  // Facturen die aan deze betaling hangen: ze blijven aan deel 1 gekoppeld, dus dat moet groot genoeg zijn.
  const facturen = facturenBijBoeking(tx.id);
  const toegewezen = facturen.reduce((s, f) => s + cent(toegewezenBedrag(f, tx.id)), 0);
  if (toegewezen > eerste.bedragCent) {
    return `Aan deze betaling hangt een factuur voor ${fmt(euro(toegewezen))}. Maak deel 1 minstens zo groot, of koppel de factuur eerst los.`;
  }

  // Artikelen (Inkoop verwerken): die blijven aan deel 1 hangen, dat dan op 7000 moet staan en groot genoeg moet zijn.
  const regels = (state.ARTIKELREGELS?.inkopen || []).filter(r => String(r.txId) === String(tx.id));
  if (regels.length) {
    const regelCent = regels.reduce((s, r) => s + cent(r.bedrag), 0);
    if (String(eerste.gb) !== '7000') return 'Aan deze betaling hangen artikelen (Inkoop). Zet deel 1 op 7000, of haal de artikelen eerst weg via Inkoop → Koppeling weghalen.';
    if (regelCent > eerste.bedragCent + 1) {
      return `Aan deze betaling hangen artikelen voor ${fmt(euro(regelCent))}. Maak deel 1 minstens zo groot, of pas eerst de artikelen aan.`;
    }
  }
  return null;
}

/**
 * Voert de splitsing uit. Geeft { ok, tx, nieuw } of { ok:false, reden }.
 * Past alleen de boeking zelf aan en voegt de nieuwe delen toe; er wordt niets verwijderd.
 */
export function splitsBoekingNu(txId, delen) {
  const g = vind(txId);
  if (!g) return { ok: false, reden: 'Boeking niet gevonden.' };
  const { tx, historisch } = g;
  const fout = controleerSplitsing(tx, delen);
  if (fout) return { ok: false, reden: fout };

  const richting = richtingVan(tx);
  const maakDeel = (basis, d, nieuwId) => {
    const type = typeVoor(richting, d.gb);
    const deel = { ...basis, ...(nieuwId != null ? { id: nieuwId, bron: 'handmatig' } : {}),
      bedrag: euro(d.bedragCent), gb: String(d.gb), type, omschr: d.omschr != null ? String(d.omschr).trim() : (basis.omschr || '') };
    delete deel.btw_percentage; delete deel.btw_bedrag;
    // Btw alleen bij een zakelijk deel op een btw-plichtige datum; privé draagt nooit btw (zie saveTx).
    if ((isInkomst(deel) || isUitgave(deel)) && isBtwPlichtig(deel.datum) && tx.btw_percentage != null) {
      const pct = Number(tx.btw_percentage) || 0;
      deel.btw_percentage = pct;
      deel.btw_bedrag = pct > 0 ? Math.round((deel.bedrag * pct / (100 + pct)) * 100) / 100 : 0;
    }
    return deel;
  };

  const kp = kostenplaatsVan(tx.id);
  const eerste = maakDeel(tx, delen[0], null);
  const overige = delen.slice(1).map(d => maakDeel(tx, d, state.nxtTx++));

  if (historisch) {
    state.HIST_TX = state.HIST_TX.map(t => (String(t.id) === String(tx.id) ? eerste : t)).concat(overige);
    saveHistTxData();
  } else {
    state.TX = state.TX.map(t => (String(t.id) === String(tx.id) ? eerste : t)).concat(overige);
  }
  saveTxData();   // slaat ook de teller (nxtTx) op
  addToPendingQueue(eerste, 'update', historisch);
  for (const o of overige) { addToPendingQueue(o, 'create', historisch); if (kp) zetKostenplaats(o.id, kp); }
  if (isSupabaseReady()) syncPendingQueue().catch(err => console.warn('Supabase sync na splitsen mislukt (wordt opnieuw geprobeerd):', err));
  document.dispatchEvent(new Event('tx-opgeslagen'));
  window.hertekenHuidigePagina?.();
  return { ok: true, tx: eerste, nieuw: overige };
}

// ─── Venster ───────────────────────────────────────────────────────────────

let huidig = null;   // { tx, richting, rijen: [{ bedrag, gb, omschr }], opties }

/**
 * Opent het splitsvenster voor een boeking. opties.eersteBedrag vult deel 1 vooraf in;
 * opties.naKlaar wordt aangeroepen na het opslaan (bijvoorbeeld om een factuur aan deel 1 te koppelen).
 */
export function openSplitsen(txId, opties = {}) {
  const g = vind(txId);
  if (!g) return;
  const tx = g.tx;
  const richting = richtingVan(tx);
  const eerste = opties.eersteBedrag > 0 && cent(opties.eersteBedrag) < cent(tx.bedrag) ? euro(cent(opties.eersteBedrag)) : '';
  huidig = {
    tx, richting, opties,
    rijen: [
      { bedrag: eerste === '' ? '' : String(eerste).replace('.', ','), gb: String(tx.gb || ''), omschr: tx.omschr || '' },
      { bedrag: '', gb: '', omschr: tx.omschr || '' }
    ]
  };
  teken();
}

export function sluitSplitsen() { el('split-laag')?.remove(); huidig = null; }

function lees() {
  if (!huidig) return;
  huidig.rijen = huidig.rijen.map((r, i) => ({
    bedrag: i === huidig.rijen.length - 1 ? '' : (el(`split-b-${i}`)?.value ?? r.bedrag),
    gb: el(`split-g-${i}`)?.value ?? r.gb,
    omschr: el(`split-o-${i}`)?.value ?? r.omschr
  }));
}

const getal = v => { const n = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };

/** Bedrag in centen per rij; de laatste rij is altijd de rest, zodat het totaal nooit afwijkt. */
function bedragenCent() {
  const totaal = cent(huidig.tx.bedrag);
  const n = huidig.rijen.length;
  const eerdere = huidig.rijen.slice(0, n - 1).map(r => { const x = getal(r.bedrag); return Number.isFinite(x) ? cent(x) : 0; });
  return [...eerdere, totaal - eerdere.reduce((s, c) => s + c, 0)];
}

function teken() {
  if (!huidig) return;
  const { tx, richting } = huidig;
  const GB = grootboekNamen();
  const keuzes = gbKeuzes(richting);
  const optieHtml = sel => `<option value="">— kies —</option>` + keuzes.map(g =>
    `<option value="${esc(g.nummer)}"${String(g.nummer) === String(sel) ? ' selected' : ''}>${esc(g.nummer)} ${esc(g.naam)}</option>`).join('') +
    (sel && !keuzes.some(g => String(g.nummer) === String(sel)) && String(sel) !== (richting === 'uit' ? '600' : '601')
      ? `<option value="${esc(sel)}" selected>${esc(sel)} (niet in schema)</option>` : '');
  const n = huidig.rijen.length;
  const rijen = huidig.rijen.map((r, i) => {
    const laatste = i === n - 1;
    return `<tr>
      <td style="width:28px" class="muted">${i + 1}</td>
      <td>${laatste
        ? `<span id="split-rest" style="display:inline-block;min-width:90px;text-align:right;font-weight:600">—</span> <span class="muted" style="font-size:12px">rest</span>`
        : `<input id="split-b-${i}" value="${esc(r.bedrag)}" inputmode="decimal" placeholder="0,00" style="width:100px;text-align:right" aria-label="Bedrag deel ${i + 1}">`}</td>
      <td><select id="split-g-${i}" style="max-width:220px" aria-label="Grootboek deel ${i + 1}">${optieHtml(r.gb)}</select></td>
      <td><input id="split-o-${i}" value="${esc(r.omschr)}" placeholder="omschrijving" style="width:100%;min-width:120px" aria-label="Omschrijving deel ${i + 1}"></td>
      <td>${n > 2 && !laatste ? `<button type="button" class="pm-mini pm-mini-rood" data-split-weg="${i}" aria-label="Deel weg">×</button>` : ''}</td></tr>`;
  }).join('');

  el('split-laag')?.remove();
  const laag = document.createElement('div');
  laag.className = 'pm-laag'; laag.id = 'split-laag';
  laag.innerHTML = `<div class="pm-venster" role="dialog" aria-modal="true" style="max-width:820px">
    <div class="pm-kop"><div><h3 style="margin:0">Betaling splitsen</h3>
      <div class="pm-sub">${esc(tx.datum)} · ${esc(tx.naam || '—')} · <b>${fmt(tx.bedrag)}</b> · nu ${esc(tx.gb)} ${esc(GB[tx.gb] || '')}</div></div>
      <button type="button" class="pm-kruis" data-split-sluit aria-label="Sluiten">×</button></div>
    <div class="pm-inhoud">
      <p class="muted" style="font-size:14px;margin:0 0 10px">Verdeel de betaling over meerdere grootboekrekeningen, bijvoorbeeld inkoop (7000) en ${richting === 'uit' ? 'privé (601)' : 'privé (600)'}. Het laatste deel is steeds de rest, zodat het totaal gelijk blijft aan de bank.</p>
      <table class="pm-tabel"><thead><tr><th></th><th style="text-align:right">Bedrag</th><th>Grootboek</th><th>Omschrijving</th><th></th></tr></thead><tbody>${rijen}</tbody></table>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:12px;flex-wrap:wrap">
        <button type="button" class="btn btn-sm" data-split-plus>+ Deel</button>
        <div id="split-samen" style="font-size:14px"></div></div>
      <p class="muted" style="font-size:13px;margin:10px 0 0">Deel 1 blijft de oorspronkelijke boeking: bonnetjes, gekoppelde facturen en gekoppelde artikelen blijven daaraan hangen. De andere delen worden nieuwe boekingen met dezelfde datum, naam en rekening.</p>
      <div id="split-fout" style="font-size:13px;color:var(--semantic-danger-bright);min-height:16px;margin-top:8px"></div>
    </div>
    <div class="pm-voet"><button type="button" class="btn" data-split-sluit>Annuleren</button>
      <button type="button" class="btn btn-primary" id="split-ok">Splitsen</button></div></div>`;
  document.body.appendChild(laag);

  laag.addEventListener('mousedown', e => { if (e.target === laag) sluitSplitsen(); });
  laag.querySelectorAll('[data-split-sluit]').forEach(k => k.addEventListener('click', sluitSplitsen));
  laag.querySelector('[data-split-plus]').addEventListener('click', () => {
    lees(); huidig.rijen.splice(huidig.rijen.length - 1, 0, { bedrag: '', gb: '', omschr: huidig.tx.omschr || '' }); teken();
  });
  laag.querySelectorAll('[data-split-weg]').forEach(k => k.addEventListener('click', () => {
    lees(); huidig.rijen.splice(Number(k.dataset.splitWeg), 1); teken();
  }));
  laag.addEventListener('input', herreken);
  laag.addEventListener('change', herreken);
  el('split-ok').addEventListener('click', bewaar);
  laag.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); sluitSplitsen(); } });
  herreken();
  (el('split-b-0') || {}).focus?.();
}

function delenUitScherm() {
  lees();
  const c = bedragenCent();
  return huidig.rijen.map((r, i) => ({ bedragCent: c[i], gb: r.gb, omschr: r.omschr }));
}

function herreken() {
  if (!huidig) return;
  const delen = delenUitScherm();
  const rest = delen[delen.length - 1].bedragCent;
  if (el('split-rest')) el('split-rest').textContent = fmt(euro(rest));
  const doel = el('split-samen');
  if (doel) {
    doel.innerHTML = rest > 0
      ? `<span style="color:var(--green-text,#0a7d33)">${delen.length} delen · samen ${fmt(huidig.tx.bedrag)} · klopt</span>`
      : `<span style="color:var(--red-text,#c0392b)">De eerste delen zijn samen te groot; de rest moet boven nul blijven.</span>`;
  }
  const f = el('split-fout'); if (f) f.textContent = '';
}

function bewaar() {
  if (!huidig) return;
  const delen = delenUitScherm();
  const fout = el('split-fout');
  const melding = controleerSplitsing(huidig.tx, delen);
  if (melding) { fout.textContent = melding; return; }
  if (jaarIsVergrendeld(huidig.tx.datum) && !window.confirm(
    '🔒 Dit jaar is vergrendeld (aangifte ingediend).\n\nDeze splitsing verandert de verdeling over de rekeningen van dat jaar. Toch doorgaan?')) return;
  const { opties } = huidig;
  const txId = huidig.tx.id;
  const r = splitsBoekingNu(txId, delen);
  if (!r.ok) { fout.textContent = r.reden; return; }
  sluitSplitsen();
  opties.naKlaar?.(r);
}

/** Knop in het boekingsvenster: sluit dat venster en opent het splitsvenster voor de boeking die open stond. */
export function splitsBoeking() {
  const id = state.editTxId;
  if (id == null) return;
  closeTx();
  openSplitsen(id);
}
