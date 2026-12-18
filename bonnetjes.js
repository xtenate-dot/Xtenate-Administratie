// bonnetjes.js — bonnetjes en facturen als bijlage bij een boeking.
//
// De bestanden staan in IndexedDB van deze browser (niet in localStorage: te
// klein) en gaan daarnaast naar een PRIVÉ-opslag in je eigen Supabase-project
// (bucket "bonnetjes", per gebruiker afgeschermd), zodat telefoon en computer
// dezelfde bijlagen zien en ze niet kwijt zijn als de browser wordt gewist.
// Foto's worden verkleind tot een leesbare jpg; pdf's blijven zoals ze zijn.
// De koppeling loopt via het boekingnummer. Een back-up als bestand staat in
// Beheer: de fiscus wil de stukken zeven jaar zien.

import { state } from './storage.js?v=20261212p';
import { esc } from './helpers.js?v=20261212p';
import { getClient, heeftClient } from './supabase.js?v=20261212p';
import { nieuwPad, oudPad, padKandidaten } from './bonnetjespad.js?v=20261212p';
import { bevestig } from './dialoog.js?v=20261212p';

const DB_NAAM = 'xtenate_bonnetjes';
const MAX_PDF = 8 * 1024 * 1024;
const el = id => document.getElementById(id);

let db = null;
const perTx = new Map();     // txId -> [meta, ...]
let wachtend = [];           // bijlagen voor een boeking die nog geen nummer heeft
export let bonnetjesBeschikbaar = false;

const vraag = r => new Promise((ok, fout) => { r.onsuccess = () => ok(r.result); r.onerror = () => fout(r.error); });

function openDb() {
  return new Promise((ok, fout) => {
    if (typeof indexedDB === 'undefined') { fout(new Error('geen IndexedDB')); return; }
    const o = indexedDB.open(DB_NAAM, 1);
    o.onupgradeneeded = () => {
      const d = o.result;
      d.createObjectStore('meta', { keyPath: 'bid' });
      d.createObjectStore('blob', { keyPath: 'bid' });
    };
    o.onsuccess = () => ok(o.result);
    o.onerror = () => fout(o.error);
  });
}

function opslaanInMeta(m) {
  const lijst = perTx.get(String(m.txId)) || [];
  lijst.push(m);
  perTx.set(String(m.txId), lijst);
}

/** Opstarten: database openen en de lijst met bijlagen inlezen (zonder de bestanden zelf). */
export async function initBonnetjes() {
  try {
    db = await openDb();
    const alle = await vraag(db.transaction('meta').objectStore('meta').getAll());
    perTx.clear();
    alle.forEach(opslaanInMeta);
    bonnetjesBeschikbaar = true;
    setTimeout(() => synchroniseerBonnetjes(), 3000);
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch { /* niet erg */ }
  } catch (e) {
    console.warn('Bonnetjes niet beschikbaar:', e);
    bonnetjesBeschikbaar = false;
  }
}

export const aantalBonnetjes = txId => (perTx.get(String(txId)) || []).length;
export const heeftBonnetje = txId => aantalBonnetjes(txId) > 0;
export const totaalBonnetjes = () => [...perTx.values()].reduce((s, l) => s + l.length, 0);


// ─── Cloud (Supabase Storage + tabel bonnetjes) ────────────────────────────
// Alles hieronder is "best effort": lukt het niet (offline, niet ingelogd), dan
// blijft het bestand lokaal staan en probeert de volgende synchronisatie het opnieuw.

const WIS_KEY = 'xtenate_bonnetjes_wis';
let bezigMetSync = false;
let gebruikersId = null;

async function cloudClient() {
  if (!heeftClient()) return null;
  try {
    const sb = await getClient();
    if (!gebruikersId) {
      const { data } = await sb.auth.getUser();
      gebruikersId = data?.user?.id || null;
    }
    return gebruikersId ? sb : null;
  } catch { return null; }
}

