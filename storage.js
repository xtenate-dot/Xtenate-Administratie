// storage.js — centrale state, localStorage helpers en opslagfuncties
// Fase 1 refactor: identieke logica als het origineel, alleen verplaatst en
// samengevoegd in een gedeeld `state`-object zodat andere modules ernaar kunnen
// verwijzen zonder dat we losse globale variabelen nodig hebben.

// Fase 3A: Import Supabase client v2 (pending queue + RLS)
import { logInstelling } from './logboek.js?v=20270101c';
import {
  loadBoekingenFromSupabase,
  loadHnviFromSupabase,
  loadCoversFromSupabase,
  loadRelatiesFromSupabase,
  loadBankKoppelingenFromSupabase,
  loadPendingQueue,
  syncPendingQueue,
  pendingQueue,
  isSupabaseReady,
  addToPendingQueue,
  savePendingQueue,
  saveAppData,
  loadAppData,
  laatsteAppDataFout
} from './supabase-client-v2.js?v=20270101c';
import { zetEigenWaarden } from './helpers.js?v=20270101c';
import { verwerkHerstelmarkering } from './herstelmarker.js?v=20270101c';

/**
 * Stuurt een los lijstje (groepen, facturen, tellers) naar de cloud zonder
 * erop te wachten. Mislukt het, dan blijft het lokaal staan en probeert de
 * automatische synchronisatie het straks opnieuw.
 */
// Welke sleutels nog niet in de cloud staan. Dit stond eerder alleen in het geheugen: herlaadde je
// de pagina voordat het versturen lukte (offline, sessie verlopen), dan was de markering weg en
// overschreef de oudere cloudversie bij het volgende laden je lokale wijziging. Nu bewaard in de browser.
const VUIL_SLEUTEL = 'xtenate_appdata_vuil';
const appDataVuil = new Set((() => {
  try { const l = JSON.parse(localStorage.getItem(VUIL_SLEUTEL) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; }
})());
const bewaarVuil = () => { try { localStorage.setItem(VUIL_SLEUTEL, JSON.stringify([...appDataVuil])); } catch { /* vol of geblokkeerd */ } };
const markeerVuil = sleutel => { appDataVuil.add(sleutel); bewaarVuil(); };
const wisVuil = sleutel => { if (appDataVuil.delete(sleutel)) bewaarVuil(); };

// Versie per sleutel: een geslaagde verzending mag de markering alleen weghalen als er intussen geen
// nieuwere wijziging is bijgekomen (anders zou een oudere, geslaagde poging de nieuwe "vergeten").
const appDataVersie = {};

/** Sleutels met lokale wijzigingen die nog niet in de cloud staan; die mag het laden niet overschrijven. */
export function appDataNietVerstuurd() { return new Set(appDataVuil); }

// Aantal mislukte pogingen op rij, per sleutel — alleen opgehoogd door de
// retry-lus hieronder (duwOpenstaandeAppData), niet door de eerste,
// meteen-bij-het-opslaan poging in duwAppData(). Zelfde opzet als attempts/
// maxAttempts bij de boekingen-wachtrij (supabase-client-v2.js), en
// bewust dezelfde drempel (5), zodat "vastgelopen" overal hetzelfde betekent.
const appDataPogingen = {};
const APP_DATA_MAX_POGINGEN = 5;

function duwAppData(sleutel, waarde) {
  logInstelling(sleutel);   // logboek; vangt eigen fouten op
  markeerVuil(sleutel);
  const versie = appDataVersie[sleutel] = (appDataVersie[sleutel] || 0) + 1;
  // Een nieuwe wijziging krijgt een schone lei, ook als de vorige waarde van
  // deze sleutel al vastgelopen was — precies zoals addToPendingQueue() een
  // nieuwe boeking-wijziging ook altijd met attempts:0 begint, nooit met de
  // oude, opgelopen teller. Anders zou duwOpenstaandeAppData() deze verse
  // wijziging overslaan totdat er expliciet op "Opnieuw proberen" wordt
  // geklikt, terwijl er net nieuwe data is om te versturen.
  delete appDataPogingen[sleutel];
  saveAppData(sleutel, waarde)
    .then(ok => { if (ok && appDataVersie[sleutel] === versie) { wisVuil(sleutel); delete appDataPogingen[sleutel]; } })
    .catch(() => {});
}

/**
 * Probeert alles wat nog niet aankwam opnieuw. Gebruikt door de autosync.
 * Een sleutel die de pogingendrempel al heeft bereikt, wordt overgeslagen —
 * pas "Opnieuw proberen" (herstartVastgelopenAppData) zet die weer aan.
 * Haalt bij elke poging de ACTUELE waarde op (appDataWaarde(sleutel)), dus
 * een nieuwere wijziging aan dezelfde instelling stuurt vanzelf de nieuwste
 * versie, nooit de oude, vastgelopen waarde.
 */
export async function duwOpenstaandeAppData() {
  for (const sleutel of [...appDataVuil]) {
    if ((appDataPogingen[sleutel] || 0) >= APP_DATA_MAX_POGINGEN) continue;
    const waarde = appDataWaarde(sleutel);
    if (waarde === undefined) { wisVuil(sleutel); delete appDataPogingen[sleutel]; continue; }
    const versie = appDataVersie[sleutel] || 0;
    if (await saveAppData(sleutel, waarde)) {
      if ((appDataVersie[sleutel] || 0) === versie) { wisVuil(sleutel); delete appDataPogingen[sleutel]; }
    } else {
      appDataPogingen[sleutel] = (appDataPogingen[sleutel] || 0) + 1;
    }
  }
}

/**
 * Synchronisatiestatus van app_data-sleutels, voor het "Synchronisatie"-blok
 * in Beheer — zelfde soort informatie als wachtrijStatus() voor boekingen.
 */
export function appDataStatus() {
  const vastgelopenSleutels = [...appDataVuil].filter(s => (appDataPogingen[s] || 0) >= APP_DATA_MAX_POGINGEN);
  return {
    open: appDataVuil.size - vastgelopenSleutels.length,
    vastgelopen: vastgelopenSleutels.length,
    items: vastgelopenSleutels.map(sleutel => ({
      sleutel,
      pogingen: appDataPogingen[sleutel] || 0,
      laatsteFout: laatsteAppDataFout[sleutel] || 'onbekende fout'
    }))
  };
}

/** Zet vastgelopen app_data-sleutels terug op nul pogingen, zodat de
 *  eerstvolgende sync-ronde ze weer meeneemt. Zelfde rol als
 *  herstartVastgelopen() voor de boekingen-wachtrij. */
export function herstartVastgelopenAppData() {
  let aantal = 0;
  for (const sleutel of Object.keys(appDataPogingen)) {
    if (appDataPogingen[sleutel] >= APP_DATA_MAX_POGINGEN) { delete appDataPogingen[sleutel]; aantal++; }
  }
  return aantal;
}

function appDataWaarde(sleutel) {
  if (sleutel === 'groepen') return state.GROEPEN;
  if (sleutel === 'grootboek') return state.GROOTBOEK;
  if (sleutel === 'rekeningen') return state.REKENINGEN;
  if (sleutel === 'facturen') return { lijst: state.FACTUREN, volgende: state.nxtFactuur };
  if (sleutel === 'artikelregels') return state.ARTIKELREGELS;
  if (sleutel === 'factuur_instellingen') return FACTUUR_INSTELLINGEN;
  if (sleutel === 'controle_instellingen') return CONTROLE_INSTELLINGEN;
  if (sleutel === 'btw_instellingen') return BTW_INSTELLINGEN;
  if (sleutel === 'bedrijfsgegevens') return BEDRIJFSGEGEVENS;
  if (sleutel === 'km_instellingen') return KM_INSTELLINGEN;
  if (sleutel === 'ritten') return { lijst: state.RITTEN, volgende: state.nxtRit };
  if (sleutel === 'voorraad') return { lijst: state.COVERS, volgende: state.nxtCover };
  if (sleutel === 'factuurmaker') return state.FACTUURMAKER || undefined;
  if (sleutel === 'uren') return { lijst: state.UREN, volgende: state.nxtUur };
  if (sleutel === 'activa') return { lijst: state.ACTIVA, volgende: state.nxtActivum };
  if (sleutel === 'veiling') return state.VEILING;
  if (sleutel === 'filament') return state.FILAMENT || undefined;
  if (sleutel === 'kanalen') return state.KANALEN || undefined;
  if (sleutel === 'pakket') return state.PAKKET || undefined;
  if (sleutel === 'eigen') return state.EIGEN || undefined;
  if (sleutel === 'bol_koppel') return state.BOL_KOPPEL;
  if (sleutel === 'hnvi_datums') return state.HNVI_DATUMS;
  if (sleutel === 'hnvi_extra') return state.HNVI_EXTRA;
  if (sleutel === 'relatie_extra') return state.RELATIE_EXTRA;
  if (sleutel === 'kostenplaats') return state.KOSTENPLAATS;
  if (sleutel === 'btw_verlegd') return state.BTW_VERLEGD;
  if (sleutel === 'bol_maandcijfers') return state.BOL_MAAND;
  if (sleutel === 'marge') return state.MARGE || undefined;
  if (sleutel === 'veiling_kosten') return state.VEILING_KOSTEN;
  if (sleutel === 'vergrendeld') return state.VERGRENDELD;
  if (sleutel === 'tellers') return { tx: state.nxtTx, cover: state.nxtCover, hnvi: state.nxtHnvi };
  return undefined;
}

/** Zet de tellers apart weg zodat twee apparaten geen gelijke id's uitdelen. */
export function duwTellers() {
  duwAppData('tellers', appDataWaarde('tellers'));
}

export const state = {
  dataKlaar: false,   // pas true als het laden van alle gegevens is afgerond
  TX: [],
  COVERS: [],
  HNVI_LOTS: [],
  HIST_TX: [],
  FACTUREN: [],
  nxtTx: 200,
  nxtFactuur: 1,
  editFactuurId: null,
  nxtCover: 100,
  nxtHnvi: 10,
  huidigJaar: String(Math.max(2026, Number(new Date().toLocaleDateString('sv-SE').slice(0, 4)))),
  editTxId: null,
  editCoverId: null,
  hnviSellId: null,
  hnviLaatsteDatum: null,
  hnviImportItems: [],
  loadedFromSupabase: false  // Track data source
};

export const HIST_TX_DEFAULT = [];
state.HIST_TX = load('xtenate_hist_tx_override', JSON.parse(JSON.stringify(HIST_TX_DEFAULT)));

// De maandsaldi zoals ze in de app zijn vastgelegd. Apart benoemd zodat een
// herstelactie ze binnen dezelfde sessie kan terugzetten, en niet alleen de
// override uit de browser kan weghalen.
export const MAAND_SALDOS_DEFAULT = {};

export let MAAND_SALDOS = load('xtenate_maand_saldos_override', JSON.parse(JSON.stringify(MAAND_SALDOS_DEFAULT)));

// Jaartotalen (omzet, kosten, privé opname/storting, HNVI-inkoop) zoals ingelezen uit het
// "Per Periode"-tabblad van een Excel-import. Deze zijn leidend boven de losse boekingen,
// want ze komen rechtstreeks uit de boekhouding en zijn dus de betrouwbaarste bron.
// Structuur: { "2025": {omzet, kosten, omzXt, omzBol, omzHC, priveOp, priveSt, hnviInv}, ... }
export const HOME_TOTALS_DEFAULT = {};
export let HOME_TOTALS = load('xtenate_home_totals_override', JSON.parse(JSON.stringify(HOME_TOTALS_DEFAULT)));

const TX_INIT = [];

const COVERS_INIT = [];

export function load(key, def) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : def; } catch(e) { return def; } }

