// balanscontrole.js — klopt het eigen vermogen? Een berekening die los staat van de standen op de balans.
//
//   verwacht = begin-EV + winst + privéstortingen − privéopnames ± posten die geen winst en geen privé zijn
//   verschil = (bezittingen − schulden op de balans) − verwacht
//
// Alleen lezen: het verschil wordt getoond en nooit weggewerkt. De winst komt één-op-één uit de aangifte.
//
// Privé betaalde kosten (keuze van de gebruiker, 23-12-2026): ze lopen NIET via de zakelijke Revolut. De kosten
// tellen mee en hetzelfde bedrag is een privéstorting; het banksaldo verandert er niet door.
//
// Een vergeten bankboeking is hier onzichtbaar (hij ontbreekt aan beide kanten). Daarom staat ernaast bankControle():
// het echte saldo van het afschrift tegenover het saldo uit de boekingen.

import { state, BTW_INSTELLINGEN, saveBtwInstellingen, grootboekNamen } from './storage.js?v=20270101a';
import { fmt, gbCode, isInkomst, isOmzet, isPriveBetaaldeKost, isUitgave, saldoDelta } from './helpers.js?v=20270101a';
import { HOOFDREKENING, banksaldoTot, txVanJaar } from './jaren.js?v=20270101a';
import { aangifteModel, aftrekbaarBedrag, aftrekPercentages, gemiddeldeVergelijking, inkoopOverzicht, isKostenpost } from './belasting.js?v=20270101a';
import { activaLijst } from './activa.js?v=20270101a';

const num = n => Number(n) || 0;
const r2 = n => Math.round(num(n) * 100) / 100 || 0;
const nl = d => `${String(d).slice(8, 10)}-${String(d).slice(5, 7)}-${String(d).slice(0, 4)}`;
const opResultaat = t => Number(gbCode(t.gb)) >= 4000;
const isPrive = t => t.type === 'prive_storting' || t.type === 'prive_opname' || ['600', '601'].includes(gbCode(t.gb));

/** Is dit dagboek een creditcard? Die is privé en staat dus niet op de balans. */
function isCreditcard(rek) {
  const r = (state.REKENINGEN || []).find(x => String(x.nummer) === String(rek));
  return String(rek) === '1030' || r?.soort === 'creditcard' || /credit/i.test(r?.naam || '');
}

const dagen = (a, b) => Math.abs(new Date(a) - new Date(b)) / 86400000;

/**
 * Hoe is een bedrijfsmiddel van dit jaar betaald?
 *  balans   geboekt op een balansrekening: goed, bezit in plaats van kosten
 *  dubbel   geboekt als kosten, terwijl het ook wordt afgeschreven: telt twee keer
 *  prive    geen boeking met dit bedrag: door jou ingebracht
 */
function soortAanschaf(a, tx, gebruikt) {
  const past = t => !gebruikt.has(t) && isUitgave(t) && Math.abs(num(t.bedrag) - num(a.aanschafwaarde)) < 0.005 && dagen(t.datum, a.aanschafdatum) <= 60;
  const t = tx.find(x => past(x) && !opResultaat(x) && !isPrive(x)) || tx.find(x => past(x) && isKostenpost(x));
  if (!t) return 'prive';
  gebruikt.add(t);
  return opResultaat(t) ? 'dubbel' : 'balans';
}

