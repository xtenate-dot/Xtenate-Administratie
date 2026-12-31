// marge.js — kostprijs en marge per artikel en verkoopkanaal.
//
// Een rekenhulp om ongeveer te zien wat je per verkoop overhoudt. Los van de
// voorraad en de boekhouding: er wordt niets geboekt en niets uit de voorraad
// gelezen, zodat een gewijzigde inkoopprijs hier nooit de cijfers elders raakt.
// Enige uitzondering: kies je bij een artikel een filamentsoort, dan wordt de gemiddelde rolprijs
// van die soort (pagina Filament) alleen gelezen als schatting. Er wordt niets teruggeschreven.
// De opzet en de formules komen uit het bestand "Winst / kostprijsberekening".

import { state, bewaarMarge } from './storage.js?v=20261231a';
import { filamentPrijsPerGram } from './filament.js?v=20261231a';

export const KANALEN = {
  nl:  { naam: 'Bol.com Nederland',        kort: 'Bol NL',  soort: 'bol' },
  be:  { naam: 'Bol.com België',           kort: 'Bol BE',  soort: 'bol' },
  web: { naam: 'Eigen website (Shopify)',  kort: 'Website', soort: 'web' }
};
export const BOL_BTW = 1.21;   // de commissie op de Bol-factuur staat excl. btw; jij draagt de btw zelf (KOR)

export const GEEN_VERZENDING = 'Geen (leverancier verstuurt)';

const nr = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const rond = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

/** Algemene startwaarden voor een nieuw account (postnl-tarieven; geen eigen producten of inkoopprijzen). */
export function standaardMarge() {
  return {
    versie: 1,
    kosten: {
      verpakking: [{ id: 'v0', naam: 'Geen verpakking', bedrag: 0, verzend: 0, aantal: 1 }],
      extras: [],
      verzending: [
        { id: 'z0', naam: GEEN_VERZENDING,   nl: 0,    be: 0,    web: 0 },
        { id: 'z1', naam: 'Brievenbuspakket', nl: 4.35, be: 9.5,  web: 0 },
        { id: 'z2', naam: 'Pakket',           nl: 6.35, be: 9.5,  web: 0 },
        { id: 'z3', naam: 'Groot pakket',     nl: 7.45, be: 10.5, web: 0 }
      ],
      rit: { km: 0, perKm: 0.23 },
      retourPct: 3,
      print: { rolPrijs: 0, rolGram: 1000, afschrijving: 0, stroom: 0, onderhoud: 0, faal: 0, uurloon: 0 }
    },
    producten: []
  };
}

/** Je eigen startwaarden uit je account, anders de algemene. */
export const margeStart = () => JSON.parse(JSON.stringify(state.EIGEN?.margeStart || standaardMarge()));

/** De opgeslagen gegevens, of de startwaarden zolang er niets is bewaard. */
export function leesMarge() {
  if (!(state.MARGE && state.MARGE.kosten)) return margeStart();
  // Eerder bewaarde gegevens kennen nog geen staffels. Regels die uit de startwaarden komen
  // (zelfde id en kanaal) krijgen die alsnog; eigen regels en regels met staffels blijven zoals ze zijn.
  const nieuw = JSON.parse(JSON.stringify(state.MARGE));
  const start = margeStart();
  for (const p of nieuw.producten) for (const r of p.regels) {
    if (r.staffels !== undefined) continue;
    const s = start.producten.flatMap(x => x.regels).find(x => x.id === r.id && x.kanaal === r.kanaal);
    r.staffels = s && s.staffels ? s.staffels : [];
  }
  return nieuw;
}

// ---------- Rekenen ----------

const prijsPerStuk = o => nr(o.aantal) > 0 ? (nr(o.bedrag) + nr(o.verzend)) / nr(o.aantal) : 0;

