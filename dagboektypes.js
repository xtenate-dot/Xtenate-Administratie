// dagboektypes.js — de regels voor dagboeken en grootboekrekeningen: types, nummerreeksen, controles en archiveren.
// Alleen zuivere functies (geen scherm, geen opslag), zodat Dagboeken en Rekeningen beheren dezelfde regels gebruiken.

export const TYPES = {
  kas:        { label: 'Kas',        van: 1000, tot: 1009 },
  bank:       { label: 'Bank',       van: 1010, tot: 1029 },
  creditcard: { label: 'Creditcard', van: 1030, tot: 1049 },
  memoriaal:  { label: 'Memoriaal',  van: 1900, tot: 1999 }
};

/** Grootboekrekeningen die de app zelf gebruikt: niet te verwijderen of te archiveren. */
export const VASTE_GROOTBOEKEN = ['600', '601', '7000', '8000', '9999'];

export const typeLabel = r => (TYPES[r?.soort]?.label) || 'Overig';
export const typeVoorNummer = nr => Object.keys(TYPES).find(k => Number(nr) >= TYPES[k].van && Number(nr) <= TYPES[k].tot) || null;
export const isGearchiveerd = x => !!x?.gearchiveerd;
/** 'prive' (standaard, ook voor bestaande kaarten) of 'zakelijk'. Fase 2 bouwt hier de balansverwerking op. */
export const kaartVan = r => (r?.kaart === 'zakelijk' ? 'zakelijk' : 'prive');

/** Eerste vrije nummer in de reeks van dit type, of '' als de reeks vol is. Ook grootboeknummers worden overgeslagen. */
export function nummerVoorstel(type, dagboeken, grootboek = []) {
  const t = TYPES[type];
  if (!t) return '';
  const bezet = new Set([...dagboeken, ...grootboek].map(r => String(r.nummer)));
  for (let n = t.van; n <= t.tot; n++) if (!bezet.has(String(n))) return String(n);
  return '';
}

export function controleerNaam(naam, type, dagboeken, eigenNummer = null) {
  const n = String(naam || '').trim();
  if (!n) return 'Vul een naam in.';
  if (dagboeken.some(r => String(r.nummer) !== String(eigenNummer) && String(r.naam).trim().toLowerCase() === n.toLowerCase())) return 'Er is al een dagboek met deze naam.';
  // De balanscontrole ziet elke naam met "credit" als creditcard; bij een ander type zou dat tegenstrijdig zijn.
  if (type !== 'creditcard' && /credit/i.test(n)) return 'Een naam met "credit" kan alleen bij het type Creditcard.';
  return null;
}

export function controleerNummer(nummer, type, dagboeken, eigenNummer = null) {
  const nr = String(nummer || '').trim(), t = TYPES[type];
  if (!t) return 'Kies een type.';
  if (!/^\d{4}$/.test(nr)) return 'Het nummer moet uit 4 cijfers bestaan.';
  if (dagboeken.some(r => String(r.nummer) === nr && String(r.nummer) !== String(eigenNummer))) return `Nummer ${nr} bestaat al.`;
  if (typeVoorNummer(nr) !== type) return `${t.label} heeft een nummer van ${t.van} t/m ${t.tot}.`;
  return null;
}

export const aantalBoekingen = (veld, nummer, boekingen) => boekingen.filter(t => String(t[veld]) === String(nummer)).length;

const laatsteMemoriaal = (r, dagboeken) => r.soort === 'memoriaal' && !isGearchiveerd(r) &&
  !dagboeken.some(x => x !== r && x.soort === 'memoriaal' && !isGearchiveerd(x));

/** Reden waarom dit dagboek niet gearchiveerd mag worden, of null. */
export function archiefBlokkade(r, dagboeken, koppelingen = []) {
  if (r.isHoofdrekening || String(r.nummer) === '1010') return 'Het dagboek Bank (hoofdrekening) blijft altijd actief.';
  if (koppelingen.some(k => String(k.rek) === String(r.nummer))) return 'Aan dit dagboek hangt een bankkoppeling. Kies in Beheer eerst een andere rekening.';
  if (laatsteMemoriaal(r, dagboeken)) return 'Er moet minstens één actief memoriaal blijven.';
  return null;
}

/** Reden waarom dit dagboek niet definitief verwijderd mag worden, of null. */
export function verwijderBlokkade(r, dagboeken, boekingen, koppelingen = []) {
  const basis = archiefBlokkade(r, dagboeken, koppelingen);
  if (basis) return basis;
  const n = aantalBoekingen('rek', r.nummer, boekingen);
  return n ? `Dit dagboek heeft ${n} boeking${n === 1 ? '' : 'en'}. Archiveren kan wel.` : null;
}

export function grootboekArchiefBlokkade(nummer) {
  return VASTE_GROOTBOEKEN.includes(String(nummer)) ? `Rekening ${nummer} gebruikt de app zelf en blijft actief.` : null;
}

export function grootboekVerwijderBlokkade(nummer, boekingen, facturen = []) {
  const basis = grootboekArchiefBlokkade(nummer);
  if (basis) return basis;
  const n = aantalBoekingen('gb', nummer, boekingen), f = aantalBoekingen('gb', nummer, facturen);
  if (!n && !f) return null;
  const delen = [n && `${n} boeking${n === 1 ? '' : 'en'}`, f && `${f} factu${f === 1 ? 'ur' : 'ren'}`].filter(Boolean).join(' en ');
  return `Rekening ${nummer} wordt gebruikt door ${delen}. Archiveren kan wel.`;
}
