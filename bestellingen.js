// bestellingen.js — AliExpress/Alibaba-bestellingen plakken, naast de bank (GB 7000) en de artikelen leggen.
//
// Je plakt een lijst (datum; bestelnummer; product; aantal; totaal), de app zoekt de bijpassende bankbetaling
// en stelt een artikel voor. Je ziet eerst een voorbeeld; pas na "Verwerk" ontstaan de inkoopregels, op precies
// dezelfde manier als bij "Inkoop verwerken" (txId, bedrag uit de bank). Er verandert niets aan de bank zelf.

import { blokkeerVergrendeld } from './storage.js?v=20270101a';
import { state } from './storage.js?v=20270101a';
import { esc, fmt } from './helpers.js?v=20270101a';
import { lopendJaar } from './jaren.js?v=20270101a';
import { saveArtikelRegels } from './storage.js?v=20270101a';
import { inkoopBetalingen, toonVenster, regelsVanTx, verwerkVoorraadVerschil, naInkoopWijziging, nieuwId, artikelVan, r2, artikelRegelsLijst } from './artikelregels.js?v=20270101a';

const MAP_KEY = 'xtenate_bestel_artikel';
const DAG = 86400000;
let invoer = '';
let rijen = [];
let fouten = [];

// ─── Onthouden welk product bij welk artikel hoort (alleen in deze browser) ──
const sleutel = p => String(p || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 90);   // inclusief variant, anders lopen varianten door elkaar
const leesMap = () => { try { return JSON.parse(localStorage.getItem(MAP_KEY) || '{}') || {}; } catch { return {}; } };
const bewaarMap = m => { try { localStorage.setItem(MAP_KEY, JSON.stringify(m)); } catch { /* geen opslag: dan onthoudt hij het niet */ } };

