// ai.js — de ene plek waar de app met Anthropic (Claude) praat.
//
// Alles wat AI nodig heeft loopt hierdoor: bonnen- en factuurscanner, bankvoorstellen en de AI-controle.
// Zo staan sleutel, modellen, foutmeldingen en de aan/uit-schakelaar op één plek.
//
// Privacy: AI staat standaard UIT. Pas als jij hem aanzet (Beheer of de vraag bij de eerste keer) wordt er
// iets naar Anthropic gestuurd. Per functie staat in de uitleg wat er precies meegaat.
//
// Twee wegen naar Anthropic, beide via `verstuur()` hieronder:
//   1. Supabase edge function `claude-proxy` (sleutel als secret ANTHROPIC_API_KEY in Supabase). Werkt op elk apparaat
//      waar je bent ingelogd, zonder dat je er een sleutel invult. Wordt automatisch gebruikt als hij beschikbaar is.
//   2. Lokale sleutel in deze browser (xtenate_apikey), zoals bij de HNVI-facturen. Terugval als de proxy niet
//      bestaat of (nog) niet is ingesteld, en te kiezen als vaste weg per apparaat (Beheer).

import { esc } from './helpers.js?v=20261212s';
import { bevestig } from './dialoog.js?v=20261212s';
import { getClient } from './supabase.js?v=20261212s';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, isGeconfigureerd } from './config.js?v=20261212s';

const SLEUTEL = 'xtenate_apikey';
const AAN = 'xtenate_ai_aan';
const MODELLEN = 'xtenate_ai_modellen';
const GEBRUIK = 'xtenate_ai_gebruik';
const WEG = 'xtenate_ai_weg';           // 'auto' (standaard) of 'lokaal'
const PROXY_OK = 'xtenate_ai_proxy';     // '1' = de proxy werkte de laatste keer, '0' = niet beschikbaar
const PROXY_NAAM = 'claude-proxy';

/** Welk model bij welke taak hoort. Aan te passen in localStorage (xtenate_ai_modellen), niet in de code. */
export const STANDAARD_MODELLEN = {
  lezen: 'claude-sonnet-5-5',      // bonnen en facturen uitlezen
  snel: 'claude-haiku-5-5',        // veel bankregels snel voorstellen
  controle: 'claude-sonnet-5-5'    // afwijkingen zoeken in een jaar boekingen
};

const lees = (k, d = null) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } };
const schrijf = (k, v) => { try { localStorage.setItem(k, v); } catch { /* privévenster */ } };

export const heeftSleutel = () => !!(lees(SLEUTEL) || '').trim();

/** Kiest de weg naar Anthropic voor dit apparaat: 'auto' (proxy als die er is, anders lokale sleutel) of 'lokaal'. */
export const aiWeg = () => (lees(WEG) === 'lokaal' ? 'lokaal' : 'auto');
export function zetAiWeg(weg) { schrijf(WEG, weg === 'lokaal' ? 'lokaal' : 'auto'); }

/** Werkte de proxy de laatste keer? Synchroon, zodat schermen er meteen op kunnen reageren. */
export const proxyWerkt = () => aiWeg() === 'auto' && lees(PROXY_OK) === '1';

/** Kan AI nu gebruikt worden? Via de proxy, of met een lokale sleutel. */
export const aiKlaar = () => proxyWerkt() || heeftSleutel();
export const aiAan = () => lees(AAN) === '1';
export function zetAiAan(aan) { schrijf(AAN, aan ? '1' : '0'); }

export function modelVoor(taak) {
  let eigen = {};
  try { eigen = JSON.parse(lees(MODELLEN, '{}')) || {}; } catch { eigen = {}; }
  return eigen[taak] || STANDAARD_MODELLEN[taak] || STANDAARD_MODELLEN.lezen;
}

/** Opgetelde tokens sinds je ze wist, alleen ter indicatie van het gebruik. */
export function aiGebruik() {
  try { return JSON.parse(lees(GEBRUIK, '{}')) || {}; } catch { return {}; }
}
function telGebruik(taak, u) {
  const g = aiGebruik();
  const t = g[taak] || { aanroepen: 0, invoer: 0, uitvoer: 0 };
  t.aanroepen += 1; t.invoer += Number(u?.input_tokens) || 0; t.uitvoer += Number(u?.output_tokens) || 0;
  g[taak] = t;
  schrijf(GEBRUIK, JSON.stringify(g));
}
export function wisAiGebruik() { schrijf(GEBRUIK, '{}'); }

