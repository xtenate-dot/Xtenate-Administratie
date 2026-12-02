// gebruikerswissel.js — voorkomt dat het ene account de lokale gegevens van het andere ziet.
//
// De gegevens staan per BROWSER in localStorage, niet per account. Logde je uit en een ander
// account in, dan bleven voorraad, HNVI, Marge, instellingen enz. gewoon staan en werden ze zelfs
// meegesynchroniseerd naar het andere account. Nu onthoudt de app van wie de lokale gegevens zijn.
// Logt iemand anders in, dan worden de lokale gegevens gewist (de gegevens van het eerste account
// staan veilig in de cloud) en wordt de pagina eenmalig opnieuw geladen, zodat ook het geheugen leeg is.

const EIGENAAR = 'xtenate_eigenaar';

// Dit blijft staan bij een wissel: alleen weergave-voorkeuren die niets over een persoon zeggen.
const BEHOUD = new Set([EIGENAAR, 'xtenate_thema', 'xtenate_stijl', 'xtenate_menu_ingeklapt', 'xtenate_nav_groepen_dicht']);

export function onthoudEigenaar(userId) {
  try { if (userId) localStorage.setItem(EIGENAAR, String(userId)); } catch { /* geblokkeerd */ }
}

/** true = er is gewist en de pagina wordt herladen (de aanroeper moet stoppen). */
export function controleerEigenaar(userId) {
  try {
    if (!userId) return false;
    const eigenaar = localStorage.getItem(EIGENAAR);
    if (!eigenaar || eigenaar === String(userId)) { onthoudEigenaar(userId); return false; }
    const sleutels = [];
    for (let i = 0; i < localStorage.length; i++) sleutels.push(localStorage.key(i));
    sleutels.filter(k => k && k.startsWith('xtenate_') && !BEHOUD.has(k)).forEach(k => localStorage.removeItem(k));
    try { if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase('xtenate_bonnetjes'); } catch { /* geen IndexedDB */ }
    onthoudEigenaar(userId);
    location.reload();
    return true;
  } catch { return false; }
}
