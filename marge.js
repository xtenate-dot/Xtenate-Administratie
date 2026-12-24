// marge.js — kostprijs en marge per artikel en verkoopkanaal.
//
// Een rekenhulp om ongeveer te zien wat je per verkoop overhoudt. Los van de
// voorraad en de boekhouding: er wordt niets geboekt en niets uit de voorraad
// gelezen, zodat een gewijzigde inkoopprijs hier nooit de cijfers elders raakt.
// Enige uitzondering: kies je bij een artikel een filamentsoort, dan wordt de gemiddelde rolprijs
// van die soort (pagina Filament) alleen gelezen als schatting. Er wordt niets teruggeschreven.
// De opzet en de formules komen uit het bestand "Winst / kostprijsberekening".

import { state, bewaarMarge } from './storage.js?v=20261224a';
import { filamentPrijsPerGram } from './filament.js?v=20261224a';

export const KANALEN = {
  nl:  { naam: 'Bol.com Nederland',        kort: 'Bol NL',  soort: 'bol' },
  be:  { naam: 'Bol.com België',           kort: 'Bol BE',  soort: 'bol' },
  web: { naam: 'Eigen website (Shopify)',  kort: 'Website', soort: 'web' }
};
export const BOL_BTW = 1.21;   // de commissie op de Bol-factuur staat excl. btw; jij draagt de btw zelf (KOR)

export const GEEN_VERZENDING = 'Geen (leverancier verstuurt)';

const nr = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const rond = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