/** Prijs per stuk van een verpakking, op naam. 0 als de verpakking niet (meer) bestaat. */
export function verpakkingPrijs(kosten, naam) {
  const v = kosten.verpakking.find(x => x.naam === naam);
  return v ? prijsPerStuk(v) : 0;
}
export const extrasPerPakket = kosten => kosten.extras.reduce((s, e) => s + prijsPerStuk(e), 0);
export const ritKosten = kosten => nr(kosten.rit.km) * nr(kosten.rit.perKm);
export function printKostenPerGram(kosten) { const p = kosten.print; return nr(p.rolGram) > 0 ? nr(p.rolPrijs) / nr(p.rolGram) : 0; }
export const machineKostenPerUur = kosten => { const p = kosten.print; return nr(p.afschrijving) + nr(p.stroom) + nr(p.onderhoud) + nr(p.faal); };

/** Tarief voor een verzendmethode naar een kanaal; null als de methode niet bestaat. */
export function verzendTarief(kosten, methode, kanaal) {
  const z = kosten.verzending.find(x => x.naam === methode);
  return z ? nr(z[kanaal]) : null;
}

/**
 * Wat het maken van één verkoopeenheid kost, uitgesplitst (3D-print):
 *  filament  = gram x prijs per gram (+ extra filamenten met een eigen rolprijs), plus afval/misprints
 *  printtijd = uren x machinekosten per uur
 *  materiaal = overige materialen per stuk (magneetjes, schroefjes, lijm...)
 *  eigenTijd = minuten per stuk x uurtarief (variabel) en minuten per bestelling x uurtarief (vast, eenmalig)
 * Zijn alleen gram en uren ingevuld, dan komt hetzelfde bedrag uit als vroeger.
 */
export function productieDelen(kosten, p) {
  const stuks = Math.max(1, nr(p.stuks));
  const afval = 1 + nr(p.afvalPct) / 100;
  const extraFilament = (p.filamenten || []).reduce((s, f) => {
    const soort = filamentPrijsPerGram(f.filamentId);
    const perGram = soort ? soort.perGram : nr(f.rolGram) > 0 ? nr(f.rolPrijs) / nr(f.rolGram) : 0;
    return s + nr(f.gram) * perGram;
  }, 0);
  // Eigen rolprijs bij dit artikel (leeg = de prijs uit Vaste kosten)
  const eigenRol = nr(p.rolPrijs) > 0 ? nr(p.rolPrijs) / (nr(p.rolGram) > 0 ? nr(p.rolGram) : nr(kosten.print?.rolGram) || 1000) : null;
  // Een gekozen filamentsoort (met bekende gemiddelde rolprijs) gaat voor de eigen rolprijs en de prijs uit Vaste kosten.
  const hoofdSoort = filamentPrijsPerGram(p.filamentId);
  const filament = (nr(p.gram) * (hoofdSoort ? hoofdSoort.perGram : (eigenRol ?? printKostenPerGram(kosten))) + extraFilament) * stuks * afval;
  const printtijd = nr(p.uur) * stuks * machineKostenPerUur(kosten);
  const materiaal = (p.materiaal || []).reduce((s, m) => s + nr(m.bedrag), 0) * stuks;
  const uurloon = nr(kosten.print?.uurloon) / 60;
  const eigenTijd = nr(p.minPerStuk) * stuks * uurloon;
  const vast = nr(p.minPerBestelling) * uurloon;
  const variabel = filament + printtijd + materiaal + eigenTijd;
  const ingevuld = nr(p.gram) > 0 || nr(p.uur) > 0 || (p.filamenten || []).some(f => nr(f.gram) > 0)
    || (p.materiaal || []).some(m => nr(m.bedrag) > 0) || nr(p.minPerStuk) > 0 || nr(p.minPerBestelling) > 0;
  return { filament, printtijd, materiaal, eigenTijd, vast, variabel, totaal: variabel + vast, ingevuld };
}
export const productiekosten = (kosten, p) => productieDelen(kosten, p).totaal;

export function oordeel(winst, marge) {
  if (winst <= 0) return 'Verlies';
  if (marge < 0.2) return 'Krap';
  if (marge < 0.3) return 'Redelijk';
  return 'Goed';
}