// Bestaat de kolom "pad" in de tabel bonnetjes al? (bonnetjes_pad.sql). Zo niet, dan blijven nieuwe uploads op het
// oude pad staan, zodat een ander apparaat ze altijd kan vinden. null = nog niet gecontroleerd.
let padKolom = null;
async function controleerPadKolom(sb) {
  if (padKolom !== null) return padKolom;
  try { const { error } = await sb.from('bonnetjes').select('pad').limit(1); padKolom = !error; } catch { padKolom = false; }
  return padKolom;
}

/** Datum van de boeking of factuur waar de bijlage bij hoort (voor de map jaar/maand). */
function bijlageDatum(m) {
  const sleutel = String(m.txId);
  if (sleutel.startsWith('F-')) return (state.FACTUREN || []).find(f => 'F-' + f.id === sleutel)?.datum;
  return [...(state.TX || []), ...(state.HIST_TX || [])].find(t => String(t.id) === sleutel)?.datum;
}
const padVoorNieuw = m => nieuwPad(gebruikersId, m.bid, m.naam, bijlageDatum(m), m.toegevoegd);

// De wachtrij met te verwijderen bijlagen bewaart bid én pad. Oudere regels (alleen een bid) blijven werken.
const leesWis = () => { try { return (JSON.parse(localStorage.getItem(WIS_KEY)) || []).map(w => typeof w === 'string' ? { bid: w, pad: null } : w).filter(w => w && w.bid); } catch { return []; } };
const zetWis = l => { try { localStorage.setItem(WIS_KEY, JSON.stringify(l)); } catch { /* niet erg */ } };

async function zetMeta(m) {
  const t = db.transaction('meta', 'readwrite');
  t.objectStore('meta').put(m);
  await new Promise(ok => { t.oncomplete = ok; t.onerror = ok; t.onabort = ok; });
}

/** Zet één lokaal bestand in de cloud. Geeft true als dat gelukt is. */
async function uploadBijlage(sb, m) {
  try {
    const r = await vraag(db.transaction('blob').objectStore('blob').get(m.bid));
    if (!r) return false;
    // Nieuw pad (jaar/maand) zodra de kolom "pad" bestaat; anders het oude pad, dat elk apparaat kan vinden.
    const pad = (await controleerPadKolom(sb)) ? (m.pad || padVoorNieuw(m)) : oudPad(gebruikersId, m.bid);
    const up = await sb.storage.from('bonnetjes').upload(pad, r.blob, { contentType: m.type, upsert: true });
    if (up.error) return false;
    const { error } = await sb.from('bonnetjes').upsert({
      user_id: gebruikersId, bid: m.bid, tx_id: String(m.txId), naam: m.naam, type: m.type,
      grootte: m.grootte, toegevoegd: m.toegevoegd, ...(padKolom ? { pad } : {})
    }, { onConflict: 'user_id,bid' });
    if (error) return false;
    if (padKolom) m.pad = pad; else delete m.pad;
    m.cloud = true;
    await zetMeta(m);
    return true;
  } catch { return false; }
}

const metaVan = bid => alleBonnetjes().find(m => m.bid === bid) || { bid };

async function haalBlobUitCloud(bid) {
  const sb = await cloudClient();
  if (!sb) return null;
  try {
    // Eerst het opgeslagen pad, dan het oude pad (bijlagen van vóór de jaar/maand-mappen).
    for (const pad of padKandidaten(gebruikersId, metaVan(bid))) {
      const { data, error } = await sb.storage.from('bonnetjes').download(pad);
      if (error || !data) continue;
      const t = db.transaction('blob', 'readwrite');
      t.objectStore('blob').put({ bid, blob: data });
      await new Promise(ok => { t.oncomplete = ok; t.onerror = ok; t.onabort = ok; });
      return data;
    }
    return null;
  } catch { return null; }
}