/** Wat er per functie naar Anthropic gaat; getoond bij het aanzetten en in Beheer. */
export const AI_UITLEG = {
  lezen: 'het bonnetje of de factuur die je kiest (foto of pdf), je grootboekschema en een korte lijst van je vaste leveranciers met het meest gebruikte grootboek',
  bank: 'van de regels die je kiest: datum, bedrag en omschrijving, plus je grootboekschema en de namen van je relaties en openstaande facturen',
  bol: 'van je nog niet gekoppelde Bol-producten het EAN en de titel, en van je artikelen de naam en eventuele zoektermen (geen bedragen, klantgegevens of adressen)',
  controle: 'van het gekozen jaar per boeking: nummer, datum, bedrag, naam, omschrijving, grootboek en btw-markering (geen bijlagen, geen adressen of rekeningnummers)'
};

/**
 * Zorgt dat AI aan staat en er een sleutel is. Staat AI uit, dan krijg je eerst uitleg en kies jij.
 * Geeft true terug als je door kunt gaan.
 */
export async function zorgVoorAi(functie = 'lezen') {
  if (!aiAan()) {
    const ok = await bevestig({
      titel: 'AI aanzetten?',
      tekst: `Met AI stuurt de app gegevens naar Anthropic (Claude) om voorstellen te doen. Voor deze functie gaat mee: ${esc(AI_UITLEG[functie] || AI_UITLEG.lezen)}.<br><br>` +
        'AI vult alleen voor in: jij controleert alles en niets wordt zonder jouw klik opgeslagen. Je kunt AI altijd weer uitzetten bij Beheer.',
      knop: 'AI aanzetten'
    });
    if (!ok) return false;
    zetAiAan(true);
  }
  if (!aiKlaar()) {
    // Misschien staat de proxy er wel, maar is hij nog niet gecontroleerd op dit apparaat.
    if (aiWeg() === 'auto' && (await controleerProxy()).ok) return true;
    window.alert('AI is nog niet ingesteld. Zet de Supabase-functie claude-proxy klaar (zie Beheer) of vul hier een Anthropic API-sleutel in; die blijft alleen in deze browser.');
    window.openApiKeyModal?.();
    return false;
  }
  return true;
}

/** Fouten in gewone taal. */
export class AiFout extends Error {}
function foutTekst(status, data) {
  const bericht = String(data?.error?.message || '');
  if (status === 401) return 'De API-sleutel is ongeldig of ingetrokken. Controleer hem bij Beheer of in het menu (API sleutel).';
  if (status === 403) return 'Deze API-sleutel mag dit niet gebruiken.';
  if (status === 429) return 'Te veel verzoeken of het limiet is bereikt. Probeer het over een minuut opnieuw.';
  if (status === 400 && /credit|balance/i.test(bericht)) return 'Het tegoed bij Anthropic is op. Vul het aan in de console van Anthropic.';
  if (status === 400 && /model/i.test(bericht)) return `Het gekozen model is niet beschikbaar voor jouw sleutel (${bericht}).`;
  if (status === 413) return 'Het bestand is te groot voor AI. Maak het kleiner of maak een nieuwe foto.';
  if (status === 529 || status >= 500) return 'Anthropic is even overbelast. Probeer het zo opnieuw.';
  return `AI gaf een fout (${status}): ${bericht || 'onbekend'}`;
}

/** Voor tests: een eigen manier om aan de inlog (token) te komen. */
export const aiTestHaak = { sessie: null };

/** De inlog van de ingelogde gebruiker (token), of null als je niet bent ingelogd of Supabase niet beschikbaar is. */
async function proxySessie() {
  if (aiTestHaak.sessie) return aiTestHaak.sessie();
  try {
    if (!isGeconfigureerd()) return null;
    const sb = await getClient();
    const { data } = await sb.auth.getSession();
    return data?.session?.access_token || null;
  } catch { return null; }
}

const PROXY_MELDING = {
  niet_ingelogd: 'Je bent niet ingelogd, dus de AI-functie in Supabase is niet bereikbaar.',
  niet_toegestaan: 'Dit account mag de AI-functie in Supabase niet gebruiken (secret EIGENAAR_EMAIL).',
  geen_sleutel: 'In Supabase is nog geen secret ANTHROPIC_API_KEY ingesteld.',
  model_niet_toegestaan: 'Dit model staat niet in de lijst van de AI-functie in Supabase. Zet het model bij Beheer terug op de standaard.',
  te_groot: 'Het bestand is te groot voor AI. Maak het kleiner of maak een nieuwe foto.',
  tijd: 'AI antwoordde niet op tijd. Probeer het opnieuw.',
  anthropic_onbereikbaar: 'Anthropic is niet bereikbaar vanuit Supabase. Probeer het zo opnieuw.'
};
// Bij deze eigen fouten van de proxy mag de app terugvallen op een lokale sleutel (als die er is).
const PROXY_TERUGVAL = new Set(['niet_ingelogd', 'geen_sleutel', 'niet_toegestaan']);