export function save(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (e) {
    if (e.name === 'QuotaExceededError') {
      console.error(`Opslag is vol: kan niet meer opslaan. (${e.message})`);
      showStorageError('Opslagruimte vol', 'De browser kan niet meer opslaan. Verwijder oude data of maak ruimte vrij.');
    } else {
      console.error(`Fout bij opslaan: ${e.message}`, e);
      showStorageError('Opslagfout', 'Er is een fout opgetreden bij het opslaan. Herlaad de pagina en probeer opnieuw.');
    }
  }
}

function showStorageError(titel, boodschap) {
  if (typeof window !== 'undefined' && window.alert) {
    alert(`⚠️ ${titel}\n\n${boodschap}`);
  }
}

/** Diepe kopie, zodat werkgegevens en standaardwaarden nooit hetzelfde object zijn. */
export const kopie = v => JSON.parse(JSON.stringify(v));

state.TX = load('xtenate_tx', JSON.parse(JSON.stringify(TX_INIT)));

state.COVERS = load('xtenate_covers', JSON.parse(JSON.stringify(COVERS_INIT)));

// Relaties (fase 4a van de facturenmodule): een echte Supabase-tabel, geen
// app_data-lijstje zoals GROEPEN/GROOTBOEK — wat hier lokaal staat is dus
// alleen een offline-cache, ververst zodra loadDataHybrid() lukt, nooit de
// bron van waarheid.
state.RELATIES = load('xtenate_relaties_cache', []);

export function saveRelatiesCache() {
  save('xtenate_relaties_cache', state.RELATIES);
}

// Voorraadartikelen van vóór de categorie-indeling aanvullen. Alles wat er al
// stond is een Funny Cover; inkoopprijs en minimumvoorraad blijven leeg tot ze
// zijn ingevuld, zodat de app niet met verzonnen waarden gaat rekenen.
export const GROEPEN_STANDAARD = [
  { id: 'covers', naam: 'Artikelen' },
  { id: 'hoezen', naam: 'Hoezen' },
  { id: 'pophouders', naam: 'Pop Houders' },
  { id: 'accessoires', naam: 'Accessoires' },
  { id: 'overig', naam: 'Overig' }
];

// De drempel waaronder de voorraad als 'laag' geldt, voor artikelen die geen
// eigen minimum hebben. Een artikel met een ingevuld `minVoorraad` blijft dat
// gebruiken; deze waarde geldt alleen als terugval. Instelbaar in Beheer.
export const STANDAARD_MIN_VOORRAAD_FABRIEK = 3;

export let VOORRAAD_INSTELLINGEN = load('xtenate_voorraad_instellingen', {
  standaardMin: STANDAARD_MIN_VOORRAAD_FABRIEK
});

/** De geldende standaarddrempel. Lees dit, niet de fabriekswaarde. */
export function standaardMinVoorraad() {
  const n = Number(VOORRAAD_INSTELLINGEN?.standaardMin);
  return Number.isFinite(n) && n >= 0 ? n : STANDAARD_MIN_VOORRAAD_FABRIEK;
}

export function saveVoorraadInstellingen(nieuwe) {
  if (nieuwe) VOORRAAD_INSTELLINGEN = { ...VOORRAAD_INSTELLINGEN, ...nieuwe };
  save('xtenate_voorraad_instellingen', VOORRAAD_INSTELLINGEN);
  duwAppData('voorraad_instellingen', VOORRAAD_INSTELLINGEN);
}

// Productgroepen zijn zelf te beheren, dus ze staan in de opslag en niet vast
// in de code. De vijf hierboven zijn alleen het vertrekpunt.
state.GROEPEN = load('xtenate_voorraad_groepen', GROEPEN_STANDAARD)
  .filter(g => g && g.id && g.naam);
if (!state.GROEPEN.length) state.GROEPEN = [...GROEPEN_STANDAARD];

export function saveGroepen() {
  save('xtenate_voorraad_groepen', state.GROEPEN);
  duwAppData('groepen', state.GROEPEN);
}

/** De groep waar artikelen in vallen als er niets anders bekend is. */
export function standaardGroep() {
  return state.GROEPEN.some(g => g.id === 'covers') ? 'covers' : state.GROEPEN[0].id;
}

export function groepNaam(id) {
  return state.GROEPEN.find(g => g.id === id)?.naam || id || '—';
}

// ─── GROOTBOEK EN REKENINGEN (fase 1, zelfregistratie) ─────────────────────
// Zelfde patroon als GROEPEN hierboven: zelf te beheren, dus in de opslag en
// niet vast in de code.
//
// GROOTBOEK_STANDAARD/REKENINGEN_STANDAARD is de terugval voor iedereen
// zonder eigen, al opgeslagen schema — zowel een gloednieuwe gebruiker als
// (via localStorage/app_data) deze installatie zelf, ná de eenmalige
// overname die eerder vanuit de toen nog hardgecodeerde GBNM/REKNM in
// helpers.js is gebeurd en inmiddels bevestigd in app_data staat (25
// grootboekrekeningen, 5 rekeningen). Die overname was een eenmalige,
// afgeronde stap; GBNM/REKNM zelf bestaan niet meer.

export const GROOTBOEK_STANDAARD = [
  { nummer: '600',  naam: 'Privé storting' },
  { nummer: '601',  naam: 'Privé opname' },
  { nummer: '4300', naam: 'Kantoorkosten' },
  { nummer: '4295', naam: 'Invoerrechten en inklaringskosten' },
  { nummer: '4350', naam: 'Bankkosten' },
  { nummer: '4700', naam: 'Marketing en reclame' },
  { nummer: '4900', naam: 'Overige kosten' },
  { nummer: '7000', naam: 'Inkoop' },
  { nummer: '8000', naam: 'Omzet' }
];

export const REKENINGEN_STANDAARD = [
  { nummer: '1010', naam: 'Bank', isHoofdrekening: true }
];

state.GROOTBOEK = load('xtenate_grootboek', GROOTBOEK_STANDAARD)
  .filter(g => g && g.nummer && g.naam);
if (!state.GROOTBOEK.length) state.GROOTBOEK = [...GROOTBOEK_STANDAARD];

state.REKENINGEN = load('xtenate_rekeningen', REKENINGEN_STANDAARD)
  .filter(r => r && r.nummer && r.naam);
if (!state.REKENINGEN.length) state.REKENINGEN = [...REKENINGEN_STANDAARD];

export function saveGrootboek() {
  save('xtenate_grootboek', state.GROOTBOEK);
  duwAppData('grootboek', state.GROOTBOEK);
}

export function saveRekeningen() {
  save('xtenate_rekeningen', state.REKENINGEN);
  duwAppData('rekeningen', state.REKENINGEN);
}

