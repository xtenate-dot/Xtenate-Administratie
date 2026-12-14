// ai.js — de ene plek waar de app met Anthropic (Claude) praat.
//
// Alles wat AI nodig heeft loopt hierdoor: bonnen- en factuurscanner, bankvoorstellen en de AI-controle.
// Zo staan sleutel, modellen, foutmeldingen en de aan/uit-schakelaar op één plek.
//
// Privacy: AI staat standaard UIT. Pas als jij hem aanzet (Beheer of de vraag bij de eerste keer) wordt er
// iets naar Anthropic gestuurd. Per functie staat in de uitleg wat er precies meegaat.
//
// Sleutel: staat in je browser (xtenate_apikey), zoals bij de HNVI-facturen. Wil je later overstappen op een
// Supabase edge function (sleutel als secret), dan hoeft alleen `verstuur()` hieronder te veranderen.

import { esc } from './helpers.js?v=20261211p';
import { bevestig } from './dialoog.js?v=20261211p';

const SLEUTEL = 'xtenate_apikey';
const AAN = 'xtenate_ai_aan';
const MODELLEN = 'xtenate_ai_modellen';
const GEBRUIK = 'xtenate_ai_gebruik';

/** Welk model bij welke taak hoort. Aan te passen in localStorage (xtenate_ai_modellen), niet in de code. */
export const STANDAARD_MODELLEN = {
  lezen: 'claude-sonnet-5-5',      // bonnen en facturen uitlezen
  snel: 'claude-haiku-5-5',        // veel bankregels snel voorstellen
  controle: 'claude-sonnet-5-5'    // afwijkingen zoeken in een jaar boekingen
};

const lees = (k, d = null) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } };
const schrijf = (k, v) => { try { localStorage.setItem(k, v); } catch { /* privévenster */ } };

export const heeftSleutel = () => !!(lees(SLEUTEL) || '').trim();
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
  if (!heeftSleutel()) {
    window.alert('Er is nog geen Anthropic API-sleutel ingesteld. Vul die nu in; hij blijft alleen in deze browser.');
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

/**
 * De enige plek die echt naar Anthropic gaat. Wisselen naar een edge function: vervang dit door
 * sb.functions.invoke('ai', { body }) en laat de functie de sleutel uit een secret halen.
 */
async function verstuur(body) {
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
          <span style="font-size:13px">API-sleutel: <strong>${heeftSleutel() ? 'ingesteld (alleen in deze browser)' : 'niet ingesteld'}</strong></span>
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

Object.assign(window, { aiZetAan: aiZetAanUi, aiWisGebruik: () => { wisAiGebruik(); window.hertekenHuidigePagina?.(); } });