/**
 * Probeert de proxy. Geeft { data } bij een antwoord, { terugval: 'reden' } als de proxy er niet is of (nog) niet kan,
 * en gooit een AiFout als de proxy er wel is maar het verzoek zelf mislukt (bijvoorbeeld tegoed op).
 */
async function viaProxy(body) {
  const token = await proxySessie();
  if (!token) return { terugval: 'niet_ingelogd' };
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 125000);
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/${PROXY_NAAM}`, {
      method: 'POST', signal: stop.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: SUPABASE_PUBLISHABLE_KEY },
      body: JSON.stringify(body)
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new AiFout('AI antwoordde niet op tijd. Probeer het opnieuw.');
    schrijf(PROXY_OK, '0');
    return { terugval: 'geen_verbinding' };
  } finally { clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch { /* geen json */ }
  // Antwoordde de functie zelf? Anders is het de poort van Supabase (functie bestaat niet, te groot, enzovoort).
  if (data?.via !== PROXY_NAAM) { schrijf(PROXY_OK, '0'); return { terugval: res.status === 404 ? 'bestaat_niet' : `poort_${res.status}` }; }
  const code = data?.error?.type === 'proxy_fout' ? data.error.code : '';
  if (code && PROXY_TERUGVAL.has(code)) { schrijf(PROXY_OK, '0'); return { terugval: code }; }
  schrijf(PROXY_OK, '1');   // de functie en het secret werken, ook als dit verzoek zelf een fout kreeg
  if (!res.ok) {
    if (code) throw new AiFout(PROXY_MELDING[code] || data.error.message || `AI gaf een fout (${res.status}).`);
    if (res.status === 401) throw new AiFout('De API-sleutel in Supabase (secret ANTHROPIC_API_KEY) is ongeldig of ingetrokken.');
    throw new AiFout(foutTekst(res.status, data));
  }
  return { data };
}

/** Rechtstreeks naar Anthropic met de lokale sleutel in deze browser. */
async function viaLokaleSleutel(body) {
  const sleutel = (lees(SLEUTEL) || '').trim();
  if (!sleutel) throw new AiFout('Geen API-sleutel ingesteld.');
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 90000);
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: stop.signal,
      headers: {
        'Content-Type': 'application/json', 'x-api-key': sleutel, 'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify(body)
    });
  } catch (e) {
    throw new AiFout(e.name === 'AbortError' ? 'AI antwoordde niet op tijd. Probeer het opnieuw.' : 'Geen verbinding met AI. Controleer je internet.');
  } finally { clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch { /* geen json */ }
  if (!res.ok) throw new AiFout(foutTekst(res.status, data));
  return data;
}

/**
 * De enige plek die echt naar Anthropic gaat. Eerst de Supabase-functie (als je kiest voor 'auto'), anders of bij
 * een niet-beschikbare functie de lokale sleutel. Het resultaat is in beide gevallen hetzelfde antwoord van Anthropic.
 */
async function verstuur(body) {
  let reden = '';
  if (aiWeg() === 'auto') {
    const r = await viaProxy(body);
    if (r.data) return r.data;
    reden = r.terugval;
    if (!heeftSleutel()) {
      throw new AiFout(PROXY_MELDING[reden] || (reden === 'bestaat_niet'
        ? 'De AI-functie in Supabase (claude-proxy) is nog niet uitgerold en er is geen lokale API-sleutel ingesteld.'
        : 'De AI-functie in Supabase is niet bereikbaar en er is geen lokale API-sleutel ingesteld.'));
    }
  }
  return viaLokaleSleutel(body);
}

/**
 * Controleert of de Supabase-functie klaarstaat (ingelogd, functie uitgerold, secret ingesteld) zonder Anthropic
 * aan te roepen. Onthoudt de uitkomst, zodat schermen meteen weten of AI zonder lokale sleutel kan.
 * Geeft { ok, tekst }.
 */
export async function controleerProxy() {
  const token = await proxySessie();
  if (!token) { return { ok: false, tekst: 'Niet ingelogd of Supabase niet beschikbaar.' }; }
  let res, data = null;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/${PROXY_NAAM}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: SUPABASE_PUBLISHABLE_KEY },
      body: JSON.stringify({ proef: true })
    });
    try { data = await res.json(); } catch { /* geen json */ }
  } catch { schrijf(PROXY_OK, '0'); return { ok: false, tekst: 'Geen verbinding met Supabase.' }; }
  if (data?.via !== PROXY_NAAM) {
    schrijf(PROXY_OK, '0');
    return { ok: false, tekst: res.status === 404 ? 'De functie claude-proxy is nog niet uitgerold in Supabase.' : `Supabase gaf status ${res.status} voordat de functie antwoordde. Rol de functie uit met --no-verify-jwt.` };
  }
  if (data.ok === true) { schrijf(PROXY_OK, '1'); return { ok: true, tekst: 'De AI-functie in Supabase werkt.' }; }
  const code = data?.error?.code || '';
  schrijf(PROXY_OK, '0');
  return { ok: false, tekst: PROXY_MELDING[code] || data?.error?.message || `Onverwacht antwoord (${res.status}).` };
}

/**
 * Stelt een vraag aan Claude. `taak` bepaalt het model ('lezen', 'snel', 'controle').
 * `inhoud` is tekst of een lijst blokken (bijvoorbeeld een document of afbeelding plus tekst).
 * Geeft de tekst van het antwoord.
 */
export async function vraagAi({ taak = 'lezen', system = '', inhoud, maxTokens = 1500 }) {
  const data = await verstuur({
    model: modelVoor(taak), max_tokens: maxTokens, ...(system ? { system } : {}),
    messages: [{ role: 'user', content: typeof inhoud === 'string' ? inhoud : inhoud }]
  });
  telGebruik(taak, data?.usage);
  const tekst = (data?.content || []).map(c => c.text || '').join('');
  if (data?.stop_reason === 'max_tokens') throw new AiFout('Het antwoord van AI was te lang en is afgekapt. Probeer minder regels tegelijk.');
  if (!tekst.trim()) throw new AiFout('AI gaf geen antwoord.');
  return tekst;
}

/** Haalt JSON uit een antwoord, ook als er uitleg of ```-hekjes omheen staan. */
export function leesJson(tekst) {
  const schoon = String(tekst || '').replace(/```json|```/gi, '').trim();
  const start = schoon.search(/[\[{]/);
  if (start < 0) throw new AiFout('AI gaf geen leesbaar antwoord.');
  const open = schoon[start], sluit = open === '{' ? '}' : ']';
  const eind = schoon.lastIndexOf(sluit);
  if (eind <= start) throw new AiFout('AI gaf een onvolledig antwoord.');
  try { return JSON.parse(schoon.slice(start, eind + 1)); }
  catch { throw new AiFout('AI gaf een antwoord dat ik niet kon lezen. Probeer het opnieuw.'); }
}

const blobNaarBase64 = blob => new Promise((ok, fout) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1]);
  r.onerror = () => fout(new AiFout('Het bestand kon niet worden gelezen.'));
  r.readAsDataURL(blob);
});