/** {nummer: naam}, precies de vorm van het vroegere GBNM — voor plekken die
 *  een tabel opzoeken in plaats van één nummer. */
export function grootboekNamen() {
  return Object.fromEntries(state.GROOTBOEK.map(g => [g.nummer, g.naam]));
}

/** {nummer: naam}, precies de vorm van het vroegere REKNM. */
export function rekeningNamen() {
  return Object.fromEntries(state.REKENINGEN.map(r => [r.nummer, r.naam]));
}

/**
 * state.GROOTBOEK gegroepeerd voor een <select>, in dezelfde rubrieken en
 * volgorde als de vaste optgroups die nu nog in index.html staan — bepaald
 * op precies dezelfde nummerbereiken die de rest van de app al aanneemt
 * (isOmzet()/OMZET_GB in de JS, rubriek_van() in Supabase): 8xxx omzet, 7xxx
 * inkoop, 4xxx kosten, 600/601 privé, de rest overig. Geeft alleen niet-lege
 * rubrieken terug.
 */
export function grootboekOptgroepen() {
  const rubriek = nummer => {
    if (nummer === '600' || nummer === '601') return 'Privé';
    if (nummer.startsWith('8')) return 'Omzet';
    if (nummer.startsWith('7')) return 'Inkoop';
    if (nummer.startsWith('4')) return 'Kosten';
    return 'Overig';
  };
  const VOLGORDE = ['Omzet', 'Inkoop', 'Kosten', 'Privé', 'Overig'];
  const groepen = new Map(VOLGORDE.map(v => [v, []]));
  state.GROOTBOEK.filter(g => !g.gearchiveerd).sort((a, b) => a.nummer.localeCompare(b.nummer)).forEach(g => {
    groepen.get(rubriek(g.nummer)).push(g);
  });
  return VOLGORDE.map(naam => ({ naam, rekeningen: groepen.get(naam) })).filter(g => g.rekeningen.length);
}

/** state.REKENINGEN gesorteerd, hoofdrekening eerst — voor een <select>. */
export function rekeningenLijst() {
  return [...state.REKENINGEN].sort((a, b) =>
    (b.isHoofdrekening ? 1 : 0) - (a.isHoofdrekening ? 1 : 0) || a.nummer.localeCompare(b.nummer));
}

/** Alleen de dagboeken die je nog mag kiezen; `huidig` blijft erbij, ook als die gearchiveerd is. */
export function actieveRekeningen(huidig) {
  return rekeningenLijst().filter(r => !r.gearchiveerd || String(r.nummer) === String(huidig));
}

/** Maakt van een naam een bruikbaar, uniek id. */
export function groepId(naam) {
  const basis = String(naam).toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'groep';
  let id = basis, n = 2;
  while (state.GROEPEN.some(g => g.id === id)) id = `${basis}-${n++}`;
  return id;
}

/**
 * Vult ontbrekende voorraadvelden aan. Draait niet alleen bij het opstarten,
 * maar ook na een Excel-import of cloud-download: die vervangen de hele lijst
 * en zouden je indeling anders elke keer wissen. `vorige` is de lijst zoals
 * die er vóór de vervanging uitzag, zodat groep, inkoopprijs en meldgrens
 * behouden blijven — gekoppeld op id, en anders op artikelnaam.
 */
/** Jaargegevens samenvoegen zonder een bekend cijfer door een leeg te vervangen. */
function voegJarenSamen(oud = {}, nieuw = {}) {
  const uit = { ...oud };
  for (const [jaar, waarden] of Object.entries(nieuw)) {
    const bestaand = uit[jaar] || {};
    uit[jaar] = {
      // Een bestand van een later jaar noemt oudere jaren wel bij naam, maar
      // kent daar geen eindstand van. Die mag de al bekende stand niet wissen.
      eind: waarden.eind ?? bestaand.eind ?? null,
      inkoop: waarden.inkoop ?? bestaand.inkoop ?? null,
      verkocht: waarden.verkocht ?? bestaand.verkocht ?? null,
      retour: waarden.retour ?? bestaand.retour ?? null
    };
  }
  return uit;
}

/**
 * Jaarcijfers uit een import van een afgesloten jaar toevoegen aan de
 * bestaande artikelen. De huidige voorraad blijft ongemoeid: een bestand uit
 * 2024 zegt niets over wat er vandaag op de plank ligt, alleen over hoe dat
 * jaar is verlopen. Artikelen die je toen wel had en nu niet meer, komen erbij
 * met voorraad 0 zodat je dat jaar kunt terugkijken.
 */
export function voegJaarcijfersToe(huidig, uitBestand) {
  const sleutel = c => String(c.artikel || '').trim().toLowerCase();
  const opNaam = new Map(huidig.map(c => [sleutel(c), c]));

  for (const nieuw of uitBestand || []) {
    const bestaand = opNaam.get(sleutel(nieuw));
    if (bestaand) {
      bestaand.jaren = voegJarenSamen(bestaand.jaren, nieuw.jaren);
      if (bestaand.prijs == null && nieuw.prijs != null) bestaand.prijs = nieuw.prijs;
    } else {
      const toegevoegd = {
        ...nieuw,
        voorraad: 0,
        uitAssortiment: true,
        categorie: nieuw.categorie || standaardGroep()
      };
      huidig.push(toegevoegd);
      opNaam.set(sleutel(toegevoegd), toegevoegd);
    }
  }
  return huidig;
}

export function normaliseerVoorraad(lijst, vorige = []) {
  const sleutel = c => String(c.artikel || '').trim().toLowerCase();
  const opNaam = new Map(vorige.map(c => [sleutel(c), c]));
  const verwerkt = new Set();

  const nieuw = (lijst || []).map(c => {
    // Koppelen gebeurt op naam, niet op nummer. De import deelt nummers uit op
    // volgorde vanaf 200, dus het eerste artikel in het ene bestand kreeg
    // hetzelfde nummer als het eerste in het andere. Daardoor erfde de Kerstman
    // de verkoopcijfers van de luchtcompressor.
    const oud = opNaam.get(sleutel(c)) || {};
    verwerkt.add(sleutel(c));
    const jaren = voegJarenSamen(oud.jaren, c.jaren);
    if (c.omzet2026 != null && jaren['2026']?.verkocht == null) {
      jaren['2026'] = { eind: jaren['2026']?.eind ?? null, verkocht: c.omzet2026 };
    }
    return {
      ...c,
      // Een bestaand artikel houdt zijn eigen nummer, zodat de koppeling met de
      // cloud niet elke import verspringt.
      id: oud.id ?? c.id,
      categorie: c.categorie || oud.categorie || standaardGroep(),
      inkoopprijs: c.inkoopprijs ?? oud.inkoopprijs ?? null,
      minVoorraad: c.minVoorraad ?? oud.minVoorraad ?? null,
      prijs: c.prijs ?? oud.prijs ?? null,
      jaren
    };
  });

  // Artikelen die je vroeger verkocht maar die niet meer in het nieuwste
  // bestand staan, blijven bewaard. Zonder dit verdween een luchtcompressor
  // uit 2024 volledig zodra je 2026 importeerde, inclusief zijn geschiedenis,
  // en kon je dat jaar niet meer terugkijken. Ze staan nu op nul en zijn
  // gemarkeerd als uit het assortiment.
  const bewaard = vorige
    .filter(c => !verwerkt.has(sleutel(c)))
    .map(c => ({ ...c, voorraad: 0, uitAssortiment: true }));

  return [...nieuw, ...bewaard];
}

state.COVERS = normaliseerVoorraad(state.COVERS);

state.HNVI_LOTS = load('xtenate_hnvi', []);

state.HNVI_LOTS = state.HNVI_LOTS.map((i,idx) => ({...i, _key: i._key || String(i.id || idx)}));

state.nxtTx = load('xtenate_nxtTx', 200);

state.nxtCover = load('xtenate_nxtCover', 100);

state.nxtHnvi = load('xtenate_nxtHnvi', 10);

export function saveTxData() { save('xtenate_tx', state.TX); save('xtenate_nxtTx', state.nxtTx); duwTellers(); }

/** Bewaart wijzigingen in de historische jaren (2022 t/m 2025). */
export function saveHistTxData() { save('xtenate_hist_tx_override', state.HIST_TX); }

export function saveCoversData() {
  save('xtenate_covers', state.COVERS); save('xtenate_nxtCover', state.nxtCover); duwTellers();
  duwAppData('voorraad', { lijst: state.COVERS, volgende: state.nxtCover });
}

/** Instellingen van de factuurmaker (indeling, kleur, logo) naar de cloud; het concept blijft lokaal. */
state.FACTUURMAKER = null;
export function bewaarFactuurmakerInstellingen(instellingen) {
  state.FACTUURMAKER = instellingen;
  duwAppData('factuurmaker', instellingen);
}

