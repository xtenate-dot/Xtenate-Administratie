// backupstatus.js — onthoudt wanneer je voor het laatst een reservekopie op je eigen apparaat hebt gedownload.
//
// Alleen lokale downloads tellen: de Excel-export en het Boekhouder-pakket. De cloud-back-up telt hier bewust niet
// mee; deze herinnering is er om zeker te weten dat er ook een kopie buiten de cloud staat. De datum staat alleen in
// deze browser (localStorage) en wordt niet gesynchroniseerd. Er komt geen enkel boekingsgegeven bij kijken.

const LAATST = 'xtenate_backup_laatst';   // ISO-datum (jjjj-mm-dd) van de laatste lokale download
const WEG = 'xtenate_backup_weg';         // ISO-datum waarop de herinnering is weggeklikt
export const BACKUP_DAGEN = 14;

const lees = k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const schrijf = (k, w) => { try { localStorage.setItem(k, w); } catch { /* niet erg */ } };

/** Lokale datum als jjjj-mm-dd (niet UTC, zodat "vandaag" klopt rond middernacht). */
export function isoVandaag(nu = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${nu.getFullYear()}-${p(nu.getMonth() + 1)}-${p(nu.getDate())}`;
}

/** Aantal hele dagen tussen twee ISO-datums (b minus a). */
export function dagenTussen(a, b) {
  const t = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round((t(b) - t(a)) / 86400000);
}

/** Noteer een geslaagde lokale download (Excel-export of Boekhouder-pakket). Een eerdere herinnering-weg-klik vervalt. */
export function noteerBackupGedownload(nu = new Date()) {
  schrijf(LAATST, isoVandaag(nu));
  try { localStorage.removeItem(WEG); } catch { /* niet erg */ }
}

export function laatsteBackupDatum() {
  const d = lees(LAATST);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
}

/** Weggeklikt: de herinnering komt pas na nog eens 14 dagen terug. */
export function verbergBackupHerinnering(nu = new Date()) { schrijf(WEG, isoVandaag(nu)); }

/**
 * Moet de herinnering getoond worden? { toon, dagen, laatste }.
 * `dagen` is null als er nog nooit een lokale download is genoteerd.
 */
export function backupHerinnering(nu = new Date()) {
  const vandaag = isoVandaag(nu);
  const laatste = laatsteBackupDatum();
  const dagen = laatste ? dagenTussen(laatste, vandaag) : null;
  const verouderd = dagen === null || dagen > BACKUP_DAGEN;
  const weg = lees(WEG);
  const gedempt = /^\d{4}-\d{2}-\d{2}$/.test(weg) && dagenTussen(weg, vandaag) < BACKUP_DAGEN;
  return { toon: verouderd && !gedempt, dagen, laatste };
}