/** Verkleint een foto tot max 1800 px (JPEG), want AI hoeft niet meer en grote foto's worden geweigerd. */
async function verkleinFoto(bestand) {
  const bmp = await createImageBitmap(bestand);
  const f = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * f); c.height = Math.round(bmp.height * f);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((ok, fout) => c.toBlob(b => b ? ok(b) : fout(new AiFout('De foto kon niet worden verkleind.')), 'image/jpeg', 0.85));
}

/** Zet een foto of pdf om naar een blok dat AI kan lezen. */
export async function bestandBlok(bestand) {
  const pdf = bestand.type === 'application/pdf' || /\.pdf$/i.test(bestand.name || '');
  if (pdf) {
    if (bestand.size > 20 * 1024 * 1024) throw new AiFout('Deze pdf is te groot voor AI (max 20 MB).');
    return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: await blobNaarBase64(bestand) } };
  }
  const blob = await verkleinFoto(bestand);
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await blobNaarBase64(blob) } };
}

// ─── Instellingen in Beheer ────────────────────────────────────────────────

function wegTekst() {
  if (aiWeg() === 'lokaal') return heeftSleutel() ? 'lokale sleutel in deze browser' : 'lokale sleutel (nog niet ingesteld)';
  if (lees(PROXY_OK) === '1') return 'Supabase-functie claude-proxy';
  return heeftSleutel() ? 'lokale sleutel (de Supabase-functie is niet beschikbaar)' : 'nog niet ingesteld';
}