/** `begin` en `nu` zijn de standen uit balans.js: { posten: {bank, voorraad, hnvi, bedrijfsmiddelen, facturen, btw}, eigenVermogen }. */
export function vermogensControle({ jaar, eind, begin, nu }) {
  const tx = txVanJaar(jaar), pct = aftrekPercentages(), GB = grootboekNamen();
  const { resultaat, delen } = aangifteModel(jaar);

  let stort = 0, opname = 0, priveBetaald = 0, priveDeel = 0, buiten = 0, opBankPrive = 0, retour7010 = 0, later = 0;
  const kruis = {};
  for (const t of tx) {
    const b = num(t.bedrag), opBank = String(t.rek) === HOOFDREKENING, d = saldoDelta({ ...t, bedrag: b });
    if (isKostenpost(t)) priveDeel += b - aftrekbaarBedrag(t, pct);
    if (isPriveBetaaldeKost(t)) {
      priveBetaald += b;
      if (opBank) opBankPrive += b;   // staat ook als ontvangst op de bank: past niet bij "loopt niet via Revolut"
    } else if (isPrive(t)) {
      if (opBank) { if (d > 0) stort += d; else opname -= d; }   // privé op een privérekening raakt het bedrijf niet
    } else if (opResultaat(t)) {
      if (!opBank) { if (isCreditcard(t.rek)) priveBetaald -= d; else buiten -= d; }
      if (isInkomst(t) && gbCode(t.gb) === '7010') retour7010 += b;
    } else if (opBank) kruis[gbCode(t.gb) || '?'] = (kruis[gbCode(t.gb) || '?'] || 0) + d;
    if (opBank && t.datum > eind) later += d;
  }

  const gebruikt = new Set(), aanschaf = { balans: 0, dubbel: 0, prive: 0 };
  for (const a of activaLijst()) if (String(a.aanschafdatum || '').startsWith(jaar) && a.aanschafdatum <= eind) aanschaf[soortAanschaf(a, tx, gebruikt)] += num(a.aanschafwaarde);

  const kruisSom = Object.values(kruis).reduce((s, x) => s + x, 0);
  const regels = [
    { label: 'Eigen vermogen op {begin}', bedrag: begin.eigenVermogen, altijd: true,
      uitleg: `bank ${fmt(begin.posten.bank)}, voorraad ${fmt(begin.posten.voorraad)}, veilingkavels ${fmt(begin.posten.hnvi)}, bedrijfsmiddelen ${fmt(begin.posten.bedrijfsmiddelen)}, facturen ${fmt(begin.posten.facturen)}` },
    { label: 'Winst volgens de aangifte', bedrag: resultaat.winst, altijd: true },
    { label: 'Privé gestort op de bank', bedrag: stort, altijd: true },
    { label: 'Privé opgenomen van de bank', bedrag: -opname, altijd: true },
    { label: 'Zakelijke kosten die je privé betaalde', bedrag: priveBetaald, uitleg: 'bijvoorbeeld met je privé-creditkaart; telt als storting' },
    { label: 'Kilometervergoeding en handmatige kosten', bedrag: delen.kmBedrag + delen.handmatig, uitleg: 'kosten zonder bankbetaling; tellen als storting' },
    { label: 'Privédeel van deels aftrekbare kosten', bedrag: -priveDeel, uitleg: 'telt als opname' },
    { label: 'Veilingverkopen die niet op de bank kwamen', bedrag: -delen.hnviOmzet, uitleg: 'telt als omzet; het geld hield je privé' },
    { label: 'Zelf ingebrachte bedrijfsmiddelen', bedrag: aanschaf.prive, uitleg: 'geen bankbetaling met dit bedrag gevonden; telt als storting' },
    { label: 'Bedrijfsmiddelen gekocht via een balansrekening', bedrag: aanschaf.balans },
    { label: 'Kruisposten en andere balansrekeningen', bedrag: kruisSom,
      uitleg: Object.entries(kruis).filter(([, b]) => Math.abs(b) >= 0.005).map(([gb, b]) => `${gb === '?' ? 'zonder rekening' : `${gb} ${GB[gb] || ''}`.trim()}: ${fmt(b)}`).join(' · ') },
    { label: 'Betaald of ontvangen buiten je zakelijke bank', bedrag: buiten, uitleg: 'boekingen in een ander dagboek dan de bank, bijvoorbeeld PayPal of memoriaal' },
    { label: 'Verandering openstaande facturen', bedrag: nu.posten.facturen - begin.posten.facturen, uitleg: 'je winst telt pas bij betaling (kasstelsel)' },
    { label: 'Verandering af te dragen btw', bedrag: -(nu.posten.btw - begin.posten.btw) }
  ].map(r => ({ ...r, bedrag: r2(r.bedrag) }));
  const verwacht = r2(regels.reduce((s, r) => s + r.bedrag, 0));
  const verschil = r2(nu.eigenVermogen - verwacht);

  // Waar komt het verschil vandaan? Elk deel is zelfstandig uitgerekend; de rest blijft "niet te plaatsen".
  const inkoop = gb => inkoopOverzicht(jaar).rijen.find(r => r.rekening === gb)?.ingekocht || 0;
  const vrd = nu.posten.voorraad - begin.posten.voorraad - inkoop('7000') + delen.cogs + delen.directeInkoop;
  const hnvi = nu.posten.hnvi - begin.posten.hnvi - inkoop('7010') + delen.hnviInkoop;
  const prijs = gemiddeldeVergelijking(jaar).teVeelVerdeeld;
  const oorzaken = [
    { label: 'Inkoopprijs van de beginvoorraad', bedrag: prijs, uitleg: 'voorraad uit vorig jaar is gewaardeerd tegen de prijs van dit jaar; zie de melding bij Jaarafsluiting (methode afstemmen met je boekhouder)' },
    { label: 'Artikelvoorraad', bedrag: vrd - prijs, uitleg: vrd - prijs > 0 ? 'er ligt meer dan begin + inkoop − verkocht: retour niet ingevuld, voorraad te hoog of zelf ingevulde inkoopprijs'
      : 'er ligt minder dan begin + inkoop − verkocht: stuks kwijt of beschadigd, verkoop niet ingevuld of inkoop nog niet verdeeld' },
    { label: 'Veilingkavels', bedrag: hnvi, uitleg: hnvi > 0 ? 'kavels zonder (volledige) betaling op 7010' : 'betaald op 7010, maar de kavel is nog niet of lager ingevoerd' },
    { label: 'Terugbetaling op 7010', bedrag: retour7010, uitleg: 'dit geld kwam binnen, maar telt nergens in de winst mee; verlaag de inkoop van de kavel' },
    { label: 'Bedrijfsmiddel ook als kosten geboekt', bedrag: aanschaf.dubbel, uitleg: 'de aankoop staat op een kostenrekening én wordt afgeschreven: de kosten tellen dubbel' },
    { label: 'Privé betaalde kosten in het bankdagboek', bedrag: opBankPrive, uitleg: 'staan als ontvangst op 1010, terwijl het geld niet via Revolut liep; zet ze in het creditcard-dagboek' },
    { label: 'Boekingen met een datum na vandaag', bedrag: -later, uitleg: 'tellen al in de winst, nog niet in het banksaldo' }
  ].map(o => ({ ...o, bedrag: r2(o.bedrag) })).filter(o => Math.abs(o.bedrag) >= 0.01);
  const rest = r2(verschil - oorzaken.reduce((s, o) => s + o.bedrag, 0));
  if (Math.abs(rest) >= 0.05) oorzaken.push({ label: 'Niet te plaatsen', bedrag: rest, uitleg: 'geen bekende oorzaak; kijk naar boekingen met een ongewone soort of rekening' });

  const letOp = [];
  if (Math.abs(kruisSom) >= 1) letOp.push(`Op kruisposten en andere balansrekeningen staat per saldo ${fmt(kruisSom)}. Een kruispost hoort op nul uit te komen; een lening of spaarrekening staat nog niet apart op deze balans.`);
  const groot = oorzaken.filter(o => Math.abs(o.bedrag) >= 1);
  const klopt = Math.abs(verschil) < 1;
  return { regels, verwacht, verschil, klopt, oorzaken: klopt ? (groot.length > 1 ? groot : []) : oorzaken, letOp };
}