/**
 * Rekent één regel (product, kanaal, variant) door. Alle bedragen zijn per
 * verkoopeenheid (= per verkoop), zoals in het Excel-bestand.
 */
export function rekenRegel(kosten, p, r) {
  const zelf = r.verzending !== 'leverancier';
  const prijs = nr(r.prijs);
  const heeftInkoop = r.inkoop !== null && r.inkoop !== undefined && r.inkoop !== '';
  const delen = productieDelen(kosten, p);
  const inkoop = heeftInkoop ? nr(r.inkoop) : delen.totaal;
  const inkoopBekend = heeftInkoop || delen.ingevuld;
  const kanaalKosten = KANALEN[r.kanaal]?.soort === 'bol' ? nr(r.kosten) * BOL_BTW : nr(r.kosten);

  const tarief = verzendTarief(kosten, p.methode, r.kanaal);
  const verzend = zelf ? nr(tarief) : 0;
  const verpakking = zelf ? verpakkingPrijs(kosten, p.verpakking) : 0;
  const extras = zelf && p.extras ? extrasPerPakket(kosten) : 0;
  const rit = zelf && nr(p.perRit) > 0 ? ritKosten(kosten) / nr(p.perRit) : 0;
  const retour = zelf ? nr(kosten.retourPct) / 100 * nr(tarief) * 2 : 0;

  const totaal = inkoop + kanaalKosten + verzend + verpakking + extras + rit + retour;
  const winst = prijs - totaal;
  const marge = prijs > 0 ? winst / prijs : 0;
  const waarschuwing = !inkoopBekend ? 'Geen inkoop- of productiekosten ingevuld: de winst is te hoog.'
    : (zelf && p.methode !== GEEN_VERZENDING && !nr(tarief)) ? 'Er staat geen verzendtarief voor dit kanaal bij Vaste kosten: de winst is te hoog.'
    : '';
  return {
    productie: heeftInkoop ? null : delen,
    prijs, inkoop, kanaalKosten, verzend, verpakking, extras, rit, retour, totaal, winst,
    winstPerStuk: winst / Math.max(1, nr(p.stuks)),
    marge, oordeel: prijs > 0 ? oordeel(winst, marge) : '—', waarschuwing
  };
}

/**
 * Rekent een staffelregel door: een bestelling van meerdere verkoopeenheden tegen een lagere prijs.
 * Extra's en de rit tellen één keer per bestelling; verpakking en verzendmethode kies je per staffel,
 * omdat een grotere bestelling vaak in een grotere doos moet.
 */
export function rekenStaffel(kosten, p, r, s) {
  const zelf = r.verzending !== 'leverancier';
  const aantal = Math.max(1, nr(s.aantal));
  const omzet = aantal * nr(s.prijs);
  const heeftInkoop = r.inkoop !== null && r.inkoop !== undefined && r.inkoop !== '';
  const delen = productieDelen(kosten, p);
  const inkoop = heeftInkoop ? aantal * nr(r.inkoop) : aantal * delen.variabel + delen.vast;   // eigen tijd per bestelling telt één keer
  const kanaalKosten = KANALEN[r.kanaal]?.soort === 'bol' ? nr(s.kosten) * BOL_BTW : nr(s.kosten);
  const tarief = nr(verzendTarief(kosten, s.methode, r.kanaal));
  const verpakking = zelf ? verpakkingPrijs(kosten, s.verpakking) : 0;
  const extras = zelf && p.extras ? extrasPerPakket(kosten) : 0;
  const rit = zelf && nr(p.perRit) > 0 ? ritKosten(kosten) / nr(p.perRit) : 0;
  const verzend = zelf ? tarief * (1 + nr(kosten.retourPct) / 100 * 2) : 0;   // verzending plus retourreservering
  const totaal = inkoop + kanaalKosten + verpakking + extras + rit + verzend;
  const winst = omzet - totaal;
  const marge = omzet > 0 ? winst / omzet : 0;
  return {
    aantal, omzet, inkoop, kanaalKosten, verpakking, extras, rit, verzend, totaal, winst, marge,
    winstPerStuk: winst / (aantal * Math.max(1, nr(p.stuks))),
    korting: nr(r.prijs) > 0 ? 1 - nr(s.prijs) / nr(r.prijs) : 0,
    oordeel: omzet > 0 ? oordeel(winst, marge) : '—'
  };
}