// Extra gegevens per relatie (zoeksleutel, bedrijfsnaam, btw-plichtig, contact, notitie, ...) en de
// kostenplaats per boeking staan los in app_data. Zo blijven de tabellen relaties en boekingen
// ongewijzigd en raakt dit de sync van boekingen niet. Een leeg veld bewaren we als '' zodat het
// ook op andere apparaten het oude waarde overschrijft.
state.RELATIE_EXTRA = load('xtenate_relatie_extra', {});
state.KOSTENPLAATS = load('xtenate_kostenplaats', {});
// Maandcijfers uit de Bol-factuurspecificaties (per factuurnummer); alleen om te tonen, los van boekingen.
state.BOL_MAAND = load('xtenate_bol_maand', {});
export function bewaarBolMaand(lijst) {
  state.BOL_MAAND = { ...state.BOL_MAAND, ...lijst };
  save('xtenate_bol_maand', state.BOL_MAAND);
  duwAppData('bol_maandcijfers', state.BOL_MAAND);
}
// Kostprijs- en margeberekening (Marge-pagina): kosten, artikelen en prijzen per kanaal.
// null zolang er niets is bewaard; dan toont de pagina de startwaarden.
state.MARGE = load('xtenate_marge', null);
export function bewaarMarge(data) {
  state.MARGE = data;
  save('xtenate_marge', state.MARGE);
  duwAppData('marge', state.MARGE);
}
// Bijkomende kosten per veiling (vervoer, verzending, enz.), per veilingdatum. Alleen voor het
// veilingoverzicht op de HNVI-pagina; het raakt de loten en de boekingen niet.
state.VEILING_KOSTEN = load('xtenate_veiling_kosten', {});
export function zetVeilingKosten(datum, bedrag) {
  const b = Math.round((Number(bedrag) || 0) * 100) / 100;
  if (b > 0) state.VEILING_KOSTEN[datum] = b; else delete state.VEILING_KOSTEN[datum];
  save('xtenate_veiling_kosten', state.VEILING_KOSTEN);
  duwAppData('veiling_kosten', state.VEILING_KOSTEN);
}
export function bewaarRelatieExtra(relatieId, velden) {
  state.RELATIE_EXTRA[relatieId] = { ...(state.RELATIE_EXTRA[relatieId] || {}), ...velden };
  save('xtenate_relatie_extra', state.RELATIE_EXTRA);
  duwAppData('relatie_extra', state.RELATIE_EXTRA);
}
export function zetKostenplaats(boekingId, naam) {
  const sleutel = String(boekingId), nieuw = String(naam || '').trim();
  if ((state.KOSTENPLAATS[sleutel] || '') === nieuw) return;
  if (!nieuw && !(sleutel in state.KOSTENPLAATS)) return;
  state.KOSTENPLAATS[sleutel] = nieuw;
  save('xtenate_kostenplaats', state.KOSTENPLAATS);
  duwAppData('kostenplaats', state.KOSTENPLAATS);
}
// Btw verlegd / buitenland (rubriek 4a of 4b), per boeking: { rubriek, pct, bedrag }. Net als de
// kostenplaats los in app_data, zodat de boekingen en de database niet veranderen. Een
// weggehaalde markering blijft als null staan, zodat de cloud hem niet terugbrengt.
state.BTW_VERLEGD = load('xtenate_btw_verlegd', {});
export function btwVerlegdVan(boekingId) {
  const v = state.BTW_VERLEGD[String(boekingId)];
  return v && (v.rubriek === '4a' || v.rubriek === '4b') ? v : null;
}
/** Zet of wis de markering. `grondslag` is het boekingsbedrag (zonder btw); de btw wordt daarover berekend. */
export function zetBtwVerlegd(boekingId, gegevens, grondslag = 0) {
  const sleutel = String(boekingId);
  const nieuw = gegevens ? { rubriek: gegevens.rubriek, pct: Number(gegevens.pct) || 0, bedrag: Math.round((Number(grondslag) || 0) * (Number(gegevens.pct) || 0)) / 100 } : null;
  const oud = state.BTW_VERLEGD[sleutel] ?? null;
  if (JSON.stringify(oud) === JSON.stringify(nieuw)) return;
  if (!nieuw && !(sleutel in state.BTW_VERLEGD)) return;
  state.BTW_VERLEGD[sleutel] = nieuw;
  save('xtenate_btw_verlegd', state.BTW_VERLEGD);
  duwAppData('btw_verlegd', state.BTW_VERLEGD);
}
export function kostenplaatsVan(boekingId) { return state.KOSTENPLAATS[String(boekingId)] || ''; }
export function kostenplaatsNamen() {
  return [...new Set(Object.values(state.KOSTENPLAATS).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'nl'));
}

// Verkoopdatums van HNVI-loten staan ook los in app_data. De tabel hnvi_loten
// heeft daar mogelijk nog geen kolom voor; zonder deze kopie verdwijnt de datum
// zodra de loten opnieuw uit de database komen. Sleutel = lot-sleutel.
state.HNVI_DATUMS = load('xtenate_hnvi_datums', {});

/** Zet de datums van de loten in de aparte lijst; een lot op voorraad verliest zijn datum. */
function werkHnviDatumsBij() {
  let gewijzigd = false;
  for (const l of state.HNVI_LOTS || []) {
    const sleutel = String(l._key || l.id);
    if (l.status === 'verkocht' && l.verkoopDatum) {
      if (state.HNVI_DATUMS[sleutel] !== l.verkoopDatum) { state.HNVI_DATUMS[sleutel] = l.verkoopDatum; gewijzigd = true; }
    } else if (l.status === 'voorraad' && sleutel in state.HNVI_DATUMS) {
      delete state.HNVI_DATUMS[sleutel]; gewijzigd = true;
    }
  }
  return gewijzigd;
}

/** Vult ontbrekende verkoopdatums van de loten aan uit de aparte lijst. */
export function pasHnviDatumsToe() {
  for (const l of state.HNVI_LOTS || []) {
    const d = state.HNVI_DATUMS[String(l._key || l.id)];
    if (d && !l.verkoopDatum && l.status === 'verkocht') l.verkoopDatum = d;
  }
}

pasHnviDatumsToe();

// Aantal stuks, verkochte stuks en "opbrengst staat al in de bank" staan op dezelfde
// manier los bewaard, omdat de tabel hnvi_loten daar geen kolommen voor heeft.
state.HNVI_EXTRA = load('xtenate_hnvi_extra', {});
const EXTRA_VELDEN = ['aantal', 'verkochtAantal', 'opbrengstInBank', 'factuur'];

function extraVan(l) {
  const e = {};
  if (Number(l.aantal) > 1) e.aantal = Math.floor(Number(l.aantal));
  if (l.verkochtAantal != null && l.verkochtAantal !== '' && Number.isFinite(Number(l.verkochtAantal))) e.verkochtAantal = Math.floor(Number(l.verkochtAantal));
  if (l.opbrengstInBank) e.opbrengstInBank = true;
  if (l.factuur) e.factuur = String(l.factuur);
  return e;
}

function werkHnviExtraBij() {
  let gewijzigd = false;
  for (const l of state.HNVI_LOTS || []) {
    const sleutel = String(l._key || l.id);
    const e = extraVan(l);
    const oud = state.HNVI_EXTRA[sleutel];
    if (Object.keys(e).length) {
      if (JSON.stringify(oud) !== JSON.stringify(e)) { state.HNVI_EXTRA[sleutel] = e; gewijzigd = true; }
    } else if (oud) { delete state.HNVI_EXTRA[sleutel]; gewijzigd = true; }
  }
  return gewijzigd;
}

/** Vult ontbrekende extra velden van de loten aan uit de aparte lijst (na laden uit de database). */
export function pasHnviExtraToe() {
  for (const l of state.HNVI_LOTS || []) {
    const e = state.HNVI_EXTRA[String(l._key || l.id)];
    if (!e) continue;
    for (const v of EXTRA_VELDEN) if ((l[v] == null || l[v] === '') && e[v] != null) l[v] = e[v];
  }
}

pasHnviExtraToe();

export function saveHnviData() {
  save('xtenate_hnvi', state.HNVI_LOTS); save('xtenate_nxtHnvi', state.nxtHnvi);
  if (werkHnviDatumsBij()) { save('xtenate_hnvi_datums', state.HNVI_DATUMS); duwAppData('hnvi_datums', state.HNVI_DATUMS); }
  if (werkHnviExtraBij()) { save('xtenate_hnvi_extra', state.HNVI_EXTRA); duwAppData('hnvi_extra', state.HNVI_EXTRA); }
  duwTellers();
}

// ─── FACTUREN (fase 7) ─────────────────────────────────────────────────────
// Debiteuren en crediteuren staan naast de boekingen, niet erin. Er is geen
// _DEFAULT: facturen beginnen leeg, er valt niets te herstellen naar standaard.
// Een lege of beschadigde opslag levert dus gewoon een lege lijst op, en de
// bestaande 634 boekingen blijven daarbij onaangeroerd.
state.FACTUREN = load('xtenate_facturen', []);
state.nxtFactuur = load('xtenate_nxt_factuur', 1);

// Inkoop- en verkoopregels per artikel (voor kostprijs, opbrengst en winst). Naast de voorraad,
// niet erin: de voorraadtelling zelf wordt hierdoor niet aangepast.
state.ARTIKELREGELS = (() => {
  const v = load('xtenate_artikelregels', null);
  return {
    inkopen: Array.isArray(v?.inkopen) ? v.inkopen : [],
    verkopen: Array.isArray(v?.verkopen) ? v.verkopen : []
  };
})();