/** De startwaarden, overgenomen uit het Excel-bestand. */
export function standaardMarge() {
  return {
    versie: 1,
    kosten: {
      verpakking: [
        { id: 'v0', naam: 'Geen verpakking',                    bedrag: 0,     verzend: 0,    aantal: 1 },
        { id: 'v1', naam: 'Plastic kleding verzendzak',         bedrag: 22.69, verzend: 0,    aantal: 100 },
        { id: 'v2', naam: 'Plastic kleding verzendzak (klein)', bedrag: 16.78, verzend: 0,    aantal: 100 },
        { id: 'v3', naam: 'Autolockdoos (S)',                   bedrag: 46.89, verzend: 0,    aantal: 50 },
        { id: 'v4', naam: 'Brievenbusdoos (M)',                 bedrag: 21.78, verzend: 8.25, aantal: 100 },
        { id: 'v5', naam: 'Postdoos (XS)',                      bedrag: 34.49, verzend: 8.25, aantal: 50 },
        { id: 'v6', naam: 'Amerikaanse vouwdoos',               bedrag: 21.24, verzend: 0,    aantal: 15 }
      ],
      extras: [
        { id: 'e1', naam: 'Goudenbeertjes', bedrag: 18,    verzend: 0, aantal: 200 },
        { id: 'e2', naam: 'Visitekaartje',  bedrag: 21.93, verzend: 0, aantal: 100 }
      ],
      verzending: [
        { id: 'z0', naam: GEEN_VERZENDING,   nl: 0,    be: 0,    web: 0 },
        { id: 'z1', naam: 'Brievenbuspakket', nl: 4.35, be: 9.5,  web: 0 },
        { id: 'z2', naam: 'Pakket',           nl: 6.35, be: 9.5,  web: 0 },
        { id: 'z3', naam: 'Groot pakket',     nl: 7.45, be: 10.5, web: 0 }
      ],
      rit: { km: 4, perKm: 0.23 },
      retourPct: 3,
      print: { rolPrijs: 8, rolGram: 1000, afschrijving: 0.2, stroom: 0.1, onderhoud: 0.1, faal: 0.05, uurloon: 0 }
    },
    producten: [
      {
        id: 'p1', naam: 'Hoes', stuks: 1, verpakking: 'Plastic kleding verzendzak (klein)',
        extras: true, perRit: 1, methode: 'Pakket', gram: 0, uur: 0,
        regels: [
          { id: 'r1', kanaal: 'nl',  variant: '', verzending: 'zelf',       prijs: 31.95, inkoop: 12.5, kosten: 4.81, staffels: [
            { id: 's1', aantal: 2, prijs: 30.35, kosten: 9.22, verpakking: 'Plastic kleding verzendzak (klein)', methode: 'Pakket' },
            { id: 's2', aantal: 3, prijs: 29.39, kosten: 13.48, verpakking: 'Plastic kleding verzendzak', methode: 'Groot pakket' },
            { id: 's3', aantal: 4, prijs: 28.75, kosten: 17.66, verpakking: 'Plastic kleding verzendzak', methode: 'Groot pakket' }
          ] },
          { id: 'r2', kanaal: 'be',  variant: '', verzending: 'zelf',       prijs: 34.95, inkoop: 12.5, kosten: 5.18, staffels: [
            { id: 's4', aantal: 2, prijs: 33.2, kosten: 9.93, verpakking: 'Plastic kleding verzendzak (klein)', methode: 'Pakket' },
            { id: 's5', aantal: 3, prijs: 32.15, kosten: 14.51, verpakking: 'Plastic kleding verzendzak', methode: 'Groot pakket' },
            { id: 's6', aantal: 4, prijs: 31.46, kosten: 19.0, verpakking: 'Plastic kleding verzendzak', methode: 'Groot pakket' }
          ] },
          { id: 'r3', kanaal: 'web', variant: '', verzending: 'leverancier', prijs: 29.95, inkoop: 15,   kosten: 2, staffels: [
            { id: 's7', aantal: 2, prijs: 30.87, kosten: 2, verpakking: 'Plastic kleding verzendzak (klein)', methode: 'Geen (leverancier verstuurt)' },
            { id: 's8', aantal: 3, prijs: 29.155, kosten: 2, verpakking: 'Plastic kleding verzendzak', methode: 'Geen (leverancier verstuurt)' },
            { id: 's9', aantal: 4, prijs: 27.44, kosten: 2, verpakking: 'Plastic kleding verzendzak', methode: 'Geen (leverancier verstuurt)' }
          ] }
        ]
      },
      {
        id: 'p2', naam: 'Funko Pop houder', stuks: 4, verpakking: 'Brievenbusdoos (M)',
        extras: true, perRit: 1, methode: 'Pakket', gram: 44.14, uur: 1.5,
        regels: [
          { id: 'r4', kanaal: 'nl', variant: '', verzending: 'zelf', prijs: 21.95, inkoop: null, kosten: 3.57, staffels: [
            { id: 's10', aantal: 2, prijs: 20.8525, kosten: 6.87, verpakking: 'Plastic kleding verzendzak', methode: 'Pakket' },
            { id: 's11', aantal: 3, prijs: 20.194, kosten: 10.06, verpakking: 'Plastic kleding verzendzak', methode: 'Pakket' },
            { id: 's12', aantal: 5, prijs: 19.316, kosten: 13.98, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' }
          ] },
          { id: 'r5', kanaal: 'be', variant: '', verzending: 'zelf', prijs: 24.95, inkoop: null, kosten: 2.63, staffels: [
            { id: 's13', aantal: 2, prijs: 17.05, kosten: 5.03, verpakking: 'Brievenbusdoos (M)', methode: 'Brievenbuspakket' },
            { id: 's14', aantal: 3, prijs: 16.51, kosten: 7.34, verpakking: 'Brievenbusdoos (M)', methode: 'Pakket' },
            { id: 's15', aantal: 5, prijs: 15.8, kosten: 11.79, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' }
          ] }
        ]
      },
      {
        id: 'p3', naam: 'Voorbeeldproduct', stuks: 1, verpakking: 'Postdoos (XS)',
        extras: true, perRit: 1, methode: 'Pakket', gram: 0, uur: 0,
        regels: [
          { id: 'r6',  kanaal: 'nl',  variant: 'Zonder licht', verzending: 'zelf', prijs: 24.95, inkoop: 7,   kosten: 3.94, staffels: [
            { id: 's16', aantal: 2, prijs: 23.7, kosten: 7.58, verpakking: 'Postdoos (XS)', methode: 'Pakket' },
            { id: 's17', aantal: 3, prijs: 22.95, kosten: 11.09, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' },
            { id: 's18', aantal: 4, prijs: 22.45, kosten: 14.53, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' }
          ] },
          { id: 'r7',  kanaal: 'nl',  variant: 'Met licht',    verzending: 'zelf', prijs: 27.95, inkoop: 8.5, kosten: 4.31, staffels: [
            { id: 's19', aantal: 2, prijs: 26.55, kosten: 8.28, verpakking: 'Postdoos (XS)', methode: 'Pakket' },
            { id: 's20', aantal: 3, prijs: 25.71, kosten: 12.11, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' },
            { id: 's21', aantal: 4, prijs: 25.16, kosten: 15.88, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' }
          ] },
          { id: 'r8',  kanaal: 'be',  variant: 'Zonder licht', verzending: 'zelf', prijs: 29.95, inkoop: 7,   kosten: 4.56, staffels: [
            { id: 's22', aantal: 2, prijs: 28.45, kosten: 8.75, verpakking: 'Postdoos (XS)', methode: 'Pakket' },
            { id: 's23', aantal: 3, prijs: 27.55, kosten: 12.8, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' },
            { id: 's24', aantal: 4, prijs: 26.95, kosten: 16.76, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' }
          ] },
          { id: 'r9',  kanaal: 'be',  variant: 'Met licht',    verzending: 'zelf', prijs: 30.95, inkoop: 8.5, kosten: 4.69, staffels: [
            { id: 's25', aantal: 2, prijs: 29.4, kosten: 8.99, verpakking: 'Postdoos (XS)', methode: 'Pakket' },
            { id: 's26', aantal: 3, prijs: 28.47, kosten: 13.14, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' },
            { id: 's27', aantal: 4, prijs: 27.86, kosten: 17.21, verpakking: 'Amerikaanse vouwdoos', methode: 'Groot pakket' }
          ] },
          { id: 'r10', kanaal: 'web', variant: 'Zonder licht', verzending: 'zelf', prijs: 19.95, inkoop: 7,   kosten: 2 }
        ]
      }
    ]
  };
}

/** De opgeslagen gegevens, of de startwaarden zolang er niets is bewaard. */
export function leesMarge() {
  if (!(state.MARGE && state.MARGE.kosten)) return standaardMarge();
  // Eerder bewaarde gegevens kennen nog geen staffels. Regels die uit de startwaarden komen
  // (zelfde id en kanaal) krijgen die alsnog; eigen regels en regels met staffels blijven zoals ze zijn.
  const nieuw = JSON.parse(JSON.stringify(state.MARGE));
  const start = standaardMarge();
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
export function herstelStandaardMarge() { bewaarMarge(standaardMarge()); }

export { nr, rond };
