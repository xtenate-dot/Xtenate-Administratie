// bolwinst.js — wat nieuwe Bol-verkopen per artikel echt opleveren: verkoopprijs uit de order
// min de ingehouden Bol-commissie (excl. btw uit de order, × BOL_BTW zoals in Marge: jij draagt
// die btw zelf onder de KOR) min je gemiddelde inkoopprijs.
// Het is PUUR WEERGAVE: dit schrijft niets weg. Verzending en verpakking (pakket.js) gaan eraf als de
// aanroeper ze meegeeft. Retouren zijn niet verrekend.

import { BOL_BTW } from './marge.js?v=20270101a';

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
      if (n > 0) regels.push({ datum: String(o.datum), order: o.order_id, bron: o, ean: String(it.ean || '').trim(), lijn: n, n, prijs: Number(it.prijs) || 0, commissie: (Number(it.commissie) || 0) / Math.max(1, Number(it.aantal) || 1) });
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
 * pakketVan(order, ean) (optioneel) geeft de verzend- en verpakkingskosten die bij die EAN in de order horen.
 */
export function bolVerkoopResultaat(artikel, delta, bestellingen, jaar, inkoopprijs, pakketVan = null) {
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
  // Twee regels met dezelfde EAN in één order delen samen dat ene bedrag.
  const perOrder = new Map();
  for (const r of regels) {
    const k = `${r.bron.account || ''}|${r.order}|${r.ean}`;
    const o = perOrder.get(k) || { bron: r.bron, ean: r.ean, n: 0, lijn: 0 };
    o.n += r.n; o.lijn += r.lijn; perOrder.set(k, o);
  }
  const pakket = pakketVan ? r2([...perOrder.values()].reduce((s, o) => s + pakketVan(o.bron, o.ean) * (o.n / o.lijn), 0)) : 0;
  const winst = bekend ? r2(omzet - commissie - inkoop - pakket) : null;
  return {
    stuks, gevonden, omzet, commissie, inkoop, pakket, winst, perStuk: winst != null && stuks ? r2(winst / stuks) : null,
    prijsMin: prijzen.length ? Math.min(...prijzen) : null, prijsMax: prijzen.length ? Math.max(...prijzen) : null,
    zonderPrijs, zonderCommissie, inkoopBekend, minder: stuks < (Number(delta) || 0) && delta > 0
  };
}

/** Voorraadstatus na verwerken: 'min' (onder nul), 'nul' (precies 0), of 'ok'. */
export function voorraadNaVerwerken(huidig, delta) {
  const wordt = (Number(huidig) || 0) - (Number(delta) || 0);
  return { wordt, status: wordt < 0 ? 'min' : wordt === 0 ? 'nul' : 'ok' };
}

/**
 * Resultaat van één Bol-order: omzet − commissie (× BOL_BTW) − inkoop van de gekoppelde artikelen.
 * inkoopVan(ean, jaar) geeft de gemiddelde inkoopprijs per stuk van het gekoppelde artikel, of null.
 * Winst is alleen berekend als elke actieve orderregel prijs, commissie én inkoopprijs heeft.
 * pakketVan(order) (optioneel) geeft de verzend- en verpakkingskosten: één keer per order.
 * Geeft null terug als de hele order is geannuleerd.
 */
export function orderResultaat(order, inkoopVan, pakketVan = null) {
  const jaar = String(order?.datum || '').slice(0, 4);
  let omzet = 0, commissie = 0, inkoop = 0, stuks = 0, reden = null;
  for (const it of order?.items || []) {
    const aantal = Number(it.aantal) || 0;
    const n = Math.max(0, aantal - (Number(it.geannuleerd) || 0));
    if (!n) continue;
    stuks += n;
    omzet += n * (Number(it.prijs) || 0);
    commissie += (Number(it.commissie) || 0) * (n / Math.max(1, aantal)) * BOL_BTW;
    if (!(Number(it.prijs) > 0)) reden = reden || 'prijs onbekend';
    if (!(Number(it.commissie) > 0)) reden = reden || 'commissie onbekend';
    const p = inkoopVan(String(it.ean || '').trim(), jaar);
    if (p == null || !(Number(p) > 0)) reden = reden || 'inkoopprijs of koppeling onbekend';
    else inkoop += n * Number(p);
  }
  if (!stuks) return null;
  const pakket = pakketVan ? r2(pakketVan(order)) : 0;
  const winst = reden ? null : r2(omzet - commissie - inkoop - pakket);
  return { stuks, omzet: r2(omzet), commissie: r2(commissie), inkoop: reden ? null : r2(inkoop), pakket, winst, reden };
}

/**
 * Winst van één verkoopregel in Winst per artikel: ontvangen − kosten − aantal × gemiddelde kostprijs.
 * Regels die uit Bol-orders zijn opgehaald (bolId) hebben commissie excl. btw: daar komt × BOL_BTW bij,
 * zodat het klopt met Marge. Andere regels: kosten zoals ingevuld. null als iets ontbreekt.
 */
export function regelWinst(regel, kostprijs, pakket = 0) {
  const bedrag = regel?.bedrag, aantal = Number(regel?.aantal);
  if (bedrag === '' || bedrag == null || !Number.isFinite(Number(bedrag)) || !Number.isFinite(aantal)) return null;
  if (!Number.isFinite(Number(kostprijs)) || kostprijs == null) return null;
  const btwOpKosten = regel.bolId ? (Number(regel.kosten) || 0) * (BOL_BTW - 1) : 0;
  return r2(Number(bedrag) - (Number(regel.kosten) || 0) - btwOpKosten - aantal * Number(kostprijs) - (Number(pakket) || 0));
}

/** Het verschil met de totalen van Winst per artikel: de btw op de commissie van Bol-regels, die daar niet is meegeteld. */
export function btwOpBolKosten(regels) {
  return r2((regels || []).filter(r => r.bolId).reduce((s, r) => s + (Number(r.kosten) || 0) * (BOL_BTW - 1), 0));
}