/** Tijdelijke link (signed URL) naar een bijlage in Storage, of null. `download` geeft de bestandsnaam voor een download. */
export async function signedUrlVoor(bid, { download = false, seconden = 300 } = {}) {
  const sb = await cloudClient();
  if (!sb) return null;
  const m = metaVan(bid);
  try {
    for (const pad of padKandidaten(gebruikersId, m)) {
      const { data, error } = await sb.storage.from('bonnetjes').createSignedUrl(pad, seconden, download ? { download: m.naam || true } : undefined);
      if (!error && data?.signedUrl) return data.signedUrl;
    }
  } catch { /* geen link */ }
  return null;
}

/** Gelijktrekken met de cloud: ontbrekende bijlagen ophalen (alleen de gegevens), lokale uploaden, verwijderingen doorvoeren. */
export async function synchroniseerBonnetjes() {
  if (!bonnetjesBeschikbaar || bezigMetSync) return;
  bezigMetSync = true;
  try {
    const sb = await cloudClient();
    if (!sb) return;
    // 1. Eerst openstaande verwijderingen.
    let wis = leesWis();
    if (wis.length) {
      const over = [];
      for (const w of wis) {
        const a = await sb.storage.from('bonnetjes').remove(padKandidaten(gebruikersId, w));
        const b = await sb.from('bonnetjes').delete().eq('bid', w.bid);
        if (a.error || b.error) over.push(w);
      }
      zetWis(over);
      wis = over;
    }
    // 2. Wat staat er in de cloud?
    const heeftPad = await controleerPadKolom(sb);
    const { data: rijen, error } = await sb.from('bonnetjes').select(`bid, tx_id, naam, type, grootte, toegevoegd${heeftPad ? ', pad' : ''}`).limit(5000);
    if (error) return;
    const cloudBids = new Set(rijen.map(r => r.bid));
    const lokaal = await vraag(db.transaction('meta').objectStore('meta').getAll());
    const lokaalBids = new Set(lokaal.map(m => m.bid));
    let veranderd = false;
    // 3. In de cloud, hier nog niet: alleen de gegevens overnemen (het bestand volgt bij openen).
    for (const r of rijen) {
      if (lokaalBids.has(r.bid) || wis.some(w => w.bid === r.bid)) continue;
      const m = { bid: r.bid, txId: String(r.tx_id), naam: r.naam, type: r.type, grootte: r.grootte, toegevoegd: r.toegevoegd, cloud: true, ...(r.pad ? { pad: r.pad } : {}) };
      await zetMeta(m); opslaanInMeta(m); veranderd = true;
    }
    // 4. Hier wel, in de cloud niet: óf nog nooit geüpload (uploaden), óf elders verwijderd (hier ook weg).
    for (const m of lokaal) {
      if (cloudBids.has(m.bid)) {
        const rij = rijen.find(r => r.bid === m.bid);
        let wijzig = false;
        if (!m.cloud) { m.cloud = true; wijzig = true; }
        if (rij?.pad && m.pad !== rij.pad) { m.pad = rij.pad; wijzig = true; }   // elders verplaatst naar het nieuwe pad
        if (wijzig) await zetMeta(m);
        continue;
      }
      if (m.cloud === true && rijen.length) {
        const t = db.transaction(['meta', 'blob'], 'readwrite');
        t.objectStore('meta').delete(m.bid); t.objectStore('blob').delete(m.bid);
        await new Promise(ok => { t.oncomplete = ok; t.onerror = ok; t.onabort = ok; });
        for (const [k, l] of perTx) {
          const rest = l.filter(x => x.bid !== m.bid);
          if (rest.length) perTx.set(k, rest); else perTx.delete(k);
        }
        veranderd = true;
      } else if (m.cloud !== true) {
        await uploadBijlage(sb, m);
      }
    }
    if (veranderd) window.hertekenBankNaBonnetje && window.hertekenBankNaBonnetje();
  } catch (e) {
    console.warn('Bonnetjes synchroniseren mislukt:', e);
  } finally {
    bezigMetSync = false;
  }
}
window.synchroniseerBonnetjes = synchroniseerBonnetjes;