/** Alle regels van alle producten, met hun uitkomst. */
export function alleUitkomsten(data = leesMarge()) {
  const uit = [];
  for (const p of data.producten) for (const r of p.regels) uit.push({ product: p, regel: r, u: rekenRegel(data.kosten, p, r) });
  return uit;
}

export function samenvatting(uitkomsten) {
  const met = uitkomsten.filter(x => x.u.prijs > 0);
  if (!met.length) return null;
  const beste = met.reduce((a, b) => b.u.marge > a.u.marge ? b : a);
  const laagste = met.reduce((a, b) => b.u.marge < a.u.marge ? b : a);
  const hoogsteWinst = met.reduce((a, b) => b.u.winst > a.u.winst ? b : a);
  return {
    aantal: met.length,
    gemiddeld: met.reduce((s, x) => s + x.u.marge, 0) / met.length,
    beste, laagste, hoogsteWinst,
    verlies: met.filter(x => x.u.oordeel === 'Verlies').length,
    krap: met.filter(x => x.u.oordeel === 'Krap').length
  };
}

// ---------- Wijzigen ----------

let teller = 0;
const nieuwId = voorvoegsel => `${voorvoegsel}${Date.now().toString(36)}${(teller++).toString(36)}`;

function werkBij(fn) {
  const data = JSON.parse(JSON.stringify(leesMarge()));
  fn(data);
  bewaarMarge(data);
}

export function zetKosten(pad, waarde) {
  werkBij(d => {
    const delen = pad.split('.');
    let o = d.kosten;
    for (const k of delen.slice(0, -1)) o = o[k];
    o[delen.at(-1)] = waarde;
  });
}
export function zetKostenRij(lijst, id, veld, waarde) {
  werkBij(d => {
    const rij = d.kosten[lijst].find(x => x.id === id);
    if (!rij) return;
    // Wijzigt de naam van een verpakking of verzendmethode, dan volgen de producten die er naar verwijzen.
    if (veld === 'naam') {
      const oud = rij.naam;
      if (lijst === 'verpakking') d.producten.forEach(p => {
        if (p.verpakking === oud) p.verpakking = waarde;
        p.regels.forEach(r => (r.staffels || []).forEach(s => { if (s.verpakking === oud) s.verpakking = waarde; }));
      });
      if (lijst === 'verzending') d.producten.forEach(p => {
        if (p.methode === oud) p.methode = waarde;
        p.regels.forEach(r => (r.staffels || []).forEach(s => { if (s.methode === oud) s.methode = waarde; }));
      });
    }
    rij[veld] = waarde;
  });
}
export function voegKostenRijToe(lijst) {
  werkBij(d => {
    const basis = { naam: 'Nieuw', bedrag: 0, verzend: 0, aantal: 1 };
    d.kosten[lijst].push(lijst === 'verzending'
      ? { id: nieuwId('z'), naam: 'Nieuw', nl: 0, be: 0, web: 0 }
      : { id: nieuwId(lijst === 'extras' ? 'e' : 'v'), ...basis });
  });
}
export function verwijderKostenRij(lijst, id) {
  werkBij(d => { d.kosten[lijst] = d.kosten[lijst].filter(x => x.id !== id); });
}

