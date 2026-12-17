// auth.js — inloggen, uitloggen en het afschermen van de app.
//
// Let op wat dit wel en niet is. Het inlogscherm houdt de administratie uit
// beeld tot je bent ingelogd. Zolang de gegevens nog in deze browser staan,
// is dat een deur en geen kluis: wie de opslag van de browser openmaakt, komt
// er nog steeds bij. Echte afscherming ontstaat pas wanneer de gegevens in
// Supabase staan en Row Level Security ze bewaakt.

import { getClient, leesbareFout, testVerbinding } from './supabase.js?v=20261212i';
import { configProbleem, isGeconfigureerd, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js?v=20261212i';
import { loadDataHybrid, state } from './storage.js?v=20261212i';
import { controleerEigenaar, onthoudEigenaar } from './gebruikerswissel.js?v=20261212i';

const el = id => document.getElementById(id);

let sessie = null;
let startApp = null;
let appGestart = false;

export function huidigeSessie() { return sessie; }
export function huidigeGebruiker() { return sessie?.user || null; }

// ------------------------------------------------------------------ schermen

// ------------------------------------------------------------ bezoekersteller

let bezoekGemeld = false;

/**
 * Moet dit bezoek worden geteld? Niet bij "Do Not Track" of Global Privacy Control, niet op een eigen computer (localhost),
 * en maar één keer per paginalading. Zonder cookies en zonder iets in de opslag van de browser te zetten: de teller
 * ontdubbelt per dag op de server, op een dagelijks wisselende hash.
 */
export function moetBezoekMelden(omgeving = { nav: globalThis.navigator, loc: globalThis.location }) {
  const { nav, loc } = omgeving;
  if (bezoekGemeld) return false;
  if (nav?.doNotTrack === '1' || nav?.doNotTrack === 'yes' || nav?.globalPrivacyControl === true) return false;
  const host = String(loc?.hostname || '');
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')) return false;
  return true;
}

/** Meldt één anoniem bezoek van het inlogscherm. Mag nooit iets vertragen of laten mislukken. */
export function meldBezoek() {
  try {
    if (!moetBezoekMelden() || !isGeconfigureerd()) return;
    bezoekGemeld = true;
    fetch(`${SUPABASE_URL}/functions/v1/toegang`, {
      method: 'POST', credentials: 'omit', keepalive: true,
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY },
      body: JSON.stringify({ actie: 'bezoek' })
    }).catch(() => {});
  } catch { /* de teller mag nooit het inloggen in de weg zitten */ }
}

function toonScherm(welke) {
  // Alleen mensen die nog niet zijn ingelogd worden geteld; jouw eigen gebruik van de app telt dus niet mee.
  if (welke === 'inloggen' || welke === 'aanvragen') meldBezoek();
  document.body.classList.toggle('niet-ingelogd', welke !== 'app');
  el('auth-scherm').style.display = welke === 'app' ? 'none' : 'flex';
  el('auth-inloggen').style.display = welke === 'inloggen' ? '' : 'none';
  el('auth-aanvragen').style.display = welke === 'aanvragen' ? '' : 'none';
  el('auth-aanvraag-klaar').style.display = welke === 'aanvraag-klaar' ? '' : 'none';
  el('auth-probleem').style.display = welke === 'probleem' ? '' : 'none';
  el('auth-bezig').style.display = welke === 'bezig' ? '' : 'none';
}

function toonFout(melding) {
  const vak = el('auth-fout');
  vak.textContent = melding || '';
  vak.style.display = melding ? '' : 'none';
}

function toonProbleem(titel, melding, hersteltekst) {
  el('auth-probleem-titel').textContent = titel;
  el('auth-probleem-tekst').textContent = melding;
  el('auth-probleem-herstel').innerHTML = hersteltekst || '';
  toonScherm('probleem');
}

function bezig(aan, knoptekst) {
  const knop = el('auth-knop');
  knop.disabled = aan;
  knop.textContent = aan ? (knoptekst || 'Bezig…') : 'Inloggen';
}

// ------------------------------------------------------------------ acties

export async function login(event) {
  if (event?.preventDefault) event.preventDefault();
  const email = el('auth-email').value.trim();
  const wachtwoord = el('auth-wachtwoord').value;

  if (!email || !wachtwoord) {
    toonFout('Vul je e-mailadres en wachtwoord in.');
    (email ? el('auth-wachtwoord') : el('auth-email')).focus();
    return;
  }

  toonFout('');
  bezig(true, 'Inloggen…');
  try {
    const sb = await getClient();
    const { data, error } = await sb.auth.signInWithPassword({ email, password: wachtwoord });
    if (error) throw error;
    sessie = data.session;
    el('auth-wachtwoord').value = '';
    naarApp();
  } catch (e) {
    toonFout(leesbareFout(e));
    el('auth-wachtwoord').select();
  } finally {
    bezig(false);
  }
}