export function saveArtikelRegels() {
  save('xtenate_artikelregels', state.ARTIKELREGELS);
  duwAppData('artikelregels', state.ARTIKELREGELS);
}

export const FACTUUR_INSTELLINGEN_STANDAARD = {
  betaaltermijnDebiteur: 30,
  betaaltermijnCrediteur: 14,
  waarschuwDagen: 7
};
export let FACTUUR_INSTELLINGEN = load('xtenate_factuur_instellingen',
  JSON.parse(JSON.stringify(FACTUUR_INSTELLINGEN_STANDAARD)));

export function saveFacturen() {
  save('xtenate_facturen', state.FACTUREN);
  save('xtenate_nxt_factuur', state.nxtFactuur);
  duwAppData('facturen', { lijst: state.FACTUREN, volgende: state.nxtFactuur });
}

export function saveFactuurInstellingen(nieuwe) {
  if (nieuwe) FACTUUR_INSTELLINGEN = { ...FACTUUR_INSTELLINGEN, ...nieuwe };
  save('xtenate_factuur_instellingen', FACTUUR_INSTELLINGEN);
  duwAppData('factuur_instellingen', FACTUUR_INSTELLINGEN);
}

// ─── CONTROLE (referentiewaarden voor Gegevenscontrole/Uitvoeren/Herstel) ──
// Sommige controles vergelijken de administratie met een getal dat alleen jij
// kunt bevestigen — bijvoorbeeld een jaartotaal dat je zelf hebt nagerekend
// tegen het Per Periode-tabblad. Zulke getallen stonden eerder vast in de
// code; nu staan ze hier, leeg totdat jij ze in Beheer invult. Staat een
// waarde nog op null, dan slaat de bijbehorende controle die stap gewoon over
// in plaats van een verschil te melden tegen 0.
export let CONTROLE_INSTELLINGEN = load('xtenate_controle_instellingen', {
  jaartotaal2022PriveSt: null
});

export function saveControleInstellingen(nieuwe) {
  if (nieuwe) CONTROLE_INSTELLINGEN = { ...CONTROLE_INSTELLINGEN, ...nieuwe };
  save('xtenate_controle_instellingen', CONTROLE_INSTELLINGEN);
  duwAppData('controle_instellingen', CONTROLE_INSTELLINGEN);
}

// ─── BTW (fase 1) ───────────────────────────────────────────────────────────
// De instelling en een simpele afleiding, in hetzelfde patroon als
// CONTROLE_INSTELLINGEN. Inmiddels wel degelijk gebruikt: isBtwPlichtig()
// hieronder bepaalt in bank.js of het BTW-veld op het boekingformulier
// verschijnt, en btw.js gebruikt btwPlichtigVanaf rechtstreeks om het
// overgangskwartaal te herkennen.
export let BTW_INSTELLINGEN = load('xtenate_btw_instellingen', {
  btwPlichtigVanaf: null   // 'YYYY-MM-DD', of null zolang er geen BTW-plicht is
});

export function saveBtwInstellingen(nieuwe) {
  if (nieuwe) BTW_INSTELLINGEN = { ...BTW_INSTELLINGEN, ...nieuwe };
  save('xtenate_btw_instellingen', BTW_INSTELLINGEN);
  duwAppData('btw_instellingen', BTW_INSTELLINGEN);
}

/**
 * Valt deze datum (tekst, 'YYYY-MM-DD') onder de BTW-plicht? Zonder ingestelde
 * datum, of zonder geldige invoerdatum, altijd nee. De omslagdatum zelf telt
 * mee ("vanaf" is inclusief). Vergelijking gebeurt als tekst, net als de rest
 * van de app doet met datums — die blijven hier altijd 'YYYY-MM-DD', nooit
 * een Date-object, dus dat is even betrouwbaar als een echte datumvergelijking
 * en voorkomt tijdzone-eigenaardigheden.
 */
/**
 * Is de kleineondernemersregeling (KOR) actief? Dan trek je geen voorbelasting af, ook
 * niet over btw die je zelf moet verleggen (rubriek 5b blijft 0). Is er niets ingesteld,
 * dan volgt dit de btw-plicht: zonder btw-plicht is de KOR actief.
 */
export function korActief() {
  const v = BTW_INSTELLINGEN?.korActief;
  return typeof v === 'boolean' ? v : !BTW_INSTELLINGEN?.btwPlichtigVanaf;
}

export function isBtwPlichtig(datum) {
  const vanaf = BTW_INSTELLINGEN?.btwPlichtigVanaf;
  if (!vanaf || !datum) return false;
  return String(datum) >= String(vanaf);
}

// ─── BEDRIJFSGEGEVENS (fase 5, zelfregistratie) ────────────────────────────
// Alles optioneel en leeg totdat jij het invult — precies hetzelfde patroon
// als CONTROLE_INSTELLINGEN/BTW_INSTELLINGEN hierboven. Werkt op dit moment
// alleen door in de footer van de factuur-pdf (facturen-ui.js): zonder een
// ingevulde naam blijft die exact de bestaande "Interne kopie"-tekst tonen.
export let BEDRIJFSGEGEVENS = load('xtenate_bedrijfsgegevens', {
  naam: null,
  adres: null,
  postcodePlaats: null,
  kvkNummer: null,
  btwNummer: null
});

/** De bedrijfsnaam uit de factuurinstellingen, of leeg. */
export const bedrijfsNaam = () => String(BEDRIJFSGEGEVENS?.naam || '').trim();
export const uitAdministratie = () => bedrijfsNaam() ? `de administratie van ${bedrijfsNaam()}` : 'de administratie';

export function saveBedrijfsgegevens(nieuwe) {
  if (nieuwe) BEDRIJFSGEGEVENS = { ...BEDRIJFSGEGEVENS, ...nieuwe };
  save('xtenate_bedrijfsgegevens', BEDRIJFSGEGEVENS);
  duwAppData('bedrijfsgegevens', BEDRIJFSGEGEVENS);
  window.toonMerk?.();
}

// ─── KILOMETERREGISTRATIE ───────────────────────────────────────────────────
// Kleinste eerste versie: alleen ritten registreren en het eigen jaartotaal
// zien. Geen boeking, geen koppeling met de IB-berekening (belasting.js) of
// de aangifte-pdf — dat is een latere, bewuste stap.
//
// Het tarief per kilometer is expliciet geen constante in de code: de
// Belastingdienst past dit jaarlijks aan, dus dit is een instelling, precies
// hetzelfde patroon als BTW_INSTELLINGEN/BEDRIJFSGEGEVENS hierboven. Zolang
// er geen tarief is ingevuld, wordt er nergens een bedrag berekend — km.js's
// kmTarief()/kmAftrek() geven dan null terug, nooit een vals nulbedrag.
export let KM_INSTELLINGEN = load('xtenate_km_instellingen', {
  tariefPerKm: null
});

export function saveKmInstellingen(nieuwe) {
  if (nieuwe) KM_INSTELLINGEN = { ...KM_INSTELLINGEN, ...nieuwe };
  save('xtenate_km_instellingen', KM_INSTELLINGEN);
  duwAppData('km_instellingen', KM_INSTELLINGEN);
}

// Ritten zelf: zelfde opzet als FACTUREN — een array plus een eigen teller.
state.RITTEN = load('xtenate_ritten', []);
state.nxtRit = load('xtenate_nxt_rit', 1);

// ─── URENREGISTRATIE ────────────────────────────────────────────────────────
// Uren die je aan je onderneming besteedt, voor het urencriterium (1.225 uur per jaar).
// Staan naast de boekingen en raken de cijfers niet; ze gaan wel mee naar de cloud.
state.UREN = load('xtenate_uren', []);
state.nxtUur = load('xtenate_nxt_uur', 1);

export function saveUren() {
  save('xtenate_uren', state.UREN);
  save('xtenate_nxt_uur', state.nxtUur);
  duwAppData('uren', { lijst: state.UREN, volgende: state.nxtUur });
}

export function saveRitten() {
  save('xtenate_ritten', state.RITTEN);
  save('xtenate_nxt_rit', state.nxtRit);
  duwAppData('ritten', { lijst: state.RITTEN, volgende: state.nxtRit });
}

// ─── ACTIVAREGISTER (afschrijvingen) ───────────────────────────────────────
// Kleinste eerste versie: alleen vastleggen en het eigen jaaroverzicht zien.
// Nog niet gekoppeld aan de winstberekening in belasting.js of aan een
// bankboeking — net als bij kilometers zijn dat bewuste, latere stappen.
//
// Gebruiksduur/restwaarde staan per activum, niet als globale instelling
// zoals KM_INSTELLINGEN: dat verschilt juist per soort bedrijfsmiddel.
state.ACTIVA = load('xtenate_activa', []);
state.nxtActivum = load('xtenate_nxt_activum', 1);

export function saveActiva() {
  save('xtenate_activa', state.ACTIVA);
  save('xtenate_nxt_activum', state.nxtActivum);
  duwAppData('activa', { lijst: state.ACTIVA, volgende: state.nxtActivum });
}