// ─── Bestand voorbereiden ──────────────────────────────────────────────────

function verkleinAfbeelding(bestand) {
  return new Promise((ok, fout) => {
    const url = URL.createObjectURL(bestand);
    const img = new Image();
    img.onload = () => {
      const schaal = Math.min(1, 1800 / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(img.width * schaal));
      cv.height = Math.max(1, Math.round(img.height * schaal));
      const cx = cv.getContext('2d');
      cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);   // transparante png's niet zwart
      cx.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      cv.toBlob(b => b ? ok(b) : fout(new Error('verkleinen mislukt')), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); fout(new Error('geen leesbare afbeelding')); };
    img.src = url;
  });
}

async function maakBijlage(bestand) {
  const naamBasis = String(bestand.name || 'bonnetje');
  if (bestand.type === 'application/pdf' || /\.pdf$/i.test(naamBasis)) {
    if (bestand.size > MAX_PDF) throw new Error(`${naamBasis} is groter dan 8 MB`);
    return { naam: naamBasis, type: 'application/pdf', blob: bestand };
  }
  if (/^image\//.test(bestand.type)) {
    const blob = await verkleinAfbeelding(bestand);
    return { naam: naamBasis.replace(/\.[^.]+$/, '') + '.jpg', type: 'image/jpeg', blob };
  }
  throw new Error(`${naamBasis}: alleen foto's en pdf's`);
}