// ─── Echt banksaldo ────────────────────────────────────────────────────────

/** Bewaart het saldo van het afschrift bij de instellingen (zelfde plek als de handmatige eindvoorraad). null = wissen. */
export function zetBankControle(jaar, waarde) {
  const kopie = { ...(BTW_INSTELLINGEN.bankControle || {}) };
  if (waarde) kopie[String(jaar)] = waarde; else delete kopie[String(jaar)];
  saveBtwInstellingen({ bankControle: kopie });
}

/** Vergelijkt het ingevulde afschriftsaldo met het saldo uit de boekingen op dezelfde dag. */
export function bankControle(jaar, eind) {
  const v = BTW_INSTELLINGEN?.bankControle?.[String(jaar)];
  if (!v || !Number.isFinite(Number(v.saldo)) || !v.datum) return { ingevuld: false, datum: eind, tips: [] };
  const echt = r2(v.saldo), berekend = r2(banksaldoTot(v.datum)), verschil = r2(echt - berekend), klopt = Math.abs(verschil) < 0.005;
  const tips = [];
  if (!klopt) {
    const tx = txVanJaar(jaar).filter(t => String(t.rek) === HOOFDREKENING && t.datum <= v.datum);
    const naam = t => `${nl(t.datum)} ${t.naam || t.omschr || ''} ${fmt(num(t.bedrag))}`;
    tips.push(verschil > 0 ? 'Er staat meer bij Revolut dan in de app: er mist een ontvangst, of een uitgave staat dubbel.'
      : 'Er staat minder bij Revolut dan in de app: er mist een uitgave (ook kosten van Revolut zelf), of een ontvangst staat dubbel.');
    const zelfde = tx.filter(t => Math.abs(saldoDelta({ ...t, bedrag: num(t.bedrag) }) + verschil) < 0.005).slice(0, 3);
    if (zelfde.length) tips.push(`Precies dit bedrag staat in de app, misschien dubbel of niet van Revolut: ${zelfde.map(naam).join(' · ')}.`);
    const half = tx.filter(t => Math.abs(2 * saldoDelta({ ...t, bedrag: num(t.bedrag) }) + verschil) < 0.005).slice(0, 3);
    if (half.length) tips.push(`Of deze boeking staat verkeerd om (bij in plaats van af): ${half.map(naam).join(' · ')}.`);
    const prive = tx.filter(isPriveBetaaldeKost);
    if (prive.length) tips.push(`${prive.length} privé betaalde kosten (${fmt(prive.reduce((s, t) => s + num(t.bedrag), 0))}) staan in het bankdagboek als ontvangst. Liepen die niet via Revolut, zet ze dan in het creditcard-dagboek.`);
  }
  return { ingevuld: true, datum: v.datum, echt, berekend, verschil, klopt, tips };
}