// ─── VEILING (twee tabbladen uit de Excel) ─────────────────────────────────
// Een eigen onderdeel naast HNVI en Voorraad: een kopie van de tabbladen
// "Veiling inkopenVerkopen" en "Veiling Voorraad". Een nieuwe import
// vervangt deze kopie; er wordt niets in HNVI of Voorraad aangepast.
state.VEILING = load('xtenate_veiling', null);

// ─── VERGRENDELDE PERIODES ─────────────────────────────────────────────────
// Een afgesloten jaar of kwartaal ("2025" of "2026-Q1") kun je op slot zetten,
// bijvoorbeeld zodra de aangifte is ingediend. Boekingen in zo'n periode kun je
// niet meer wijzigen, verwijderen of toevoegen: een correctie boek je als nieuwe
// boeking in de lopende periode. De lijst blijft onder dezelfde sleutel staan als
// toen er alleen jaren in zaten, dus bestaande vergrendelde jaren blijven gelden.
state.VERGRENDELD = load('xtenate_vergrendeld', []);

const kwartaalSleutel = datum => `${String(datum).slice(0, 4)}-Q${Math.ceil(Number(String(datum).slice(5, 7)) / 3)}`;

/** Leesbare naam: "2025" -> "jaar 2025", "2026-Q1" -> "1e kwartaal 2026". */
export function periodeLabel(sleutel) {
  const m = /^(\d{4})-Q([1-4])$/.exec(String(sleutel));
  return m ? `${m[2]}e kwartaal ${m[1]}` : `jaar ${sleutel}`;
}

/**
 * Welke vergrendeling geldt voor deze datum? Geeft de sleutel ("2025" of "2026-Q1") of null.
 * Een jaartal ("2026") betekent: is er in dat jaar iets vergrendeld (jaar of een kwartaal)?
 */
export function vergrendeldePeriode(datum) {
  const lijst = state.VERGRENDELD || [];
  const d = String(datum || '');
  if (!/^\d{4}/.test(d)) return null;
  if (d.length === 4) return lijst.find(k => k.slice(0, 4) === d) || null;
  if (lijst.includes(d.slice(0, 4))) return d.slice(0, 4);
  if (!/^\d{4}-\d{2}/.test(d)) return null;
  const q = kwartaalSleutel(d);
  return lijst.includes(q) ? q : null;
}

export function jaarIsVergrendeld(datum) {
  return !!vergrendeldePeriode(datum);
}

/**
 * Stopt een wijziging in een vergrendelde periode. Geeft true terug als er (minstens)
 * één datum vergrendeld is; de gebruiker krijgt dan de melding. `wat` is bijvoorbeeld
 * "wijzigen", "verwijderen" of "toevoegen".
 */
export function blokkeerVergrendeld(datums, wat = 'wijzigen', ding = 'Boeking') {
  const lijst = (Array.isArray(datums) ? datums : [datums]).filter(Boolean);
  const sleutels = [...new Set(lijst.map(vergrendeldePeriode).filter(Boolean))];
  if (!sleutels.length) return false;
  window.alert(
    `🔒 ${ding} ${wat} kan niet: ${sleutels.map(periodeLabel).join(' en ')} is vergrendeld.\n\n` +
    `Een correctie in een afgesloten periode doe je met een nieuwe boeking in de huidige periode ` +
    `(bijvoorbeeld een memoriaalboeking onder Dagboeken), met een datum van nu.\n\n` +
    `Moet het oude gegeven echt zelf worden aangepast? Ontgrendel dan eerst de periode, bij Beheer, BTW of Jaarafsluiting.`);
  return true;
}

/**
 * Alleen voor cijfers die per heel jaar worden bijgehouden (voorraad, balans, tarieven): geldt alleen
 * als het hele jaar op slot staat, niet bij een los kwartaal.
 */
export function blokkeerJaar(jaar, wat = 'wijzigen', ding = 'Voorraad') {
  return (state.VERGRENDELD || []).includes(String(jaar)) && blokkeerVergrendeld(String(jaar), wat, ding);
}

const jaarKern = j => JSON.stringify([j?.eind ?? null, j?.inkoop ?? null, j?.verkocht ?? null, Number(j?.retour) || 0]);

/** Vergrendelde jaren waarvan de voorraadcijfers van een artikel zouden veranderen. */
export function geraakteSlotJaren(oud = {}, nieuw = {}) {
  return (state.VERGRENDELD || []).filter(k => /^\d{4}$/.test(k) && jaarKern(oud?.[k]) !== jaarKern(nieuw?.[k]));
}

/** Vergrendelde jaren waarin dit artikel voorraadcijfers heeft. */
export function slotJarenVan(artikel) {
  return geraakteSlotJaren(artikel?.jaren, {});
}

export function zetPeriodeVergrendeld(sleutel, aan) {
  const nu = new Set(state.VERGRENDELD || []);
  if (aan) nu.add(String(sleutel)); else nu.delete(String(sleutel));
  state.VERGRENDELD = [...nu].sort();
  save('xtenate_vergrendeld', state.VERGRENDELD);
  duwAppData('vergrendeld', state.VERGRENDELD);
}

/** Zelfde als zetPeriodeVergrendeld; de oude naam blijft bestaan voor bestaande aanroepen. */
export const zetJaarVergrendeld = zetPeriodeVergrendeld;

export function saveVeiling() {
  save('xtenate_veiling', state.VEILING);
  duwAppData('veiling', state.VEILING);
}

// ─── PAKKET (pakketmaat en verpakking per artikel, minimumwinst; alleen voor winstoverzichten) ───
state.PAKKET = load('xtenate_pakket', null);
state.EIGEN = load('xtenate_eigen', null);
zetEigenWaarden(state.EIGEN);
export function saveEigen(waarde) {
  if (waarde) state.EIGEN = waarde;
  zetEigenWaarden(state.EIGEN);
  save('xtenate_eigen', state.EIGEN);
  duwAppData('eigen', state.EIGEN);
}

export function savePakket() {
  save('xtenate_pakket', state.PAKKET);
  duwAppData('pakket', state.PAKKET);
}

// ─── BOL-UITBETALINGEN (welke Bol-factuur hoort bij welke bankboeking; zie boluitbetaling.js) ───
state.BOL_KOPPEL = load('xtenate_bol_koppel', {});
export function saveBolKoppel() {
  save('xtenate_bol_koppel', state.BOL_KOPPEL);
  duwAppData('bol_koppel', state.BOL_KOPPEL);
}

// ─── KANALEN (instellingen voor de kanaal-vergelijker) ─────────────────────
// Alleen twee kleine lijstjes: welke omzetrekening bij welk verkoopkanaal hoort en welke
// kostenboekingen (op naam) bij welk kanaal horen. Leest en schrijft verder niets in je boekingen.
state.KANALEN = load('xtenate_kanalen', null);

export function saveKanalen() {
  save('xtenate_kanalen', state.KANALEN);
  duwAppData('kanalen', state.KANALEN);
}

// ─── FILAMENT (grondstof op rekening 7030) ─────────────────────────────────
// Een eigen lijst los van de gewone artikelen: soorten, rollen op voorraad, welke
// 7030-betalingen bij welke soort horen, en een logboek. Alleen een overzicht;
// de kosten lopen gewoon via de bank (7030 = kosten in het jaar van betalen).
state.FILAMENT = load('xtenate_filament', null);

export function saveFilament() {
  save('xtenate_filament', state.FILAMENT);
  duwAppData('filament', state.FILAMENT);
}

// ─── BANKKOPPELINGEN (Enable Banking, fase 4b-1) ───────────────────────────
// Géén app_data meer (dat was de opzet in fase 4a, nu herzien): session_id/
// account_uid/geldig_tot geven tot 90 dagen toegang tot echte bankgegevens
// bij Enable Banking en horen niet in een blob die de frontend rechtstreeks
// leest/schrijft. Deze lijst komt nu rechtstreeks uit de eigen tabel
// bank_koppelingen (RLS + kolomrechten — zie supabase-client-v2.js), en
// wordt bij het opstarten gevuld door loadDataHybrid(). Alleen `rek` wordt
// door de app zelf bewerkt (Beheer); de rest is alleen-lezen client-side.
// Elke koppeling: { id, aspspNaam, iban, rek, geldigTot, status }.
state.BANK_KOPPELINGEN = [];

/** Aantal hele dagen tot het verlopen van de toestemming (negatief = al
 *  verlopen), of null als er geen geldigTot bekend is. Rekent in hele
 *  kalenderdagen, net als de rest van de app doet met datums. */
export function bankKoppelingDagenTotVerval(koppeling) {
  if (!koppeling?.geldigTot) return null;
  const verval = new Date(koppeling.geldigTot);
  if (isNaN(verval.getTime())) return null;
  const msPerDag = 24 * 60 * 60 * 1000;
  return Math.ceil((verval - new Date()) / msPerDag);
}

// ─── STATE INITIALISATIE (identiek aan origineel) ──────────────────────────
// Het jaar stond hier vast op '2025'. Dat is een dode waarde zodra het
// kalenderjaar verder loopt: bij elke refresh viel de app terug op een jaar
// waarin niets meer gebeurt. Nu volgt hij de klok, zodat 2026 vanzelf 2027
// wordt zonder dat er iets aangepast hoeft te worden.
state.huidigJaar = String(new Date().getFullYear());
state.hnviSellId = null;
state.editTxId = null;
state.editCoverId = null;
state.editFactuurId = null;
state.editRitId = null;
state.editActivumId = null;
state.hnviLaatsteDatum = new Date().toISOString().split('T')[0];
state.hnviImportItems = [];