async function schrijf(txId, bijlage) {
  const bid = `${txId}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const m = { bid, txId: String(txId), naam: bijlage.naam, type: bijlage.type, grootte: bijlage.blob.size, toegevoegd: new Date().toISOString() };
  const t = db.transaction(['meta', 'blob'], 'readwrite');
  t.objectStore('meta').put(m);
  t.objectStore('blob').put({ bid, blob: bijlage.blob });
  await new Promise((ok, fout) => { t.oncomplete = ok; t.onerror = () => fout(t.error); t.onabort = () => fout(t.error); });
  opslaanInMeta(m);
  cloudClient().then(sb => sb && uploadBijlage(sb, m));
  return m;
}

// ─── Het boekingsvenster ───────────────────────────────────────────────────

export function startModalBonnetjes() {
  wachtend = [];
  tekenModalBonnetjes();
}
export function sluitModalBonnetjes() { wachtend = []; }

const grootteTekst = n => n > 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

export function tekenModalBonnetjes() {
  const host = el('tx-bonnetjes');
  if (!host) return;
  if (!bonnetjesBeschikbaar) {
    host.innerHTML = '<span class="muted" style="font-size:13px">Bijlagen zijn in deze browser niet beschikbaar.</span>';
    return;
  }
  const txId = state.editTxId;
  const bestaand = txId != null ? (perTx.get(String(txId)) || []) : [];
  const rij = (naam, grootte, acties) => `<div style="display:flex;gap:8px;align-items:center;padding:4px 0;font-size:14px">
      <span aria-hidden="true">📎</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(naam)}</span>
      <span class="muted" style="font-size:12px">${grootteTekst(grootte)}</span>${acties}</div>`;
  host.innerHTML =
    bestaand.map(m => rij(m.naam, m.grootte,
      `<button type="button" class="btn btn-sm" onclick="openBonnetje('${esc(m.bid)}')">Openen</button>
       <button type="button" class="btn btn-sm" onclick="downloadBonnetje('${esc(m.bid)}')">Downloaden</button>
       <button type="button" class="btn btn-sm" onclick="verwijderBonnetje('${esc(m.bid)}')" aria-label="Bijlage ${esc(m.naam)} verwijderen">×</button>`)).join('') +
    wachtend.map((w, n) => rij(w.naam, w.blob.size,
      `<span class="muted" style="font-size:12px">wordt bewaard bij Opslaan</span>
       <button type="button" class="btn btn-sm" onclick="schrapWachtendBonnetje(${n})" aria-label="Bijlage ${esc(w.naam)} weghalen">×</button>`)).join('') +
    `<input type="file" id="tx-bonnetje-bestand" accept="image/*,application/pdf" multiple style="display:none" onchange="kiesBonnetjes(event)">
     <button type="button" class="btn btn-sm" style="margin-top:4px" onclick="document.getElementById('tx-bonnetje-bestand').click()">+ Bonnetje of factuur toevoegen</button>
     <div id="tx-bonnetje-fout" style="font-size:13px;color:var(--semantic-danger-bright);margin-top:4px"></div>`;
}

export async function kiesBonnetjes(ev) {
  const bestanden = [...(ev.target.files || [])];
  ev.target.value = '';
  const fouten = [];
  for (const b of bestanden) {
    try {
      const bijlage = await maakBijlage(b);
      if (state.editTxId != null) await schrijf(state.editTxId, bijlage);
      else wachtend.push(bijlage);
    } catch (e) { fouten.push(e.message || String(e)); }
  }
  tekenModalBonnetjes();
  if (fouten.length && el('tx-bonnetje-fout')) el('tx-bonnetje-fout').textContent = fouten.join(' · ');
  window.hertekenBankNaBonnetje && window.hertekenBankNaBonnetje();
}

/** Zet een bestand klaar als bijlage bij de boeking die nu in het venster openstaat; het wordt bewaard bij Opslaan. */
export async function voegWachtendToe(bestand) {
  if (!bonnetjesBeschikbaar) return;
  wachtend.push(await maakBijlage(bestand));
  tekenModalBonnetjes();
}

export function schrapWachtendBonnetje(n) { wachtend.splice(n, 1); tekenModalBonnetjes(); }

/** Aangeroepen door saveTx: de wachtende bijlagen krijgen nu het echte boekingnummer. */
export function bewaarWachtende(txId) {
  const lijst = wachtend;
  wachtend = [];
  if (!lijst.length || !bonnetjesBeschikbaar) return Promise.resolve();
  return (async () => {
    for (const b of lijst) {
      try { await schrijf(txId, b); } catch (e) { console.warn('Bijlage niet bewaard:', e); }
    }
    window.hertekenBankNaBonnetje && window.hertekenBankNaBonnetje();
  })();
}

/**
 * Opent een bijlage. Staat het bestand al op dit apparaat, dan gaat dat meteen (ook offline). Anders komt er een
 * tijdelijke link (signed URL, 5 minuten geldig) uit Supabase Storage en opent het bestand daarmee in een nieuw tabblad.
 */
export async function openBonnetje(bid) {
  // Het tabblad moet nu al open (telefoons blokkeren een tabblad dat pas na een wachttijd opent).
  const venster = window.open('', '_blank');
  const sluit = () => { try { venster && venster.close(); } catch { /* niet erg */ } };
  try {
    const r = await vraag(db.transaction('blob').objectStore('blob').get(bid));
    if (r && r.blob) {
      const url = URL.createObjectURL(r.blob);
      if (venster) venster.location.href = url; else window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return;
    }
    const link = await signedUrlVoor(bid);
    if (link) { if (venster) venster.location.href = link; else window.open(link, '_blank'); return; }
    const blob = await haalBlobUitCloud(bid);
    if (!blob) { sluit(); alert('Dit bestand is niet gevonden (en kon niet uit de cloud worden gehaald).'); return; }
    const url = URL.createObjectURL(blob);
    if (venster) venster.location.href = url; else window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { sluit(); alert('Openen mislukt: ' + (e.message || e)); }
}

/** Downloadt een bijlage met zijn eigen bestandsnaam (signed URL met download-naam, of het lokale bestand). */
export async function downloadBonnetje(bid) {
  try {
    const m = metaVan(bid);
    const link = await signedUrlVoor(bid, { download: true });
    const r = link ? null : await vraag(db.transaction('blob').objectStore('blob').get(bid));
    const blob = link ? null : (r ? r.blob : await haalBlobUitCloud(bid));
    if (!link && !blob) { alert('Dit bestand is niet gevonden (en kon niet uit de cloud worden gehaald).'); return; }
    const url = link || URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = m.naam || 'bijlage'; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    if (!link) setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (e) { alert('Downloaden mislukt: ' + (e.message || e)); }
}

export async function verwijderBonnetje(bid) {
  if (!confirm('Deze bijlage verwijderen? Dit kan niet ongedaan worden gemaakt.')) return;
  const metaVoorWis = metaVan(bid);
  const t = db.transaction(['meta', 'blob'], 'readwrite');
  t.objectStore('meta').delete(bid);
  t.objectStore('blob').delete(bid);
  await new Promise(ok => { t.oncomplete = ok; t.onerror = ok; t.onabort = ok; });
  for (const [k, l] of perTx) {
    const rest = l.filter(m => m.bid !== bid);
    if (rest.length) perTx.set(k, rest); else perTx.delete(k);
  }
  zetWis([...leesWis().filter(w => w.bid !== bid), { bid, pad: metaVoorWis?.pad || null }]);   // ook in de cloud verwijderen (bij de volgende kans)
  synchroniseerBonnetjes();
  tekenModalBonnetjes();
  window.hertekenBankNaBonnetje && window.hertekenBankNaBonnetje();
}

/** Regel voor het detailpaneel: de bijlagen van een boeking als links. */
export function bonnetjesRegelHtml(txId) {
  const l = perTx.get(String(txId)) || [];
  if (!l.length) return '';
  return `<div class="dl-row"><span class="dl-key">Bijlagen</span><span class="dl-val">${l.map(m =>
    `<a href="#" onclick="openBonnetje('${esc(m.bid)}');return false">📎 ${esc(m.naam)}</a>`).join('<br>')}</span></div>`;
}

// ─── Eenmalig overzetten naar Storage (nieuw pad) ───────────────────────────

/**
 * Telt waar de bijlagen nu staan: al op het nieuwe pad, nog op het oude pad in de cloud, of alleen op dit apparaat.
 * Geeft ook de cloud-bijlagen die dit apparaat niet kent (bijvoorbeeld van je telefoon).
 */
export async function bonnetjesStatus() {
  const sb = await cloudClient();
  const lokaal = db ? await vraag(db.transaction('meta').objectStore('meta').getAll()) : [];
  const uit = { totaal: lokaal.length, alleenLokaal: [], oudPad: [], nieuwPad: 0, alleenCloudOud: [], kolomOntbreekt: false, geenCloud: !sb };
  if (!sb) { uit.alleenLokaal = lokaal.filter(m => m.cloud !== true); return uit; }
  const heeftPad = await controleerPadKolom(sb);
  if (!heeftPad) { uit.kolomOntbreekt = true; uit.alleenLokaal = lokaal.filter(m => m.cloud !== true); return uit; }
  const { data: rijen, error } = await sb.from('bonnetjes').select('bid, tx_id, naam, type, grootte, toegevoegd, pad').limit(5000);
  if (error) { uit.geenCloud = true; return uit; }
  const perBid = new Map(rijen.map(r => [r.bid, r]));
  for (const m of lokaal) {
    const r = perBid.get(m.bid);
    if (!r) uit.alleenLokaal.push(m);
    else if (r.pad) uit.nieuwPad++;
    else uit.oudPad.push(m);
  }
  const lokaalBids = new Set(lokaal.map(m => m.bid));
  for (const r of rijen) if (!lokaalBids.has(r.bid)) { if (r.pad) uit.nieuwPad++; else uit.alleenCloudOud.push(r); }
  uit.totaal = lokaal.length + uit.alleenCloudOud.length + rijen.filter(r => !lokaalBids.has(r.bid) && r.pad).length;
  return uit;
}

/** Zet één bijlage die al in de cloud staat over van het oude naar het nieuwe pad. Kopie eerst; het oude bestand pas weg als alles klopt. */
async function verplaatsNaarNieuwPad(sb, m) {
  const oud = oudPad(gebruikersId, m.bid);
  const nieuw = padVoorNieuw(m);
  const kopie = await sb.storage.from('bonnetjes').copy(oud, nieuw);
  if (kopie.error && !/exist|duplicate/i.test(kopie.error.message || '')) return false;
  const { error } = await sb.from('bonnetjes').update({ pad: nieuw }).eq('bid', m.bid);
  if (error) return false;
  await sb.storage.from('bonnetjes').remove([oud]);   // lukt dit niet, dan blijft er alleen een ongebruikte kopie staan
  return nieuw;
}

/**
 * Knop in Beheer: bijlagen die alleen op dit apparaat staan uploaden naar Storage (nieuw pad) en bijlagen op het
 * oude pad verplaatsen naar jaar/maand. Eerst een duidelijke vraag; niets wordt verwijderd dat nog nodig is.
 */
export async function zetBonnetjesOverNaarStorage() {
  if (!bonnetjesBeschikbaar) { alert('Bijlagen zijn in deze browser niet beschikbaar.'); return; }
  const s = await bonnetjesStatus();
  if (s.geenCloud) { alert('Geen verbinding met Supabase (niet ingelogd of offline). Probeer het opnieuw als je bent ingelogd.'); return; }
  if (s.kolomOntbreekt) { alert('Eerst bonnetjes_pad.sql uitvoeren in Supabase (SQL Editor). Daarna werkt deze knop.'); return; }
  const aantal = s.alleenLokaal.length + s.oudPad.length + s.alleenCloudOud.length;
  if (!aantal) { alert(`Alles staat al goed: ${s.nieuwPad} bijlage${s.nieuwPad === 1 ? '' : 'n'} in Storage op het nieuwe pad.`); return; }
  const ok = await bevestig({
    titel: 'Bonnetjes overzetten naar Storage?',
    tekst: `${s.alleenLokaal.length} bijlage(n) staan alleen op dit apparaat en worden geüpload.<br>` +
      `${s.oudPad.length + s.alleenCloudOud.length} bijlage(n) staan in Storage op het oude pad en gaan naar de map jaar/maand.<br>` +
      `${s.nieuwPad} staan al goed.<br><br>Bestanden op dit apparaat blijven staan. Een bijlage op het oude pad wordt pas verwijderd nadat de kopie op het nieuwe pad staat en is vastgelegd.`,
    knop: 'Overzetten'
  });
  if (!ok) return;
  const sb = await cloudClient();
  const uit = { geupload: 0, verplaatst: 0, mislukt: 0 };
  for (const m of s.alleenLokaal) { if (await uploadBijlage(sb, m)) uit.geupload++; else uit.mislukt++; }
  for (const m of [...s.oudPad, ...s.alleenCloudOud.map(r => ({ bid: r.bid, txId: String(r.tx_id), naam: r.naam, type: r.type, toegevoegd: r.toegevoegd }))]) {
    const nieuw = await verplaatsNaarNieuwPad(sb, m);
    if (nieuw) {
      uit.verplaatst++;
      const lokaal = alleBonnetjes().find(x => x.bid === m.bid);
      if (lokaal) { lokaal.pad = nieuw; await zetMeta(lokaal); }
    } else uit.mislukt++;
  }
  alert(`Klaar: ${uit.geupload} geüpload, ${uit.verplaatst} verplaatst${uit.mislukt ? `, ${uit.mislukt} mislukt (probeer het later opnieuw; er is niets kwijtgeraakt)` : ''}.`);
  window.hertekenBankNaBonnetje && window.hertekenBankNaBonnetje();
}

// ─── Back-up als bestand ───────────────────────────────────────────────────

const naarDataUrl = blob => new Promise((ok, fout) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => fout(r.error); r.readAsDataURL(blob); });
const vanDataUrl = async url => (await fetch(url)).blob();

export async function downloadBonnetjesBackup() {
  if (!bonnetjesBeschikbaar) { alert('Bijlagen zijn in deze browser niet beschikbaar.'); return; }
  const metas = await vraag(db.transaction('meta').objectStore('meta').getAll());
  if (!metas.length) { alert('Er zijn nog geen bonnetjes om te bewaren.'); return; }
  const items = [];
  for (const m of metas) {
    const r = await vraag(db.transaction('blob').objectStore('blob').get(m.bid));
    const blob = r ? r.blob : await haalBlobUitCloud(m.bid);
    if (blob) items.push({ ...m, data: await naarDataUrl(blob) });
  }
  const bestand = new Blob([JSON.stringify({ soort: 'xtenate-bonnetjes', versie: 1, gemaakt: new Date().toISOString(), aantal: items.length, items })], { type: 'application/json' });
  const url = URL.createObjectURL(bestand);
  const a = document.createElement('a');
  a.href = url; a.download = `bonnetjes-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function kiesBonnetjesBackup() {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = 'application/json,.json';
  i.onchange = () => herstelBonnetjesUitBestand(i.files[0]);
  i.click();
}

