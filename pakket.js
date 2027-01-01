// pakket.js — verzend- en verpakkingskosten per pakket, voor de winstoverzichten.
// Alleen weergave: dit past geen boeking, voorraad of aangifte aan. De tarieven komen uit
// Marge › Vaste kosten; hier wordt alleen bewaard welke pakketmaat en verpakking bij een artikel horen
// en welke minimumwinst je wilt halen.
//
// Eén order is één pakket: bij meerdere artikelen telt één keer het grootste pakket (hoogste
// verzendtarief, bij gelijk tarief de duurste verpakking). Orders die Bol zelf verzendt (FBB) kosten niets.

import { state, savePakket } from './storage.js?v=20270101a';
import { leesMarge, verpakkingPrijs, GEEN_VERZENDING } from './marge.js?v=20270101a';

export const EIGEN_BEDRAG = '__eigen';
export const STANDAARD_METHODE = 'Pakket';

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const getal = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n >= 0 ? n : null; };

export function pakketInstellingen() {
  const p = state.PAKKET && typeof state.PAKKET === 'object' ? state.PAKKET : {};
  return {
    standaard: { methode: STANDAARD_METHODE, verpakking: '', bedrag: null, ...(p.standaard || {}) },
    artikel: { ...(p.artikel || {}) },
    minWinst: p.minWinst ?? null
  };
}
function bewaar(i) { state.PAKKET = i; savePakket(); window.hertekenHuidigePagina?.(); }

export function zetPakketStandaard(veld, waarde) {
  if (!['methode', 'verpakking', 'bedrag'].includes(veld)) return;
  const i = pakketInstellingen();
  i.standaard[veld] = veld === 'bedrag' ? getal(waarde) : String(waarde);
  bewaar(i);
}
export function zetPakketArtikel(artikelId, veld, waarde) {
  if (!['methode', 'verpakking'].includes(veld)) return;
  const i = pakketInstellingen();
  const k = String(artikelId);
  const a = { ...(i.artikel[k] || {}), [veld]: String(waarde) };
  if (!a.methode && !a.verpakking) delete i.artikel[k]; else i.artikel[k] = a;
  bewaar(i);
}
export function zetPakketMinWinst(waarde) {
  const i = pakketInstellingen();
  i.minWinst = String(waarde).trim() === '' ? null : getal(waarde);
  bewaar(i);
}

/** Verzendtarief (NL) en verpakking voor één artikel; artikelId null = de standaardkeuze. */
export function keuzeVoor(artikelId, kosten = leesMarge().kosten, inst = pakketInstellingen()) {
  const eigen = (artikelId != null && inst.artikel[String(artikelId)]) || {};
  const methode = eigen.methode || inst.standaard.methode;
  const naam = eigen.verpakking || inst.standaard.verpakking;
  const tarief = kosten.verzending.find(x => x.naam === methode);
  const verzend = tarief ? Number(tarief.nl) || 0 : 0;
  let verpakking = 0, verpakkingBekend = false;
  if (naam === EIGEN_BEDRAG) { verpakking = Number(inst.standaard.bedrag) || 0; verpakkingBekend = inst.standaard.bedrag != null; }
  else if (naam && kosten.verpakking.some(x => x.naam === naam)) { verpakking = verpakkingPrijs(kosten, naam); verpakkingBekend = true; }
  return { methode, naam, verzend: r2(verzend), verpakking: r2(verpakking), verpakkingBekend,
    tariefBekend: !!tarief && (verzend > 0 || methode === GEEN_VERZENDING) };
}

/** Het ene pakket voor een order met deze artikelen (null = niet gekoppeld artikel). */
export function pakketVoorArtikelen(artikelIds, kosten = leesMarge().kosten, inst = pakketInstellingen()) {
  if (!artikelIds.length) return { verzend: 0, verpakking: 0, totaal: 0, methode: '', verpakkingBekend: true, tariefBekend: true };
  const keuzes = artikelIds.map(id => keuzeVoor(id, kosten, inst));
  keuzes.sort((a, b) => (b.verzend - a.verzend) || (b.verpakking - a.verpakking));
  const g = keuzes[0];
  return { verzend: g.verzend, verpakking: g.verpakking, totaal: r2(g.verzend + g.verpakking), methode: g.methode,
    verpakkingBekend: g.verpakkingBekend, tariefBekend: g.tariefBekend };
}

/** De orderregels die je zelf verstuurt: niet geannuleerd en niet door Bol verzonden. */
export function zelfVerzonden(order) {
  return (order?.items || []).filter(i => (Number(i.aantal) || 0) - (Number(i.geannuleerd) || 0) > 0 && String(i.methode || '').toUpperCase() !== 'FBB');
}

/** artikelVanEan(ean) geeft het gekoppelde artikel of undefined. */
export function orderPakket(order, artikelVanEan, kosten = leesMarge().kosten, inst = pakketInstellingen()) {
  return pakketVoorArtikelen(zelfVerzonden(order).map(i => artikelVanEan(String(i.ean || '').trim())?.id ?? null), kosten, inst);
}

/**
 * Welk deel van het pakket hoort bij deze EAN's? Naar verhouding van de omzet in de order
 * (zonder prijzen: naar aantal). Alle delen samen zijn precies één pakket.
 */
export function pakketAandeel(order, eans, artikelVanEan, kosten = leesMarge().kosten, inst = pakketInstellingen()) {
  const regels = zelfVerzonden(order);
  const stuks = i => (Number(i.aantal) || 0) - (Number(i.geannuleerd) || 0);
  const waarde = i => stuks(i) * (Number(i.prijs) || 0);
  const maat = regels.some(i => waarde(i) > 0) ? waarde : stuks;
  const totaal = regels.reduce((s, i) => s + maat(i), 0);
  if (!(totaal > 0)) return 0;
  const zoek = new Set(eans.map(String));
  const deel = regels.filter(i => zoek.has(String(i.ean || '').trim())).reduce((s, i) => s + maat(i), 0);
  return orderPakket(order, artikelVanEan, kosten, inst).totaal * (deel / totaal);
}