// ─── FASE 3A: HYBRID DATA LOADING ────────────────────────────────────────
/**
 * Load boekingen from Supabase OR localStorage (fallback)
 * Called after auth is complete
 * 
 * Flow:
 * 1. Try Supabase (RLS filters to current user)
 * 2. If fail/timeout: Fall back to localStorage
 * 3. Load pending queue for recovery
 * 4. Retry syncing pending items
 */
/**
 * Wijzigingen in de wachtrij zijn nog niet in de cloud. Na het laden uit de cloud zouden ze dus
 * "verdwijnen" uit beeld (ze staan wel nog in de wachtrij en gaan later alsnog mee). Hier worden ze
 * opnieuw over de geladen gegevens gelegd, zodat je ziet wat je echt hebt ingevoerd.
 */
export function pasWachtrijToe() {
  try {
    const zelfde = (a, b) => String(a) === String(b);
    for (const p of Object.values(pendingQueue)) {
      if (!p || p.id == null) continue;
      if (p.operation === 'delete') {
        if (p.soort === 'hnvi') state.HNVI_LOTS = state.HNVI_LOTS.filter(x => !zelfde(x.id, p.id));
        else if (p.soort === 'cover') state.COVERS = state.COVERS.filter(x => !zelfde(x.id, p.id));
        else if (p.soort === 'boeking') {
          state.TX = state.TX.filter(x => !zelfde(x.id, p.id));
          state.HIST_TX = state.HIST_TX.filter(x => !zelfde(x.id, p.id));
        }
        continue;   // 'auto': onbekend waar het stond, dan niets aanraken
      }
      if (!p.data) continue;
      const leg = (lijst, extraVelden = true) => {
        const i = lijst.findIndex(x => zelfde(x.id, p.id));
        if (i >= 0) { lijst[i] = extraVelden ? { ...lijst[i], ...p.data } : p.data; return true; }
        return false;
      };
      if (p.operation === 'hnvi') { if (!leg(state.HNVI_LOTS, false)) state.HNVI_LOTS.push(p.data); }
      else if (p.operation === 'cover') { if (!leg(state.COVERS, false)) state.COVERS.push(p.data); }
      else if (p.operation === 'create' || p.operation === 'update') {
        // Een boeking in de wachtrij bevat alleen de cloudvelden; lokale extra velden blijven behouden.
        if (!leg(state.TX) && !leg(state.HIST_TX)) (p.isHistoric ? state.HIST_TX : state.TX).push({ ...p.data });
      }
    }
  } catch (err) {
    console.warn('Wachtrij over de geladen gegevens leggen mislukt:', err.message);
  }
}

