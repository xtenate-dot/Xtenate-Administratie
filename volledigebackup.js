// volledigebackup.js — één bestand met de hele administratie, en dat bestand weer terugzetten.
//
// Export: de database levert alles in één keer (functie exporteer_volledige_backup), plus de paar instellingen die alleen
// in deze browser staan. Inlogsessie, AI-sleutel, koppel-adressen en banksessies gaan nooit mee.
// Terugzetten: bestand controleren → de database doet een volledige proef en draait die terug → jij typt TERUGZETTEN →
// veiligheidskopie (als download én in de cloud) → alles-of-niets terugzetten → schone herlaadbeurt.
// De SQL staat in volledige_backup.sql en moet één keer in Supabase gedraaid zijn.

import { getClient, heeftClient } from './supabase.js?v=20261224a';
import { esc } from './helpers.js?v=20261224a';
import { state, appDataStatus, duwOpenstaandeAppData } from './storage.js?v=20261224a';
import { wachtrijStatus, syncPendingQueue } from './supabase-client-v2.js?v=20261224a';
import { noteerBackupGedownload } from './backupstatus.js?v=20261224a';
import { CLOUD_KOPIE, verwerkHerstelmarkering } from './herstelmarker.js?v=20261224a';

const SOORT = 'xtenate-volledige-backup';
const MELDING = 'xtenate_herstel_melding';
const nl = iso => { const d = new Date(iso); return isNaN(d) ? 'onbekende datum' : d.toLocaleString('nl-NL', { dateStyle: 'short', timeStyle: 'short' }); };
const mb = n => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' kB' : (n / 1048576).toLocaleString('nl-NL', { maximumFractionDigits: 1 }) + ' MB';

// ─── Wat er uit deze browser mee mag ─────────────────────────────────────────

// Technische sleutels van dit ene apparaat: niet meenemen en niet terugzetten.
const NIET_MEE = new Set(['xtenate_pending_queue_v2', 'xtenate_appdata_vuil', 'xtenate_herstelpunten', 'xtenate_herstel_marker',
  'xtenate_eigenaar', 'xtenate_sync_aan', 'xtenate_logboek_wachtrij', 'xtenate_logboek_cloud_uit_tot', 'xtenate_bonnetjes_wis',
  'xtenate_net_geregistreerd', 'xtenate_uren_timer', 'xtenate_backup_laatst', 'xtenate_backup_weg', 'xtenate_laatste_backup',
  'xtenate_ai_proxy', 'xtenate_ai_weg', 'xtenate_ai_gebruik', 'xtenate_covers_voor_cloud', 'xtenate_filament_voor_cloud']);
// Wel in het bestand, maar bij terugzetten blijft het logboek van nu staan.
const NIET_TERUG = new Set(['xtenate_logboek']);

/** Sleutels, wachtwoorden, sessies en koppel-adressen: herkend aan de naam én aan de inhoud. */
export function isGeheim(sleutel, waarde = '') {
  return !/^xtenate_/.test(sleutel) || /api_?key|token|secret|geheim|wachtwoord|password|_auth|sessi|sync_url|bank_state/i.test(sleutel)
    || /sk-ant-|sb_secret_|-----BEGIN|eyJ[\w-]{10,}\.eyJ[\w-]{10,}\./.test(String(waarde));
}

function browserSleutels() {
  const uit = [];
  for (let i = 0; i < localStorage.length; i++) uit.push(localStorage.key(i));
  return uit.filter(Boolean).sort();
}

/** Instellingen die alleen in deze browser staan (of een lijst die nog nooit in de cloud heeft gestaan). */
export function lokaalDeel(cloudSleutels) {
  const inCloud = new Set(cloudSleutels);
  const uit = {};
  for (const k of browserSleutels()) {
    const w = localStorage.getItem(k);
    if (NIET_MEE.has(k) || k.startsWith('xtenate_startset_') || isGeheim(k, w)) continue;
    if (k in CLOUD_KOPIE && (CLOUD_KOPIE[k] === null || inCloud.has(CLOUD_KOPIE[k]))) continue;
    uit[k] = w;
  }
  return uit;
}

async function controlegetal(cloud, lokaal) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([cloud, lokaal])));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function sqlOntbreekt(e) {
  return e?.code === 'PGRST202' || e?.code === '42883' || /could not find the function|schema cache/i.test(String(e?.message || ''));
}
const uitleg = e => sqlOntbreekt(e)
  ? 'De database kent deze functie nog niet. Draai eerst volledige_backup.sql in Supabase (SQL Editor) en probeer het opnieuw.'
  : e?.code === '57014' ? 'De database had er te lang voor nodig en is gestopt.' : String(e?.message || e).slice(0, 220);