/**
 * Eigen geld in de zaak, per jaar en totaal: privé gestort + privé betaalde zakelijke kosten − privé opgenomen.
 * Privé betaalde kosten staan in de bank ook als privé-storting; die tellen hier alleen bij "privé betaald",
 * dus nooit dubbel. Uitgaven uit een creditcard-dagboek (je privékaart) tellen ook als privé betaald.
 * Privé-boekingen ín een creditcard-dagboek raken de zaak niet en tellen niet mee.
 */
export function eigenGeld(boekingen) {
  const per = new Map();
  for (const t of boekingen || []) {
    const jaar = String(t.datum || '').slice(0, 4);
    const b = num(t.bedrag);
    if (!/^\d{4}$/.test(jaar) || !b) continue;
    const j = per.get(jaar) || { jaar, gestort: 0, betaald: 0, opgenomen: 0 };
    if (isPriveBetaaldeKost(t)) j.betaald += b;
    else if (t.type === 'prive_storting') { if (!isCreditcard(t.rek)) j.gestort += b; }
    else if (t.type === 'prive_opname') { if (!isCreditcard(t.rek)) j.opgenomen += b; }
    else if (isCreditcard(t.rek) && Number(gbCode(t.gb)) >= 4000 && !isOmzet(t.gb)) {
      if (isUitgave(t)) j.betaald += b; else if (isInkomst(t)) j.betaald -= b;
    } else continue;
    per.set(jaar, j);
  }
  const jaren = [...per.values()].sort((a, b) => a.jaar.localeCompare(b.jaar))
    .map(j => ({ jaar: j.jaar, gestort: r2(j.gestort), betaald: r2(j.betaald), opgenomen: r2(j.opgenomen), saldo: r2(j.gestort + j.betaald - j.opgenomen) }));
  const som = k => r2(jaren.reduce((s, j) => s + j[k], 0));
  return { jaren, totaal: { gestort: som('gestort'), betaald: som('betaald'), opgenomen: som('opgenomen'), saldo: som('saldo') } };
}