// ─── Plakken en lezen ─────────────────────────────────────────────────────
/** "58,21", "€ 1.234,56", "58.21", "USD 16.90" → getal (komma of punt als decimaal, punt/komma als duizendtal). */
export function leesBedrag(tekst) {
  let s = String(tekst ?? '').replace(/EUR|USD|US\$|[€$\s ]/gi, '');
  if (!/\d/.test(s)) return NaN;
  const p = s.lastIndexOf('.'), k = s.lastIndexOf(',');
  if (p >= 0 && k >= 0) { const dec = Math.max(p, k); s = s.slice(0, dec).replace(/[.,]/g, '') + '.' + s.slice(dec + 1); }
  else if (p >= 0 || k >= 0) {
    const i = Math.max(p, k), na = s.slice(i + 1);
    s = (na.length === 3 && s.slice(0, i).length >= 1 && !/^0$/.test(s.slice(0, i))) ? s.replace(/[.,]/g, '') : s.slice(0, i).replace(/[.,]/g, '') + '.' + na;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function leesDatum(c) {
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(c);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(c);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** Eén regel → bestelling, of { fout }. Volgorde mag wisselen; herkend wordt op vorm. */
export function leesRegel(regel) {
  const cellen = regel.split(/\t|;|\|/).map(x => x.trim()).filter(x => x !== '');
  if (cellen.length < 3) return { fout: 'te weinig kolommen (datum; bestelnummer; product; aantal; totaal)' };
  let datum = null, bestelnr = '', aantal = null, totaal = NaN, valuta = 'EUR';
  const rest = [];
  const gewoneGetallen = [];
  for (const c of cellen) {
    if (!datum && leesDatum(c)) { datum = leesDatum(c); continue; }
    if (!bestelnr && /^\d{10,}$/.test(c)) { bestelnr = c; continue; }
    if (/^x?\s*\d{1,4}\s*(x|st|stuks)?$/i.test(c)) { gewoneGetallen.push(c); continue; }
    if (/(€|\$|EUR|USD)/i.test(c) || /^\d+[.,]\d{1,2}$/.test(c.replace(/\s/g, ''))) {
      if (/USD|\$/i.test(c)) valuta = 'USD';
      const b = leesBedrag(c); if (Number.isFinite(b)) { totaal = b; continue; }
    }
    rest.push(c);
  }
  if (gewoneGetallen.length) {
    aantal = parseInt(gewoneGetallen[0].replace(/\D/g, ''), 10);
    if (!Number.isFinite(totaal) && gewoneGetallen.length > 1) totaal = Number(gewoneGetallen[gewoneGetallen.length - 1].replace(/\D/g, ''));
  }
  // Twee tekstkolommen: de eerste is het product, de laatste (optioneel, kolom 6) de naam van het artikel in de app.
  const product = rest.length >= 2 ? rest[0] : (rest[0] || '');
  const artikel = rest.length >= 2 ? rest[rest.length - 1] : '';
  if (!datum) return { fout: 'geen datum gevonden (dd-mm-jjjj)' };
  if (!Number.isInteger(aantal) || aantal <= 0) return { fout: 'geen aantal gevonden' };
  if (!Number.isFinite(totaal) || totaal <= 0) return { fout: 'geen totaalbedrag gevonden' };
  return { datum, bestelnr, product, artikel, aantal, totaal: r2(totaal), valuta };
}

// ─── Bank zoeken ──────────────────────────────────────────────────────────
const ms = iso => Date.parse(iso + 'T00:00:00Z');
const vrijeBetalingen = () => inkoopBetalingen().filter(t => !regelsVanTx(t.id).length);
const bestaandeNrs = () => artikelRegelsLijst().inkopen.map(r => String(r.omschr || ''));

function zoekBetaling(o, gebruikt) {
  if (o.valuta !== 'EUR') return null;
  let beste = null, bestVerschil = Infinity;
  for (const t of vrijeBetalingen()) {
    if (gebruikt.has(String(t.id)) || Math.abs(Number(t.bedrag) - o.totaal) > 0.015) continue;
    const dagen = (ms(String(t.datum)) - ms(o.datum)) / DAG;
    if (dagen < -3 || dagen > 14) continue;
    if (Math.abs(dagen) < bestVerschil) { beste = t; bestVerschil = Math.abs(dagen); }
  }
  return beste;
}

// ─── Artikel voorstellen ──────────────────────────────────────────────────
const woorden = s => new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4));
function stelArtikelVoor(product, naam = '') {
  const onthouden = leesMap()[sleutel(product)];
  if (onthouden && artikelVan(onthouden)) return { id: String(onthouden), bron: 'onthouden' };
  if (naam) {
    const n = naam.trim().toLowerCase();
    const c = state.COVERS.find(x => String(x.artikel).trim().toLowerCase() === n);
    if (c) return { id: String(c.id), bron: 'uit je lijst' };
  }
  const pw = woorden(product);
  let beste = null, score = 0, gelijk = false;
  for (const c of state.COVERS) {
    const cw = woorden(`${c.artikel} ${c.zoekterm || ''}`);
    const s = [...pw].filter(w => cw.has(w)).length;
    if (s > score) { beste = c; score = s; gelijk = false; } else if (s === score && s > 0) gelijk = true;
  }
  return beste && score >= 1 && !gelijk ? { id: String(beste.id), bron: 'suggestie' } : { id: '', bron: '' };
}

// ─── Venster ──────────────────────────────────────────────────────────────
const cel = (id) => document.getElementById(id);

export function openBestellingenImport() {
  rijen = []; fouten = [];
  toonVenster(`
    <div class="pm-kop"><div><h3 style="margin:0">Bestellingen importeren</h3>
      <div class="pm-sub">Bestellingen van je leverancier naast je bankbetalingen en artikelen leggen</div></div>
      <button type="button" class="pm-kruis" data-ar-sluit aria-label="Sluiten">×</button></div>
    <div class="pm-inhoud">
      <p class="muted" style="font-size:14px;margin:0 0 8px">Plak hieronder één bestelling per regel, gescheiden door <b>;</b> of een tab (bijvoorbeeld uit Excel):<br>
        <code>datum; bestelnummer; product; aantal; totaalbedrag</code> en eventueel als zesde kolom de naam van het artikel<br>
        Bijvoorbeeld: <code>02-12-2026; 3078568939856378; Telefoonhoezen zwart; 4; 65,01</code>. Een bedrag in dollars (<code>USD 16,90</code>) mag ook; dan kies je zelf de betaling.</p>
      <textarea id="bi-invoer" rows="9" style="width:100%;font-family:monospace;font-size:13px" placeholder="02-12-2026; 3078568939856378; Telefoonhoezen zwart; 4; 65,01">${esc(invoer)}</textarea>
      <p class="muted" style="font-size:13px;margin:8px 0 0">Er wordt nog niets opgeslagen. Je ziet eerst een voorbeeld met de gevonden betaling en het voorgestelde artikel.</p>
    </div>
    <div class="pm-voet"><button type="button" class="btn" data-ar-sluit>Annuleren</button>
      <button type="button" class="btn btn-primary" onclick="biControleer()">Controleren</button></div>`, true);
}

export function biControleer() {
  invoer = cel('bi-invoer')?.value || '';
  const regels = invoer.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  rijen = []; fouten = [];
  const gebruikt = new Set(), nrs = bestaandeNrs();
  regels.forEach((r, i) => {
    if (/^\s*datum\b/i.test(r)) return;                      // kopregel
    const o = leesRegel(r);
    if (o.fout) { fouten.push(`Regel ${i + 1}: ${o.fout} — "${r.slice(0, 60)}"`); return; }
    const al = o.bestelnr && nrs.some(t => t.includes(o.bestelnr)) || rijen.some(x => o.bestelnr && x.bestelnr === o.bestelnr);
    const tx = al ? null : zoekBetaling(o, gebruikt);
    if (tx) gebruikt.add(String(tx.id));
    const a = stelArtikelVoor(o.product, o.artikel);
    if (o.artikel && a.bron !== 'uit je lijst' && a.bron !== 'onthouden') fouten.push(`Regel ${i + 1}: artikel "${o.artikel}" staat niet in je voorraad (bestelling wel gelezen)`);
    rijen.push({ ...o, al, txId: tx ? String(tx.id) : '', artikelId: a.id, bron: a.bron, ontvangen: false, aan: !al });
  });
  koppelSamenBetalingen(gebruikt);
  tekenVoorbeeld();
}

/** Tweede ronde: één betaling voor 2 tot 4 bestellingen (bij AliExpress vaak samen afgerekend), en kleine afwijkingen (koers, kosten). */
function koppelSamenBetalingen(gebruikt) {
  const dagen = (o, t) => (ms(String(t.datum)) - ms(o.datum)) / DAG;
  const zoek = (pool, k, doel, tol) => {
    const rec = (start, over, som, gekozen) => {
      if (over === 0) return Math.abs(som - doel) < tol ? gekozen : null;
      for (let i = start; i < pool.length; i++) { const r = rec(i + 1, over - 1, som + pool[i].totaal, [...gekozen, pool[i]]); if (r) return r; }
      return null;
    };
    return rec(0, k, 0, []);
  };
  for (const [tol, ks] of [[0.015, [1, 2, 3, 4]], [0.30, [1, 2]]]) {
    const vrij = vrijeBetalingen().filter(t => !gebruikt.has(String(t.id))).sort((a, b) => String(a.datum).localeCompare(String(b.datum)));
    for (const t of vrij) {
      for (const k of ks) {
        const pool = rijen.filter(o => !o.txId && !o.al && o.valuta === 'EUR' && dagen(o, t) >= -4 && dagen(o, t) <= 15);
        if (pool.length < k) break;
        const hit = zoek(pool, k, Number(t.bedrag), tol);
        if (hit) { hit.forEach(o => { o.txId = String(t.id); }); gebruikt.add(String(t.id)); break; }
      }
    }
  }
}

function betalingOpties(o, gekozen) {
  const jaar = o.datum.slice(0, 4);
  const lijst = vrijeBetalingen().filter(t => String(t.datum).startsWith(jaar) || String(t.id) === String(gekozen))
    .sort((a, b) => Math.abs(ms(String(a.datum)) - ms(o.datum)) - Math.abs(ms(String(b.datum)) - ms(o.datum)));
  return `<option value="">— kies betaling —</option>` + lijst.map(t =>
    `<option value="${esc(String(t.id))}"${String(t.id) === String(gekozen) ? ' selected' : ''}>${esc(String(t.datum).slice(8, 10) + '-' + String(t.datum).slice(5, 7))} · ${esc(String(t.naam || '').slice(0, 18))} · ${fmt(t.bedrag)}</option>`).join('');
}
const artikelOpties = sel => `<option value="">— geen artikel (overslaan) —</option>` +
  [...state.COVERS].sort((a, b) => String(a.artikel).localeCompare(String(b.artikel), 'nl'))
    .map(c => `<option value="${esc(String(c.id))}"${String(c.id) === String(sel) ? ' selected' : ''}>${esc(c.artikel)}</option>`).join('');

function tekenVoorbeeld() {
  const heeft = rijen.length > 0;
  toonVenster(`
    <div class="pm-kop"><div><h3 style="margin:0">Bestellingen importeren</h3>
      <div class="pm-sub" id="bi-sub"></div></div>
      <button type="button" class="pm-kruis" data-ar-sluit aria-label="Sluiten">×</button></div>
    <div class="pm-inhoud">
      ${fouten.length ? `<div style="font-size:13px;color:var(--amber-text,#b7791f);margin-bottom:10px"><b>Niet gelezen:</b><br>${fouten.map(esc).join('<br>')}</div>` : ''}
      ${heeft ? `<table class="pm-tabel" style="font-size:13px"><thead><tr><th></th><th>Bestelling</th><th>Betaling (GB 7000)</th><th>Artikel</th><th title="Al binnen? Dan gaan de stuks ook bij de voorraad">Binnen</th></tr></thead><tbody>
        ${rijen.map((o, i) => `<tr id="bi-r-${i}">
          <td><input type="checkbox" id="bi-aan-${i}" ${o.aan ? 'checked' : ''} ${o.al ? 'disabled' : ''} onchange="biZet(${i},'aan',this.checked)" aria-label="Verwerk deze bestelling"></td>
          <td>${esc(o.datum.slice(8, 10) + '-' + o.datum.slice(5, 7))} · ${o.aantal}× ${esc(o.product)}<div class="muted" style="font-size:12px">${esc(o.bestelnr || 'geen bestelnr')} · ${o.valuta === 'USD' ? 'USD ' + o.totaal.toFixed(2).replace('.', ',') : fmt(o.totaal)}</div>
            <div id="bi-s-${i}" style="font-size:12px"></div></td>
          <td><select id="bi-t-${i}" onchange="biZet(${i},'txId',this.value)" style="max-width:210px" ${o.al ? 'disabled' : ''}>${betalingOpties(o, o.txId)}</select></td>
          <td><select id="bi-a-${i}" onchange="biZet(${i},'artikelId',this.value)" style="max-width:190px" ${o.al ? 'disabled' : ''}>${artikelOpties(o.artikelId)}</select>
            <div class="muted" style="font-size:12px" id="bi-b-${i}">${o.bron ? esc(o.bron) : ''}</div></td>
          <td style="text-align:center"><input type="checkbox" id="bi-o-${i}" onchange="biZet(${i},'ontvangen',this.checked)" aria-label="Al ontvangen"></td></tr>`).join('')}
        </tbody></table>
        <p class="muted" style="font-size:13px;margin:10px 0 0">Vink <b>Binnen</b> alleen aan als de bestelling al is ontvangen en de stuks nog niet bij Voorraad staan (alleen voor betalingen van dit jaar). Het bedrag per stuk komt uit de bank, dus ook de verzendkosten zitten erin.</p>`
        : '<p class="muted">Er is geen bestelling herkend.</p>'}
    </div>
    <div class="pm-voet"><button type="button" class="btn" style="margin-right:auto" onclick="openBestellingenImport()">← Terug</button>
      <button type="button" class="btn" data-ar-sluit>Annuleren</button>
      <button type="button" class="btn btn-primary" id="bi-ok" onclick="biVerwerk()">Verwerk</button></div>`, true);
  biStatus();
}

export function biZet(i, veld, waarde) {
  const o = rijen[i]; if (!o) return;
  o[veld] = waarde;
  if (veld === 'artikelId') o.bron = '';
  if (veld === 'txId' && waarde && !o.aan && !o.al) o.aan = true;
  const b = cel(`bi-b-${i}`); if (b && veld === 'artikelId') b.textContent = '';
  if (veld === 'artikelId' && waarde) {          // zelfde product (zelfde titel én variant) zonder artikel: krijgt hetzelfde artikel
    rijen.forEach((x, j) => {
      if (j === i || x.al || x.artikelId || sleutel(x.product) !== sleutel(o.product)) return;
      x.artikelId = waarde; x.bron = 'zelfde product';
      const sel = cel(`bi-a-${j}`); if (sel) sel.value = waarde;
      const lab = cel(`bi-b-${j}`); if (lab) lab.textContent = 'zelfde product';
    });
  }
  biStatus();
}

/** Controle per rij en samenvatting onderaan; geeft de rijen die verwerkt kunnen worden. */
function biStatus() {
  const groepen = new Map();
  rijen.forEach((o, i) => { if (o.aan && !o.al && o.txId) { (groepen.get(o.txId) || groepen.set(o.txId, []).get(o.txId)).push(i); } });
  let klaar = 0, bedrag = 0;
  rijen.forEach((o, i) => {
    const s = cel(`bi-s-${i}`); if (!s) return;
    let tekst = '', kleur = 'var(--muted,#666)', ok = false;
    const tx = o.txId ? [...state.HIST_TX, ...state.TX].find(t => String(t.id) === o.txId) : null;
    const jaarTx = tx ? String(tx.datum).slice(0, 4) : '';
    const vk = cel(`bi-o-${i}`); if (vk) { vk.disabled = !tx || o.al || jaarTx !== String(lopendJaar()); if (vk.disabled) { vk.checked = false; o.ontvangen = false; } }
    if (o.al) tekst = 'al verwerkt (bestelnummer staat al bij een inkoop)';
    else if (!o.aan) tekst = 'wordt overgeslagen';
    else if (!tx) { tekst = 'kies de betaling'; kleur = 'var(--amber-text,#b7791f)'; }
    else if (!o.artikelId) { tekst = 'kies een artikel, of zet uit'; kleur = 'var(--amber-text,#b7791f)'; }
    else {
      const maten = groepen.get(o.txId).map(k => rijen[k]);
      const valutas = new Set(maten.map(m => m.valuta));
      const som = maten.reduce((x, m) => x + m.totaal, 0);
      if (valutas.size > 1) { tekst = 'bestellingen met verschillende valuta op één betaling kan niet'; kleur = 'var(--red-text,#c0392b)'; }
      else {
        ok = true;
        const afwijking = valutas.has('EUR') && Math.abs(som - Number(tx.bedrag)) > 0.015;
        tekst = `betaling ${fmt(tx.bedrag)}` + (maten.length > 1 ? ` · gedeeld met ${maten.length - 1} andere bestelling(en)` : '')
          + (valutas.has('USD') ? ' · bedrag volgt de bank (omgerekend)' : '')
          + (afwijking ? ` · bestellingen samen ${fmt(som)}, wijkt af: bedrag wordt naar de bank gerekend` : ' · klopt');
        if (afwijking) kleur = 'var(--amber-text,#b7791f)';
        else if (!valutas.has('USD')) kleur = 'var(--green-text,#0a7d33)';
      }
    }
    s.textContent = tekst; s.style.color = kleur;
    if (ok) { klaar++; bedrag += o.totaal; }
    o.klaar = ok;
  });
  const sub = cel('bi-sub'); if (sub) sub.textContent = `${rijen.length} bestelling${rijen.length === 1 ? '' : 'en'} gelezen · ${klaar} klaar om te verwerken`;
  const knop = cel('bi-ok'); if (knop) { knop.disabled = !klaar; knop.textContent = klaar ? `Verwerk ${klaar} bestelling${klaar === 1 ? '' : 'en'}` : 'Verwerk'; }
  return rijen.filter(o => o.klaar);
}

export async function biVerwerk() {
  const klaar = biStatus();
  if (!klaar.length) return;
  const perTx = new Map();
  klaar.forEach(o => (perTx.get(o.txId) || perTx.set(o.txId, []).get(o.txId)).push(o));
  const alleTx = [...state.HIST_TX, ...state.TX];
  const afwijkend = [...perTx].filter(([id, os]) => os[0].valuta === 'EUR' && Math.abs(os.reduce((x, o) => x + o.totaal, 0) - Number(alleTx.find(t => String(t.id) === id).bedrag)) > 0.015);
  if (afwijkend.length && !confirm(`${afwijkend.length} betaling(en) wijken af van het bedrag van de bestelling(en). Het bedrag van de bank wordt dan verdeeld over de stuks. Doorgaan?`)) return;
  const map = leesMap();
  if (blokkeerVergrendeld([...perTx.keys()].map(id => alleTx.find(t => String(t.id) === id)?.datum), 'koppelen', 'Inkoop')) return;
  let aantalRegels = 0, stuks = 0;
  for (const [txId, os] of perTx) {
    const tx = alleTx.find(t => String(t.id) === txId);
    if (regelsVanTx(txId).length) continue;                    // intussen al gekoppeld: niet overschrijven
    const som = os.reduce((x, o) => x + o.totaal, 0);
    let verdeeld = 0;
    const nieuwOpVoorraad = new Map();
    os.forEach((o, k) => {
      const bedrag = k === os.length - 1 ? r2(Number(tx.bedrag) - verdeeld) : r2(Number(tx.bedrag) * o.totaal / som);
      verdeeld += bedrag;
      const opVoorraad = !!o.ontvangen && String(tx.datum).slice(0, 4) === String(lopendJaar());
      artikelRegelsLijst().inkopen.push({ id: nieuwId('i'), artikelId: o.artikelId, datum: tx.datum, aantal: o.aantal, bedrag,
        omschr: `${o.bestelnr ? o.bestelnr + ' · ' : ''}${o.product}`.slice(0, 70), txId: String(tx.id), ...(opVoorraad ? { opVoorraad: true } : {}) });
      if (opVoorraad) nieuwOpVoorraad.set(String(o.artikelId), (nieuwOpVoorraad.get(String(o.artikelId)) || 0) + o.aantal);
      map[sleutel(o.product)] = String(o.artikelId);
      aantalRegels++; stuks += o.aantal;
    });
    if (nieuwOpVoorraad.size) await verwerkVoorraadVerschil(new Map(), nieuwOpVoorraad, tx);
  }
  bewaarMap(map);
  saveArtikelRegels();
  naInkoopWijziging();
  alert(`${aantalRegels} bestelling${aantalRegels === 1 ? '' : 'en'} verwerkt (${stuks} stuks). Je vindt ze terug bij de betaling en bij het artikel.`);
}
