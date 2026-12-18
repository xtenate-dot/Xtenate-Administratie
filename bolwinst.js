// bolwinst.js — wat nieuwe Bol-verkopen per artikel echt opleveren: verkoopprijs uit de order
// min de ingehouden Bol-commissie (excl. btw uit de order, × BOL_BTW zoals in Marge: jij draagt
// die btw zelf onder de KOR) min je gemiddelde inkoopprijs.
// Het is PUUR WEERGAVE: dit schrijft niets weg. De winst is vóór verzend- en verpakkingskosten,
// want die staan niet per order in de Bol-data. Retouren zijn niet verrekend.

import { BOL_BTW } from './marge.js?v=20261212r';

const eansVan = a => (Array.isArray(a.ean) ? a.ean : a.ean ? [a.ean] : []).map(String);

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

/**
 * De `delta` nieuwste verkochte stuks van dit artikel (jaar), per stuk met prijs en commissie.
 * Het verwerkvenster kent alleen een aantal, niet welke orders dat waren: we nemen de nieuwste.
 */
export function nieuwsteStuks(artikel, delta, bestellingen, jaar) {
  const eans = new Set(eansVan(artikel));
  const regels = [];
  for (const o of bestellingen || []) {
    if (!String(o.datum || '').startsWith(String(jaar))) continue;
    for (const it of o.items || []) {
      if (!eans.has(String(it.ean || '').trim())) continue;
      const n = Math.max(0, (Number(it.aantal) || 0) - (Number(it.geannuleerd) || 0));
      if (n > 0) regels.push({ datum: String(o.datum), order: o.order_id, n, prijs: Number(it.prijs) || 0, commissie: (Number(it.commissie) || 0) / Math.max(1, Number(it.aantal) || 1) });
    }
  }
  regels.sort((a, b) => b.datum.localeCompare(a.datum));
  const uit = [];
  let rest = Math.max(0, Number(delta) || 0);
  for (const r of regels) {
    if (rest <= 0) break;
    const n = Math.min(rest, r.n);
    uit.push({ ...r, n });
    rest -= n;
  }
  return { regels: uit, gevonden: Math.max(0, (Number(delta) || 0)) - rest };
}

/**
 * Resultaat van die stuks. inkoopprijs = gemiddelde inkoopprijs per stuk of null (onbekend).
 * Winst is alleen berekend als prijs, commissie én inkoopprijs bekend zijn.
 */
export function bolVerkoopResultaat(artikel, delta, bestellingen, jaar, inkoopprijs) {
  const { regels, gevonden } = nieuwsteStuks(artikel, delta, bestellingen, jaar);
  const stuks = regels.reduce((s, r) => s + r.n, 0);
  const omzet = r2(regels.reduce((s, r) => s + r.n * r.prijs, 0));
  const commissie = r2(regels.reduce((s, r) => s + r.n * r.commissie * BOL_BTW, 0));
  const prijzen = regels.map(r => r.prijs).filter(p => p > 0);
  const zonderPrijs = regels.some(r => !(r.prijs > 0));
  const zonderCommissie = regels.some(r => !(r.commissie > 0));
  const inkoopBekend = Number.isFinite(Number(inkoopprijs)) && Number(inkoopprijs) > 0;
  const inkoop = inkoopBekend ? r2(stuks * Number(inkoopprijs)) : null;
  const bekend = stuks > 0 && !zonderPrijs && !zonderCommissie && inkoopBekend;
  const winst = bekend ? r2(omzet - commissie - inkoop) : null;
  return {
    stuks, gevonden, omzet, commissie, inkoop, winst, perStuk: winst != null && stuks ? r2(winst / stuks) : null,
    prijsMin: prijzen.length ? Math.min(...prijzen) : null, prijsMax: prijzen.length ? Math.max(...prijzen) : null,
    zonderPrijs, zonderCommissie, inkoopBekend, minder: stuks < (Number(delta) || 0) && delta > 0
  };
}

/** Voorraadstatus na verwerken: 'min' (onder nul), 'nul' (precies 0), of 'ok'. */
export function voorraadNaVerwerken(huidig, delta) {
  const wordt = (Number(huidig) || 0) - (Number(delta) || 0);
  return { wordt, status: wordt < 0 ? 'min' : wordt === 0 ? 'nul' : 'ok' };
}