export function toonInloggen() {
  toonFout('');
  toonScherm('inloggen');
  el('auth-email').focus();
}

// ------------------------------------------------------------ toegang aanvragen

let aanvraagGetoondOp = 0;

export function toonToegangAanvragen() {
  el('aanv-fout').style.display = 'none';
  toonScherm('aanvragen');
  aanvraagGetoondOp = Date.now();   // de functie weigert aanvragen die sneller dan een mens zijn ingevuld
  el('aanv-naam').focus();
}

function toonAanvraagFout(melding) {
  const vak = el('aanv-fout');
  vak.textContent = melding || '';
  vak.style.display = melding ? '' : 'none';
}

/** Vaste meldingen per antwoord van de functie; de tekst van de server wordt alleen bij een validatiefout (400) gebruikt. */
export function aanvraagMelding(status, serverTekst) {
  if (status === 429) return 'Er zijn vandaag al veel aanvragen verstuurd. Probeer het morgen nog eens.';
  if (status === 400 && serverTekst) return serverTekst;
  return 'Aanvragen is nu niet mogelijk. Probeer het later opnieuw.';
}

/**
 * Stuurt de aanvraag naar de Edge Function `toegang` (die jou mailt en de aanvraag bewaart). Er wordt geen account
 * aangemaakt en er verandert niets in de administratie: jij nodigt de persoon zelf uit in Supabase.
 */