async function herstelBonnetjesUitBestand(bestand) {
  if (!bestand) return;
  try {
    const o = JSON.parse(await bestand.text());
    if (o.soort !== 'xtenate-bonnetjes' || !Array.isArray(o.items)) throw new Error('Dit is geen bonnetjes-back-up.');
    let nieuw = 0;
    for (const it of o.items) {
      if (!it.bid || !it.data || perTx.get(String(it.txId))?.some(m => m.bid === it.bid)) continue;   // bestaat al
      const blob = await vanDataUrl(it.data);
      const m = { bid: it.bid, txId: String(it.txId), naam: it.naam, type: it.type, grootte: blob.size, toegevoegd: it.toegevoegd };
      const t = db.transaction(['meta', 'blob'], 'readwrite');
      t.objectStore('meta').put(m);
      t.objectStore('blob').put({ bid: it.bid, blob });
      await new Promise((ok, fout) => { t.oncomplete = ok; t.onerror = () => fout(t.error); t.onabort = () => fout(t.error); });
      opslaanInMeta(m);
      nieuw++;
    }
    alert(`${nieuw} bijlage${nieuw === 1 ? '' : 'n'} teruggezet${o.items.length - nieuw ? ` (${o.items.length - nieuw} stonden er al)` : ''}.`);
    window.hertekenBankNaBonnetje && window.hertekenBankNaBonnetje();
  } catch (e) { alert('Terugzetten mislukt: ' + (e.message || e)); }
}