export function aiInstellingenBlok() {
  const g = aiGebruik();
  const regels = Object.entries(g).map(([t, x]) => `${esc(t)}: ${x.aanroepen}× (${x.invoer.toLocaleString('nl-NL')} tokens in, ${x.uitvoer.toLocaleString('nl-NL')} uit)`);
  return `
    <div class="beheer-groep">
      <div class="beheer-groep-kop">AI (Claude)</div>
      <div class="card" style="padding:var(--spacing-4)">
        <label style="display:flex;gap:8px;align-items:center;font-weight:500">
          <input type="checkbox" id="beheer-ai-aan" ${aiAan() ? 'checked' : ''} onchange="aiZetAan(this.checked)"> AI-hulp aan
        </label>
        <div class="muted" style="font-size:13px;margin:6px 0 10px">Standaard uit. Staat hij aan, dan stuurt de app per functie gegevens naar Anthropic om voorstellen te doen. Je controleert alles zelf; niets wordt zonder jouw klik opgeslagen.</div>
        <ul class="muted" style="font-size:13px;margin:0 0 10px 18px">
          <li>Bonnen en facturen: ${esc(AI_UITLEG.lezen)}.</li>
          <li>Bankregels: ${esc(AI_UITLEG.bank)}.</li>
          <li>Controle: ${esc(AI_UITLEG.controle)}.</li>
        </ul>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span style="font-size:13px">Weg naar Claude: <strong>${esc(wegTekst())}</strong></span>
          <select onchange="aiZetWeg(this.value)" style="font-size:13px" aria-label="Weg naar Claude">
            <option value="auto"${aiWeg() === 'auto' ? ' selected' : ''}>Automatisch (Supabase, anders lokale sleutel)</option>
            <option value="lokaal"${aiWeg() === 'lokaal' ? ' selected' : ''}>Alleen de lokale sleutel</option>
          </select>
          <button class="btn btn-sm" type="button" onclick="aiTestProxy()">Supabase-verbinding testen</button>
        </div>
        <div id="beheer-ai-proxy-uitkomst" class="muted" style="font-size:13px;margin-top:6px"></div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">
          <span style="font-size:13px">Lokale API-sleutel: <strong>${heeftSleutel() ? 'ingesteld (alleen in deze browser)' : 'niet ingesteld'}</strong></span>
          <button class="btn btn-sm" type="button" onclick="openApiKeyModal()">API-sleutel instellen</button>
        </div>
        <div class="muted" style="font-size:13px;margin-top:8px">Modellen: bonnen en controle ${esc(modelVoor('lezen'))}, bankregels ${esc(modelVoor('snel'))}.${regels.length ? `<br>Gebruik: ${regels.join(' · ')} <a href="#" onclick="aiWisGebruik();return false">wissen</a>` : ''}</div>
      </div>
    </div>`;
}

export function aiZetAanUi(aan) {
  if (aan && !aiAan()) {
    bevestig({
      titel: 'AI aanzetten?',
      tekst: `Met AI stuurt de app gegevens naar Anthropic om voorstellen te doen. Dit gaat mee: bonnen en facturen die je kiest, bankregels die je kiest en een compacte samenvatting van boekingen voor de controle. AI vult alleen voor in: jij controleert alles.`,
      knop: 'AI aanzetten'
    }).then(ok => { if (ok) zetAiAan(true); window.hertekenHuidigePagina?.(); const c = document.getElementById('beheer-ai-aan'); if (c) c.checked = aiAan(); });
    const c = document.getElementById('beheer-ai-aan'); if (c) c.checked = false;
    return;
  }
  zetAiAan(aan);
}

async function aiTestProxy() {
  const vak = document.getElementById('beheer-ai-proxy-uitkomst');
  if (vak) vak.textContent = 'Bezig met testen…';
  const r = await controleerProxy();
  if (vak) vak.textContent = (r.ok ? '✅ ' : '❌ ') + r.tekst;
  if (!r.ok) return;
  window.hertekenHuidigePagina?.();
}

Object.assign(window, {
  aiZetAan: aiZetAanUi, aiWisGebruik: () => { wisAiGebruik(); window.hertekenHuidigePagina?.(); },
  aiZetWeg: w => { zetAiWeg(w); window.hertekenHuidigePagina?.(); },
  aiTestProxy
});

// Stilletjes kijken of de Supabase-functie klaarstaat, zodat AI ook zonder lokale sleutel meteen beschikbaar is.
// Er gaat niets naar Anthropic; alleen een proef naar je eigen Supabase-project, en alleen als AI aan staat.
setTimeout(() => { if (aiAan() && aiWeg() === 'auto') controleerProxy().catch(() => {}); }, 5000);