export async function stuurToegangAanvraag(event) {
  if (event?.preventDefault) event.preventDefault();
  const naam = el('aanv-naam').value.trim();
  const email = el('aanv-email').value.trim();
  const reden = el('aanv-reden').value.trim();
  if (!naam || !email || !reden) { toonAanvraagFout('Vul je naam, e-mailadres en reden in.'); return; }

  toonAanvraagFout('');
  const knop = el('aanv-knop');
  knop.disabled = true; knop.textContent = 'Bezig…';
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/toegang`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY },
      body: JSON.stringify({ actie: 'aanvraag', naam, email, reden, website: el('aanv-website').value, t: Date.now() - aanvraagGetoondOp })
    });
    let data = {};
    try { data = await res.json(); } catch { /* geen json */ }
    if (res.ok && data.ok) {
      el('aanv-naam').value = ''; el('aanv-email').value = ''; el('aanv-reden').value = '';
      toonScherm('aanvraag-klaar');
    } else {
      toonAanvraagFout(aanvraagMelding(res.status, data?.error?.message));
    }
  } catch {
    toonAanvraagFout(aanvraagMelding(0));
  } finally {
    knop.disabled = false; knop.textContent = 'Aanvraag versturen';
  }
}

export async function uitloggen() {
  if (!window.confirm('Uitloggen? Je gegevens blijven gewoon staan.')) return;
  onthoudEigenaar(huidigeGebruiker()?.id);   // van wie zijn de lokale gegevens in deze browser?
  try {
    const sb = await getClient();
    await sb.auth.signOut();
  } catch (e) {
    console.warn('Uitloggen bij Supabase mislukte, sessie lokaal opgeruimd:', e);
  }
  
  // Fase 3A: Bij logout localStorage voor deze user wissen zodat volgende user
  // niet dezelfde data ziet. Settings (thema, etc.) blijven.
  // Noodrem verwijderen = weer aan (volgende user moet na inlog opnieuw sync aanzetten)
  try {
    localStorage.removeItem('xtenate_tx');
    localStorage.removeItem('xtenate_hist_tx_override');
    localStorage.removeItem('xtenate_pending_queue_v2');
    localStorage.removeItem('xtenate_sync_aan');  // Noodrem weer aan voor volgende user
    console.log('✅ User data cleared from localStorage');
  } catch (e) {
    console.warn('Could not clear localStorage:', e);
  }
  
  sessie = null;
  appGestart = false;  // Reset app state voor volgende user
  toonAccount();
  el('auth-email').value = '';
  el('auth-wachtwoord').value = '';
  toonFout('');
  toonScherm('inloggen');
}

/** Opnieuw proberen na een verbindingsprobleem. */
export function opnieuwVerbinden() { start(startApp); }

// ------------------------------------------------------------------ opstart

function toonAccount() {
  const gebruiker = huidigeGebruiker();
  const vak = el('account-blok');
  if (!vak) return;
  vak.style.display = gebruiker ? '' : 'none';
  if (gebruiker) el('account-email').textContent = gebruiker.email || 'ingelogd';
}

/** Een account dat jij recent in Supabase hebt aangemaakt. Jouw eigen account is oud, dus dat valt hier nooit onder. */
export const NIEUW_ACCOUNT_DAGEN = 14;
export function isNieuwAccount(gebruiker, nu = Date.now()) {
  const t = Date.parse(gebruiker?.created_at || '');
  return Number.isFinite(t) && nu - t >= 0 && nu - t < NIEUW_ACCOUNT_DAGEN * 86400000;
}

/** Moet bij deze login de generieke starterset (grootboek, rekeningen, groepen) worden klaargezet? */
export function moetStartsetKlaarzetten(gebruiker, opslag = localStorage, nu = Date.now()) {
  if (!gebruiker?.id) return false;
  if (opslag.getItem('xtenate_net_geregistreerd') === '1') return true;       // oude vlag, voor accounts van vóór deze wijziging
  return isNieuwAccount(gebruiker, nu) && opslag.getItem('xtenate_startset_' + gebruiker.id) !== '1';
}

/**
 * Voor een nieuw, door jou aangemaakt account: de RPC zet_stamgegevens_klaar() aanroepen die grootboek/rekeningen/groepen
 * met een generieke starterset in app_data klaarzet. De RPC is idempotent (ON CONFLICT DO NOTHING) en controleert zelf dat
 * je alleen je eigen rijen raakt; bestaande gegevens worden nooit overschreven. Alleen voor accounts jonger dan 14 dagen.
 *
 * Het teken dat het gelukt is, wordt pas gezet ná een geslaagde aanroep: bij een netwerkfout wordt het bij de volgende
 * login opnieuw geprobeerd.
 */
async function verwerkNetGeregistreerd() {
  const gebruiker = huidigeGebruiker();
  if (!gebruiker || !moetStartsetKlaarzetten(gebruiker)) return;
  try {
    const sb = await getClient();
    const { error } = await sb.rpc('zet_stamgegevens_klaar', { p_user: gebruiker.id });
    if (error) throw error;
    localStorage.removeItem('xtenate_net_geregistreerd');
    localStorage.setItem('xtenate_startset_' + gebruiker.id, '1');
  } catch (err) {
    console.warn('zet_stamgegevens_klaar mislukte, wordt bij de volgende keer opnieuw geprobeerd:', err);
  }
}

function naarApp() {
  // Andere gebruiker dan de vorige in deze browser? Dan eerst de lokale gegevens van de vorige wissen.
  if (controleerEigenaar(huidigeGebruiker()?.id)) return;
  toonAccount();
  toonScherm('app');

  // Fase 3A: Noodrem automatisch uitzetten bij login (sync staat aan)
  localStorage.setItem('xtenate_sync_aan', 'ja');

  // De app zelf wordt maar één keer opgestart; opnieuw inloggen tekent alleen
  // de huidige pagina opnieuw.
  if (!appGestart) {
    appGestart = true;
    // Fase 3: eerst eventuele nieuwe-registratie-stamgegevens klaarzetten,
    // dan pas laden — anders mist de eerste keer laden precies de rijen die
    // net zijn aangemaakt.
    verwerkNetGeregistreerd()
      .catch(() => {})
      .then(() => loadDataHybrid())
      .then(() => startApp?.())
      .catch(err => {
        console.error('loadDataHybrid failed:', err);
        state.dataKlaar = true;   // mislukt laden: toch tonen wat er lokaal is, met de fout in de console
        startApp?.();  // Even try to continue
      });
  }
  else window.hertekenHuidigePagina?.();
}

/**
 * Bepaalt bij het openen van de app of er al een geldige sessie is.
 * `bijInloggen` wordt aangeroepen zodra dat het geval is.
 */
export async function start(bijInloggen) {
  startApp = bijInloggen || startApp;
  toonScherm('bezig');

  if (!isGeconfigureerd()) {
    const probleem = configProbleem();
    toonProbleem(probleem.titel, probleem.tekst, probleem.herstel);
    return;
  }

  try {
    await testVerbinding();
  } catch (e) {
    toonProbleem('Geen verbinding met Supabase', leesbareFout(e),
      'Controleer je internetverbinding en de gegevens in <code>config.js</code>.');
    return;
  }

  const sb = await getClient();
  const { data } = await sb.auth.getSession();
  sessie = data.session || null;

  // Supabase houdt de sessie zelf bij: verlopen, vernieuwd, of uitgelogd op
  // een ander tabblad. Daar luisteren we naar in plaats van het zelf te regelen.
  sb.auth.onAuthStateChange((gebeurtenis, nieuweSessie) => {
    sessie = nieuweSessie;
    if (!nieuweSessie && gebeurtenis !== 'INITIAL_SESSION') {
      toonAccount();
      toonScherm('inloggen');
    }
  });

  if (sessie) naarApp();
  else { toonScherm('inloggen'); el('auth-email').focus(); }
}