Object.assign(window, {
  kiesBonnetjes, schrapWachtendBonnetje, openBonnetje, downloadBonnetje, verwijderBonnetje, zetBonnetjesOverNaarStorage,
  downloadBonnetjesBackup, kiesBonnetjesBackup
});

/** Voegt een bestand (foto of pdf) toe als bijlage bij een bestaande boeking. Gebruikt door de bonnetjes-scanner. */
export async function voegBonnetjeToe(txId, bestand) {
  if (!bonnetjesBeschikbaar) throw new Error('Bijlagen zijn in deze browser niet beschikbaar.');
  const bijlage = await maakBijlage(bestand);
  const m = await schrijf(txId, bijlage);
  window.hertekenBankNaBonnetje && window.hertekenBankNaBonnetje();
  return m;
}

/** Alle bijlagen (alleen de gegevens, niet de bestanden): [{ bid, txId, naam, type, toegevoegd }]. */
export const alleBonnetjes = () => [...perTx.values()].flat();

/** De bijlagen (gegevens) bij een sleutel: een boeking-id, of "F-<factuurid>" voor een factuur. */
export const bijlagenVan = sleutel => perTx.get(String(sleutel)) || [];

/** Het bestand zelf bij een bijlage (lokaal, anders uit de cloud). */
export async function bijlageBlob(bid) {
  try {
    const r = await vraag(db.transaction('blob').objectStore('blob').get(bid));
    return r ? r.blob : await haalBlobUitCloud(bid);
  } catch { return null; }
}