// ─── Export ──────────────────────────────────────────────────────────────────

/** Eerst alles versturen wat nog openstaat; geeft het aantal dat daarna nog niet in de cloud staat. */
async function nogNietVerstuurd() {
  try { if (wachtrijStatus().open) await syncPendingQueue(); await duwOpenstaandeAppData(); } catch { /* telling hieronder zegt genoeg */ }
  const w = wachtrijStatus(), a = appDataStatus();
  return { open: w.open + a.open, vast: w.vastgelopen + a.vastgelopen };
}

/** Bouwt het back-upbestand. Gooit een fout als er iets ontbreekt; een halve back-up bestaat niet. */
export async function maakBackupbestand() {
  if (!heeftClient()) throw new Error('Je bent niet verbonden met de cloud. Log in en probeer het opnieuw.');
  const sb = await getClient();
  const { data, error } = await sb.rpc('exporteer_volledige_backup');
  if (error) throw error;
  if (!data || !Array.isArray(data.boekingen) || !Array.isArray(data.app_data)) throw new Error('De database gaf een onvolledig antwoord.');
  const lokaal = lokaalDeel(data.app_data.map(r => r.sleutel));
  // Door JSON heen, zodat het controlegetal klopt met wat er straks uit het bestand gelezen wordt.
  const cloud = JSON.parse(JSON.stringify(data));
  const pakket = { soort: SOORT, versie: 2, gemaakt: cloud.gemaakt, controlegetal: await controlegetal(cloud, lokaal), cloud, lokaal };
  const stempel = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '');
  return { pakket, tekst: JSON.stringify(pakket), stempel };
}