export function zetProduct(id, veld, waarde) {
  werkBij(d => { const p = d.producten.find(x => x.id === id); if (p) p[veld] = waarde; });
}
export function voegProductToe() {
  let nieuwe;
  werkBij(d => {
    nieuwe = {
      id: nieuwId('p'), naam: 'Nieuw artikel', stuks: 1,
      verpakking: d.kosten.verpakking[0]?.naam || '', extras: false, perRit: 1,
      methode: d.kosten.verzending[0]?.naam || '', gram: 0, uur: 0,
      regels: [{ id: nieuwId('r'), kanaal: 'nl', variant: '', verzending: 'zelf', prijs: 0, inkoop: null, kosten: 0 }]
    };
    d.producten.push(nieuwe);
  });
  return nieuwe;
}
function lijstVan(d, productId, lijst) { const p = d.producten.find(x => x.id === productId); if (!p) return null; if (!p[lijst]) p[lijst] = []; return p[lijst]; }
export function voegProductRijToe(productId, lijst) {
  werkBij(d => {
    const l = lijstVan(d, productId, lijst); if (!l) return;
    l.push(lijst === 'filamenten'
      ? { id: nieuwId('f'), naam: 'Grondstof', gram: 0, rolPrijs: nr(d.kosten.print?.rolPrijs), rolGram: nr(d.kosten.print?.rolGram) || 1000 }
      : { id: nieuwId('m'), naam: 'Materiaal', bedrag: 0 });
  });
}
export function zetProductRij(productId, lijst, id, veld, waarde) {
  werkBij(d => { const r = lijstVan(d, productId, lijst)?.find(x => x.id === id); if (r) r[veld] = waarde; });
}
export function verwijderProductRij(productId, lijst, id) {
  werkBij(d => { const p = d.producten.find(x => x.id === productId); if (p && p[lijst]) p[lijst] = p[lijst].filter(x => x.id !== id); });
}
export function verwijderProduct(id) {
  werkBij(d => { d.producten = d.producten.filter(x => x.id !== id); });
}
export function zetRegel(productId, regelId, veld, waarde) {
  werkBij(d => {
    const r = d.producten.find(x => x.id === productId)?.regels.find(x => x.id === regelId);
    if (r) r[veld] = waarde;
  });
}
export function voegRegelToe(productId) {
  werkBij(d => {
    const p = d.producten.find(x => x.id === productId);
    if (!p) return;
    const laatste = p.regels.at(-1);
    p.regels.push({
      id: nieuwId('r'), kanaal: laatste?.kanaal || 'nl', variant: '', verzending: laatste?.verzending || 'zelf',
      prijs: 0, inkoop: laatste?.inkoop ?? null, kosten: 0
    });
  });
}
export function zetStaffel(productId, regelId, staffelId, veld, waarde) {
  werkBij(d => {
    const r = d.producten.find(x => x.id === productId)?.regels.find(x => x.id === regelId);
    const s = (r?.staffels || []).find(x => x.id === staffelId);
    if (s) s[veld] = waarde;
  });
}
export function voegStaffelToe(productId, regelId) {
  werkBij(d => {
    const p = d.producten.find(x => x.id === productId);
    const r = p?.regels.find(x => x.id === regelId);
    if (!r) return;
    // Het scherm toont staffels uit de startwaarden ook als ze nog niet bewaard zijn; neem ze dus mee.
    if (!r.staffels) r.staffels = leesMarge().producten.find(x => x.id === productId)?.regels.find(x => x.id === regelId)?.staffels || [];
    const laatste = r.staffels.at(-1);
    r.staffels.push({
      id: nieuwId('s'), aantal: laatste ? nr(laatste.aantal) + 1 : 2, prijs: nr(r.prijs), kosten: 0,
      verpakking: laatste?.verpakking || p.verpakking, methode: laatste?.methode || p.methode
    });
  });
}
export function verwijderStaffel(productId, regelId, staffelId) {
  werkBij(d => {
    const r = d.producten.find(x => x.id === productId)?.regels.find(x => x.id === regelId);
    if (r) r.staffels = (r.staffels || []).filter(x => x.id !== staffelId);
  });
}
export function verwijderRegel(productId, regelId) {
  werkBij(d => {
    const p = d.producten.find(x => x.id === productId);
    if (p) p.regels = p.regels.filter(x => x.id !== regelId);
  });
}
export function herstelStandaardMarge() { bewaarMarge(margeStart()); }

export { nr, rond };