export async function loadDataHybrid() {
  console.log('📦 Loading data (hybrid: Supabase → localStorage fallback)...');
  
  // Try Supabase first
  if (isSupabaseReady()) {
    try {
      console.log('🔄 Attempting to load from Supabase...');
      const result = await loadBoekingenFromSupabase();
      const hnviData = await loadHnviFromSupabase();
      const coversData = await loadCoversFromSupabase();
      const relatiesData = await loadRelatiesFromSupabase();
      const bankKoppelingenData = await loadBankKoppelingenFromSupabase();

      if (result && (result.TX.length > 0 || result.HIST_TX.length > 0)) {
        state.TX = result.TX;
        state.HIST_TX = result.HIST_TX;
        state.loadedFromSupabase = true;
        console.log(`✅ Data loaded from Supabase: ${state.TX.length} TX + ${state.HIST_TX.length} HIST_TX`);
      } else if (result) {
        // Empty result but no error = first time or no data
        console.log('ℹ️  Supabase empty (first time?), loading from localStorage');
        state.TX = load('xtenate_tx', JSON.parse(JSON.stringify(TX_INIT)));
        state.HIST_TX = load('xtenate_hist_tx_override', JSON.parse(JSON.stringify(HIST_TX_DEFAULT)));
        state.loadedFromSupabase = false;
      }
      
      // HNVI en Covers
      if (hnviData && hnviData.length > 0) {
        state.HNVI_LOTS = hnviData;
        console.log(`✅ HNVI loaded from Supabase: ${hnviData.length} loten`);
      } else {
        state.HNVI_LOTS = load('xtenate_hnvi', []);
      }
      
      if (coversData && coversData.length > 0) {
        state.COVERS = coversData;
        console.log(`✅ Covers loaded from Supabase: ${coversData.length} artikelen`);
      } else {
        state.COVERS = load('xtenate_covers', []);
      }

      // Relaties (fase 4a): zelfde terugval-patroon als HNVI/Covers hierboven.
      if (relatiesData && relatiesData.length > 0) {
        state.RELATIES = relatiesData;
        saveRelatiesCache();
        console.log(`✅ Relaties uit Supabase: ${relatiesData.length}`);
      } else {
        state.RELATIES = load('xtenate_relaties_cache', []);
      }

      // Bankkoppelingen (fase 4b-1): geen lokale cache, in tegenstelling tot
      // hierboven — session_id/account_uid horen niet in localStorage, en
      // zonder koppeling is een lege lijst gewoon de juiste stand.
      state.BANK_KOPPELINGEN = bankKoppelingenData || [];
      console.log(`✅ Bankkoppelingen uit Supabase: ${state.BANK_KOPPELINGEN.length}`);
    } catch (err) {
      console.warn(`⚠️  Supabase load failed: ${err.message}, falling back to localStorage`);
      state.TX = load('xtenate_tx', JSON.parse(JSON.stringify(TX_INIT)));
      state.HIST_TX = load('xtenate_hist_tx_override', JSON.parse(JSON.stringify(HIST_TX_DEFAULT)));
      state.HNVI_LOTS = load('xtenate_hnvi', []);
      state.COVERS = load('xtenate_covers', []);
      state.RELATIES = load('xtenate_relaties_cache', []);
      state.BANK_KOPPELINGEN = [];
      state.loadedFromSupabase = false;
    }
  } else {
    // Supabase not ready
    console.log('⚠️  Supabase not ready, loading from localStorage');
    state.TX = load('xtenate_tx', JSON.parse(JSON.stringify(TX_INIT)));
    state.HIST_TX = load('xtenate_hist_tx_override', JSON.parse(JSON.stringify(HIST_TX_DEFAULT)));
    state.HNVI_LOTS = load('xtenate_hnvi', []);
    state.COVERS = load('xtenate_covers', []);
    state.RELATIES = load('xtenate_relaties_cache', []);
    state.BANK_KOPPELINGEN = [];
    state.loadedFromSupabase = false;
  }
  
  // Losse lijstjes (groepen, facturen, tellers) terughalen. Deze staan in
  // app_data en zijn niet kritiek: ontbreken ze, dan blijft wat lokaal staat.
  if (isSupabaseReady()) {
    try {
      const extra = await loadAppData();
      if (extra) {
        // Is er (hier of op een ander apparaat) een back-up teruggezet? Dan eerst de verouderde lokale kopie weg en schoon herladen.
        if (verwerkHerstelmarkering(extra.herstel_marker)) {
          console.log('♻️  Er is een back-up teruggezet: lokale kopie opgeruimd, pagina wordt herladen.');
          location.reload();
          await new Promise(() => {});   // niets meer doen met de oude gegevens
        }
        // Lokale wijzigingen die nog niet in de cloud staan, gaan voor: de cloudversie is dan ouder.
        const nietVerstuurd = [...appDataVuil].filter(k => k in extra);
        for (const k of nietVerstuurd) delete extra[k];
        if (nietVerstuurd.length) console.log(`⏳ Lokale wijzigingen gaan voor op de cloud (nog niet verstuurd): ${nietVerstuurd.join(', ')}`);
        if (Array.isArray(extra.groepen) && extra.groepen.length) {
          state.GROEPEN = extra.groepen.filter(g => g && g.id && g.naam);
          console.log(`✅ Groepen uit Supabase: ${state.GROEPEN.length}`);
        }
        if (Array.isArray(extra.grootboek) && extra.grootboek.length) {
          state.GROOTBOEK = extra.grootboek.filter(g => g && g.nummer && g.naam);
          console.log(`✅ Grootboek uit Supabase: ${state.GROOTBOEK.length}`);
        }
        if (Array.isArray(extra.rekeningen) && extra.rekeningen.length) {
          state.REKENINGEN = extra.rekeningen.filter(r => r && r.nummer && r.naam);
          console.log(`✅ Rekeningen uit Supabase: ${state.REKENINGEN.length}`);
        }
        if (extra.facturen && Array.isArray(extra.facturen.lijst)) {
          state.FACTUREN = extra.facturen.lijst;
          if (Number(extra.facturen.volgende) > 0) state.nxtFactuur = Number(extra.facturen.volgende);
          console.log(`✅ Facturen uit Supabase: ${state.FACTUREN.length}`);
        }
        if (extra.artikelregels && (Array.isArray(extra.artikelregels.inkopen) || Array.isArray(extra.artikelregels.verkopen))) {
          state.ARTIKELREGELS = {
            inkopen: Array.isArray(extra.artikelregels.inkopen) ? extra.artikelregels.inkopen : [],
            verkopen: Array.isArray(extra.artikelregels.verkopen) ? extra.artikelregels.verkopen : []
          };
          save('xtenate_artikelregels', state.ARTIKELREGELS);
        }
        if (extra.factuur_instellingen) {
          FACTUUR_INSTELLINGEN = { ...FACTUUR_INSTELLINGEN, ...extra.factuur_instellingen };
        }
        if (extra.controle_instellingen) {
          CONTROLE_INSTELLINGEN = { ...CONTROLE_INSTELLINGEN, ...extra.controle_instellingen };
        }
        if (extra.btw_instellingen) {
          BTW_INSTELLINGEN = { ...BTW_INSTELLINGEN, ...extra.btw_instellingen };
        }
        if (extra.bedrijfsgegevens) {
          BEDRIJFSGEGEVENS = { ...BEDRIJFSGEGEVENS, ...extra.bedrijfsgegevens };
          window.toonMerk?.();
        }
        if (extra.km_instellingen) {
          KM_INSTELLINGEN = { ...KM_INSTELLINGEN, ...extra.km_instellingen };
        }
        if (extra.ritten && Array.isArray(extra.ritten.lijst)) {
          state.RITTEN = extra.ritten.lijst;
          if (Number(extra.ritten.volgende) > 0) state.nxtRit = Number(extra.ritten.volgende);
          console.log(`✅ Ritten uit Supabase: ${state.RITTEN.length}`);
        }
        // Voorraad: de cloudversie is leidend zodra die er is. Staat er nog niets in de cloud,
        // dan gaat wat op dit apparaat staat er eenmalig naartoe.
        if (extra.voorraad && Array.isArray(extra.voorraad.lijst)) {
          const cloud = extra.voorraad.lijst.filter(c => c && c.id != null && c.artikel != null);
          if (JSON.stringify(cloud) !== JSON.stringify(state.COVERS)) {
            // Wat lokaal afwijkt bewaren we nog één keer apart, voor het geval dat nodig is.
            if (state.COVERS.length) save('xtenate_covers_voor_cloud', state.COVERS);
            state.COVERS = cloud;
            save('xtenate_covers', state.COVERS);
          }
          if (Number(extra.voorraad.volgende) > state.nxtCover) state.nxtCover = Number(extra.voorraad.volgende);
          console.log(`✅ Voorraad uit Supabase: ${state.COVERS.length} artikelen`);
        } else if (state.COVERS.length) {
          duwAppData('voorraad', { lijst: state.COVERS, volgende: state.nxtCover });
          console.log('⬆️  Voorraad eenmalig naar de cloud gezet');
        }
        if (extra.factuurmaker && typeof extra.factuurmaker === 'object') {
          state.FACTUURMAKER = extra.factuurmaker;
        }
        if (extra.uren && Array.isArray(extra.uren.lijst)) {
          state.UREN = extra.uren.lijst;
          if (Number(extra.uren.volgende) > 0) state.nxtUur = Number(extra.uren.volgende);
          console.log(`✅ Uren uit Supabase: ${state.UREN.length}`);
        }
        if (extra.activa && Array.isArray(extra.activa.lijst)) {
          state.ACTIVA = extra.activa.lijst;
          if (Number(extra.activa.volgende) > 0) state.nxtActivum = Number(extra.activa.volgende);
          console.log(`✅ Activa uit Supabase: ${state.ACTIVA.length}`);
        }
        if (extra.hnvi_datums && typeof extra.hnvi_datums === 'object') {
          state.HNVI_DATUMS = { ...extra.hnvi_datums, ...state.HNVI_DATUMS };
          save('xtenate_hnvi_datums', state.HNVI_DATUMS);
        }
        pasHnviDatumsToe();
        if (extra.hnvi_extra && typeof extra.hnvi_extra === 'object') {
          state.HNVI_EXTRA = { ...extra.hnvi_extra, ...state.HNVI_EXTRA };
          save('xtenate_hnvi_extra', state.HNVI_EXTRA);
        }
        pasHnviExtraToe();
        if (extra.relatie_extra && typeof extra.relatie_extra === 'object') {
          const samen = { ...extra.relatie_extra };
          for (const [k, v] of Object.entries(state.RELATIE_EXTRA)) samen[k] = { ...(samen[k] || {}), ...v };
          state.RELATIE_EXTRA = samen;
          save('xtenate_relatie_extra', state.RELATIE_EXTRA);
        }
        if (extra.bol_maandcijfers && typeof extra.bol_maandcijfers === 'object') {
          state.BOL_MAAND = { ...extra.bol_maandcijfers, ...state.BOL_MAAND };
          save('xtenate_bol_maand', state.BOL_MAAND);
        }
        if (extra.veiling_kosten && typeof extra.veiling_kosten === 'object') {
          state.VEILING_KOSTEN = { ...extra.veiling_kosten, ...state.VEILING_KOSTEN };
          save('xtenate_veiling_kosten', state.VEILING_KOSTEN);
        }
        // Marge: wat lokaal staat wint; staat er alleen iets in de cloud, dan nemen we dat over.
        if (!state.MARGE && extra.marge && typeof extra.marge === 'object' && extra.marge.kosten) {
          state.MARGE = extra.marge;
          save('xtenate_marge', state.MARGE);
        }
        if (extra.btw_verlegd && typeof extra.btw_verlegd === 'object') {
          state.BTW_VERLEGD = { ...extra.btw_verlegd, ...state.BTW_VERLEGD };
          save('xtenate_btw_verlegd', state.BTW_VERLEGD);
        }
        if (extra.kostenplaats && typeof extra.kostenplaats === 'object') {
          state.KOSTENPLAATS = { ...extra.kostenplaats, ...state.KOSTENPLAATS };
          save('xtenate_kostenplaats', state.KOSTENPLAATS);
        }
        if (Array.isArray(extra.vergrendeld)) {
          state.VERGRENDELD = [...new Set([...extra.vergrendeld, ...(state.VERGRENDELD || [])])].sort();
          save('xtenate_vergrendeld', state.VERGRENDELD);
        }
        if (extra.eigen && typeof extra.eigen === 'object') {
          state.EIGEN = extra.eigen;
          save('xtenate_eigen', state.EIGEN);
          zetEigenWaarden(state.EIGEN);
        }
        if (extra.bol_koppel && typeof extra.bol_koppel === 'object') {
          state.BOL_KOPPEL = extra.bol_koppel;
          save('xtenate_bol_koppel', state.BOL_KOPPEL);
        }
        if (extra.pakket && typeof extra.pakket === 'object') {
          state.PAKKET = extra.pakket;
          save('xtenate_pakket', state.PAKKET);
        }
        if (extra.kanalen && typeof extra.kanalen === 'object') {
          state.KANALEN = extra.kanalen;
          save('xtenate_kanalen', state.KANALEN);
        }
        // Filament: de cloudversie is leidend zodra die er is; wijkt de lokale versie af, dan bewaren we die nog één keer apart.
        if (extra.filament && typeof extra.filament === 'object' && Array.isArray(extra.filament.items)) {
          if (state.FILAMENT && JSON.stringify(state.FILAMENT) !== JSON.stringify(extra.filament)) save('xtenate_filament_voor_cloud', state.FILAMENT);
          state.FILAMENT = extra.filament;
          save('xtenate_filament', state.FILAMENT);
        } else if (state.FILAMENT && state.FILAMENT.items?.length) {
          duwAppData('filament', state.FILAMENT);   // nog niets in de cloud: wat hier staat gaat er eenmalig naartoe
        }
        if (extra.veiling && typeof extra.veiling === 'object') {
          state.VEILING = extra.veiling;
          save('xtenate_veiling', state.VEILING);
          console.log('✅ Veiling uit Supabase');
        }
        // Tellers: het hoogste getal wint, zodat twee apparaten nooit
        // hetzelfde id uitdelen aan verschillende dingen.
        const t = extra.tellers || {};
        if (Number(t.tx) > state.nxtTx) state.nxtTx = Number(t.tx);
        if (Number(t.cover) > state.nxtCover) state.nxtCover = Number(t.cover);
        if (Number(t.hnvi) > state.nxtHnvi) state.nxtHnvi = Number(t.hnvi);
      }
    } catch (err) {
      console.warn('Losse appgegevens laden mislukt:', err.message);
    }
  }

  // Load pending queue (recovery from offline changes)
  loadPendingQueue();
  pasWachtrijToe();
  const pendingCount = Object.keys(pendingQueue).length;
  if (pendingCount > 0) {
    console.log(`⏳ Found ${pendingCount} pending items, attempting sync...`);
    await syncPendingQueue().catch(err => 
      console.warn('Pending sync failed:', err)
    );
  }
  
  state.dataKlaar = true;
  console.log('✅ Data loading complete');
  try { window.synchroniseerBonnetjes && window.synchroniseerBonnetjes(); } catch { /* niet kritiek */ }
  try { window.laadCloudBackupStatus && window.laadCloudBackupStatus(); } catch { /* niet kritiek */ }
  try { window.toonHerstelmelding && window.toonHerstelmelding(); } catch { /* niet kritiek */ }
}