function bewaarAls(tekst, naam) {
  const url = URL.createObjectURL(new Blob([tekst], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = naam;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ─── Venster ─────────────────────────────────────────────────────────────────

function toon(titel, inhoud, knoppen = '<button class="btn" onclick="sluitVolledigeBackup()">Sluiten</button>') {
  let l = document.getElementById('volbackup-laag');
  if (!l) { l = document.createElement('div'); l.id = 'volbackup-laag'; l.className = 'pm-laag'; document.body.appendChild(l); }
  l.style.display = 'flex';
  l.innerHTML = `<div class="pm-venster" style="max-width:600px" role="dialog" aria-label="${esc(titel)}">
    <div class="pm-kop"><div><h3>${esc(titel)}</h3></div></div>
    <div class="pm-inhoud" style="padding:16px 20px;font-size:14px">${inhoud}</div>
    <div class="pm-voet"><div class="pm-knoppen">${knoppen}</div></div></div>`;
}
let klaarOmTerugTeZetten = null;
let bezig = false;
export function sluitVolledigeBackup() {
  if (bezig) return;   // tijdens het terugzetten niet wegklikken
  klaarOmTerugTeZetten = null;
  const l = document.getElementById('volbackup-laag');
  if (l) l.style.display = 'none';
}

const NAMEN = [['boekingen', 'Boekingen'], ['relaties', 'Relaties'], ['voorraadartikelen', 'Voorraadartikelen'], ['hnvi_loten', 'Veilingkavels'],
  ['app_data', 'Lijsten en instellingen (o.a. facturen, voorraad, koppelingen)'], ['bank_inbox', 'Bankregels in de inbox'],
  ['bol_bestellingen', 'Bol-bestellingen'], ['bol_facturen', 'Bol-facturen'], ['bol_retouren', 'Bol-retouren'],
  ['webshop_bestellingen', 'Webshopbestellingen'], ['bank_koppelingen', 'Bankkoppelingen (zonder toegang tot je bank)']];

export async function downloadVolledigeBackup() {
  toon('Volledige back-up', '<p class="muted">Bezig met ophalen…</p>', '');
  try {
    const rest = await nogNietVerstuurd();
    const { pakket, tekst, stempel } = await maakBackupbestand();
    bewaarAls(tekst, `xtenate-volledige-backup-${stempel}.json`);
    noteerBackupGedownload();
    try { localStorage.setItem('xtenate_laatste_backup', new Date().toISOString()); } catch { /* niet erg */ }
    const n = pakket.cloud.aantallen || {};
    toon('Volledige back-up gedownload', `
      <table class="tbl-compact" style="width:100%"><tbody>${NAMEN.filter(([k]) => k in n).map(([k, t]) => `<tr><td>${t}</td><td style="text-align:right">${Number(n[k])}</td></tr>`).join('')}
        <tr><td>Instellingen die alleen in deze browser staan</td><td style="text-align:right">${Object.keys(pakket.lokaal).length}</td></tr></tbody></table>
      ${rest.open + rest.vast ? `<div class="alert alert-warn" style="margin-top:10px">${rest.open + rest.vast} wijziging(en) staan nog niet in de cloud en zitten dus niet in dit bestand. Kijk bij Beheer → Synchronisatie.</div>` : ''}
      ${(pakket.cloud.niet_meegenomen || []).length ? `<div class="alert alert-warn" style="margin-top:10px">Niet meegenomen, nog onbekend bij de back-up: ${esc(pakket.cloud.niet_meegenomen.join(', '))}.</div>` : ''}
      <p style="margin-top:10px">Het bestand is ${mb(tekst.length)} en bevat je hele administratie, maar geen inlogsessie, AI-sleutel of toegang tot je bank. Het is niet versleuteld: bewaar het op een veilige plek.</p>
      <p class="muted">De bonnetjes zelf (foto's en pdf's) zitten er niet in; daarvoor is "Bonnetjes: back-up downloaden".</p>`);
  } catch (e) {
    toon('Back-up niet gelukt', `<div class="alert alert-error">${esc(uitleg(e))}</div><p>Er is geen bestand gemaakt.</p>`);
  }
}

// ─── Terugzetten ─────────────────────────────────────────────────────────────

/** Leest en controleert een bestand. Geeft { cloud, lokaal|null, gemaakt } of gooit een duidelijke fout. */
export async function leesBackupbestand(tekst) {
  let p;
  try { p = JSON.parse(tekst); } catch { throw new Error('Dit bestand is geen leesbare back-up (afgebroken download of een ander soort bestand).'); }
  if (p?.soort === 'xtenate-volledige-reservekopie') throw new Error('Dit is een oude browserkopie. Die kan niet worden teruggezet; gebruik een volledige back-up of een cloud-back-up.');
  if (p?.soort === 'xtenate-cloud-backup') {
    const { soort, versie, ...cloud } = p;
    if (!Array.isArray(cloud.boekingen)) throw new Error('Deze cloud-back-up is niet volledig.');
    return { cloud, lokaal: null, gemaakt: cloud.gemaakt };
  }
  if (p?.soort !== SOORT || !p.cloud || typeof p.lokaal !== 'object' || !p.lokaal) throw new Error('Dit is geen back-up van deze app.');
  if (p.versie !== 2) throw new Error('Deze back-up komt uit een andere versie van de app en kan hier niet worden teruggezet.');
  if (await controlegetal(p.cloud, p.lokaal) !== p.controlegetal) throw new Error('Het bestand is beschadigd of aangepast (het controlegetal klopt niet).');
  return { cloud: p.cloud, lokaal: p.lokaal, gemaakt: p.gemaakt };
}

export function kiesVolledigeBackup() {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = '.json,application/json';
  i.onchange = () => { if (i.files[0]) bereidTerugzettenVoor(i.files[0]); };
  i.click();
}

const perJaar = datums => {
  const t = {};
  for (const d of datums) { const j = String(d || '').slice(0, 4) || '?'; t[j] = (t[j] || 0) + 1; }
  return t;
};

/** Voorvertoning: het bestand controleren en de database een volledige proef laten doen. Verandert niets. */
export async function bereidTerugzettenVoor(bestand) {
  klaarOmTerugTeZetten = null;
  toon('Back-up controleren', '<p class="muted">Het bestand wordt gecontroleerd en de database doet een proef. Er verandert nog niets…</p>', '');
  try {
    const b = await leesBackupbestand(await bestand.text());
    const rest = await nogNietVerstuurd();
    const sb = await getClient();
    const { data, error } = await sb.rpc('herstel_volledige_backup', { p_inhoud: b.cloud });
    if (error) throw error;
    if (!data || data.proef !== true) throw new Error('De database gaf geen geldige proefuitslag.');

    const nu = data.nu || {}, straks = data.straks || {};
    const kaal = new Set([...(data.niet_in_backup || [])]);
    const rij = ([k, t]) => {
      if (!(k in nu)) return '';
      const na = k === 'bank_koppelingen' ? nu[k] : (straks[k] ?? nu[k]);
      return `<tr><td>${t}${kaal.has(k) ? ' <span class="muted">(zit niet in de back-up, blijft gelijk)</span>' : ''}</td><td style="text-align:right">${Number(nu[k])}</td><td style="text-align:right;font-weight:600">${Number(na)}</td></tr>`;
    };
    const actief = b.cloud.boekingen.filter(r => !r.deleted_at);
    const inB = perJaar(actief.map(r => r.datum)), nuJ = perJaar([...(state.TX || []), ...(state.HIST_TX || [])].map(r => r.datum));
    const jaren = [...new Set([...Object.keys(inB), ...Object.keys(nuJ)])].sort();
    const laatste = actief.reduce((m, r) => (r.datum > m ? r.datum : m), '');
    const kolommen = data.onbekende_kolommen || [];

    if (!rest.open) klaarOmTerugTeZetten = b;
    toon(`Terugzetten naar ${nl(b.gemaakt)}`, `
      <div class="alert alert-ok" style="margin-bottom:10px">De proef in de database is gelukt: deze back-up past en is rij voor rij gecontroleerd. Er is nog niets veranderd.</div>
      <table class="tbl-compact" style="width:100%"><thead><tr><th></th><th style="text-align:right">Nu</th><th style="text-align:right">Na terugzetten</th></tr></thead><tbody>${NAMEN.map(rij).join('')}</tbody></table>
      <p style="margin-top:10px"><b>Boekingen per jaar</b> (nu → straks): ${jaren.map(j => `${esc(j)}: ${nuJ[j] || 0} → ${inB[j] || 0}`).join(' · ')}.<br>Laatste boeking in de back-up: ${esc(laatste.split('-').reverse().join('-') || '—')}.</p>
      <p>Alles wat je na ${esc(nl(b.gemaakt))} hebt ingevoerd of aangepast in je administratie, verdwijnt. Bol-, webshop- en bankregels die later zijn opgehaald blijven wél staan; latere bankregels komen weer als nieuw in de inbox. Bonnetjes blijven staan.</p>
      ${b.lokaal === null ? '<p class="muted">Dit is een cloud-back-up: instellingen die alleen in deze browser staan, blijven zoals ze nu zijn.</p>' : ''}
      ${kolommen.length ? `<div class="alert alert-warn">Niet alles uit deze back-up heeft nog een plek in de database: ${esc(kolommen.map(k => `${k.tabel} (${k.kolommen.join(', ')})`).join('; '))}.</div>` : ''}
      ${rest.vast ? `<div class="alert alert-warn">${rest.vast} wijziging(en) konden eerder niet worden opgeslagen. Die gaan bij het terugzetten verloren.</div>` : ''}
      ${rest.open ? `<div class="alert alert-error">Er staan nog ${rest.open} wijzigingen open die niet in de cloud zijn opgeslagen. Wacht tot alles is opgeslagen en probeer het opnieuw.</div>` : `
      <p>Eerst maakt de app een veiligheidskopie van nu: als bestand in je downloads én in de cloud (Beheer → Back-ups in de cloud).</p>
      <label style="display:block">Typ <b>TERUGZETTEN</b> om te bevestigen:
        <input type="text" id="volbackup-woord" autocomplete="off" style="display:block;margin-top:4px;width:220px" oninput="document.getElementById('volbackup-knop').disabled = this.value.trim() !== 'TERUGZETTEN'"></label>`}
      <p id="volbackup-melding" style="margin-top:8px" role="status"></p>`,
      `<button class="btn" id="volbackup-annuleer" onclick="sluitVolledigeBackup()">Annuleren</button>
       <button class="btn btn-primary" id="volbackup-knop" onclick="voerVolledigTerugzettenUit()" disabled>Terugzetten</button>`);
  } catch (e) {
    toon('Terugzetten kan niet', `<div class="alert alert-error">${esc(uitleg(e))}</div><p>Er is niets veranderd.</p>`);
  }
}

async function haalMarkering(sb) {
  const { data, error } = await sb.from('app_data').select('waarde').eq('sleutel', 'herstel_marker').maybeSingle();
  if (error) throw error;
  return data?.waarde || null;
}

/** Zet de browserinstellingen uit het bestand terug, precies zoals ze toen waren. */
export function zetLokaalTerug(lokaal) {
  for (const k of Object.keys(lokaalDeel(Object.values(CLOUD_KOPIE).filter(Boolean)))) if (!NIET_TERUG.has(k) && !(k in lokaal)) localStorage.removeItem(k);
  for (const [k, w] of Object.entries(lokaal)) {
    if (typeof w !== 'string' || NIET_MEE.has(k) || NIET_TERUG.has(k) || isGeheim(k, w)) continue;
    localStorage.setItem(k, w);
  }
}

/** Na een geslaagd herstel (ook voor cloudbackup.js): lokale kopieën opruimen en meteen schoon herladen. */
export function rondHerstelAf(marker, lokaal, tekst) {
  let mis = '';
  verwerkHerstelmarkering(marker);
  try { if (lokaal) zetLokaalTerug(lokaal); } catch { mis = '\n\nLet op: niet alle instellingen van deze browser konden worden teruggezet (opslag vol?).'; }
  try { sessionStorage.setItem(MELDING, tekst + mis); } catch { /* niet erg */ }
  herstelHaak.herlaad();
}
export const herstelHaak = { herlaad: () => location.reload(), wacht: ms => new Promise(r => setTimeout(r, ms)) };

export async function voerVolledigTerugzettenUit() {
  const b = klaarOmTerugTeZetten;
  if (!b || bezig || document.getElementById('volbackup-woord')?.value.trim() !== 'TERUGZETTEN') return;
  const zet = t => { const m = document.getElementById('volbackup-melding'); if (m) m.textContent = t; };
  const knoppen = uit => ['volbackup-knop', 'volbackup-annuleer', 'volbackup-woord'].forEach(id => { const x = document.getElementById(id); if (x) x.disabled = uit; });
  bezig = true; knoppen(true);
  window.pauzeerAutosync?.(true);
  let verstuurd = false, sb, oudeMarkering = null;
  const klaar = marker => rondHerstelAf(marker, b.lokaal, `De back-up van ${nl(b.gemaakt)} is teruggezet. De veiligheidskopie van daarvoor staat in je downloads en bij Beheer → Back-ups in de cloud.`);
  try {
    zet('Veiligheidskopie maken…');
    const kopie = await maakBackupbestand();
    bewaarAls(kopie.tekst, `xtenate-veiligheidskopie-${kopie.stempel}.json`);
    sb = await getClient();
    oudeMarkering = await haalMarkering(sb);
    zet('Bezig met terugzetten. Laat dit venster open…');
    verstuurd = true;
    const { data, error } = await sb.rpc('herstel_volledige_backup', { p_inhoud: b.cloud, p_bevestiging: 'TERUGZETTEN' });
    if (error) throw error;
    klaar(data.marker);
  } catch (e) {
    // Viel alleen de verbinding weg, dan kan de database het herstel tóch hebben afgerond. De markering zegt het zeker.
    let zeker = !verstuurd || /^([0-9A-Z]{5}|PGRST\d+)$/.test(String(e?.code || ''));
    if (!zeker) {
      zet('De verbinding viel weg. Even controleren of het terugzetten toch is gelukt (hooguit een minuut)…');
      for (let i = 0; i < 13; i++) {   // de database stopt zelf na 55 seconden; daarna is de uitkomst definitief
        try {
          const m = await haalMarkering(sb);
          if (m?.id && m.id !== oudeMarkering?.id) { klaar(m); return; }
          zeker = i === 12;
        } catch { zeker = false; }
        if (i < 12) await herstelHaak.wacht(5000);
      }
    }
    bezig = false; knoppen(false);
    window.pauzeerAutosync?.(false);
    zet(zeker ? `Terugzetten is niet gelukt; er is niets veranderd. (${uitleg(e)})`
      : 'De verbinding viel weg, dus de uitkomst is onbekend: het is óf helemaal gelukt, óf er is niets veranderd. Herlaad de pagina zodra je weer verbinding hebt en kijk naar je gegevens.');
  }
}

/** Na het herladen: vertellen dat het gelukt is. */
export function toonHerstelmelding() {
  try {
    const t = sessionStorage.getItem(MELDING);
    if (!t) return;
    sessionStorage.removeItem(MELDING);
    toon('Back-up teruggezet', `<div class="alert alert-ok" style="white-space:pre-line">${esc(t)}</div><p>Staat de app ook op je telefoon of een ander apparaat open? Sluit hem daar en open hem opnieuw.</p>`);
  } catch { /* niet erg */ }
}

Object.assign(window, { downloadVolledigeBackup, kiesVolledigeBackup, voerVolledigTerugzettenUit, sluitVolledigeBackup, toonHerstelmelding });
