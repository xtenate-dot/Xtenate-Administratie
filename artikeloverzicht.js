// artikeloverzicht.js — de hele kringloop per artikel: Ingekocht → Voorraad → Verkocht → Resultaat → Nog te verwachten.
// Alleen weergave: dit schrijft niets weg en past voorraad, boekingen of aangifte niet aan.
//
// Bol-verkopen komen uit de Bol-FACTUREN (definitieve omzet, commissie en kosten per bestelnummer en EAN).
// Orders die nog op geen enkele factuur staan, tellen als schatting mee (uit de order zelf).
// Verkopen via andere kanalen komen uit je verkoopregels per artikel (zonder dubbeltelling met Bol).
// Kosten van Bol worden incl. btw gerekend (die draag je zelf onder de KOR): bedrag + btw van de factuurregel,
// of × 1,21 als de factuurregel geen btw vermeldt (zoals in Marge).
// Retouren/crediteringen op de factuur staan als negatieve omzet en tellen als aftrek mee.

import { state } from './storage.js?v=20261231a';
import { esc, fmt, inkoopTotalen } from './helpers.js?v=20261231a';
import { lopendJaar } from './jaren.js?v=20261231a';
import { leesBestellingen } from './bol.js?v=20261231a';
import { orderPakket, pakketAandeel } from './pakket.js?v=20261231a';
import { leesBolFacturen } from './bol-facturen.js?v=20261231a';
import { eansVan } from './bolartikelen.js?v=20261231a';
import { inkopenVan, verkopenVan } from './artikelregels.js?v=20261231a';
import { bankPrijzenNu, inkoopprijsVan } from './voorraadwaarde.js?v=20261231a';
import { BOL_BTW } from './marge.js?v=20261231a';

/** Test-haak: levert facturen en bestellingen aan zonder Supabase. */
export const overzichtTestHaak = { facturen: undefined, bestellingen: undefined };

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/**
 * opties: { covers, facturen, bestellingen, verkopenVan, inkopenVan, bankPr, jaar ('2026' of 'alle') }
 * Geeft { rijen, nietToegewezen, totaal, dekking }.
 */
export function artikelOverzicht(opties = {}) {
  const covers = opties.covers || state.COVERS || [];
  const facturen = opties.facturen || [];
  const bestellingen = opties.bestellingen || [];
  const verkopenUit = opties.verkopenVan || verkopenVan;
  const inkopenUit = opties.inkopenVan || inkopenVan;
  const bankPr = opties.bankPr ?? null;
  const jaar = String(opties.jaar || lopendJaar());
  const inPeriode = datum => jaar === 'alle' || String(datum || '').startsWith(jaar);

  const perEan = new Map();
  for (const c of covers) for (const e of eansVan(c)) perEan.set(e, c);
  const heeftBolData = new Set();   // artikelen die in een factuur of order voorkomen
  const orderDatum = new Map();
  for (const o of bestellingen) orderDatum.set(String(o.order_id), String(o.datum || '').slice(0, 10));

  // Welke bestelnummers staan op een factuur, en welke artikelen hoorden daarbij (voor kosten zonder EAN).
  const gefactureerd = new Set();
  const turnoverPerBestelnr = new Map();   // bestelnr -> [{ c, omzet }]
  for (const f of facturen) for (const r of f.regels || []) {
    const bn = String(r.bestelnr || '').trim();
    if (bn) gefactureerd.add(bn);
    const c = perEan.get(String(r.ean || '').trim()) || null;
    if (c) heeftBolData.add(String(c.id));
    if (bn && /TURNOVER/i.test(r.soort)) {
      if (!turnoverPerBestelnr.has(bn)) turnoverPerBestelnr.set(bn, []);
      turnoverPerBestelnr.get(bn).push({ c, omzet: Math.abs(num(r.bedrag)) });
    }
  }
  for (const o of bestellingen) for (const it of o.items || []) {
    const c = perEan.get(String(it.ean || '').trim());
    if (c) heeftBolData.add(String(c.id));
  }

  const mk = () => ({ stuks: 0, retourStuks: 0, retourBedrag: 0, omzet: 0, commissie: 0, overig: 0, schattingOmzet: 0, regels: [] });
  const perArtikel = new Map();
  const nietToegewezen = mk();
  const emmer = c => c ? (perArtikel.get(String(c.id)) || perArtikel.set(String(c.id), mk()).get(String(c.id))) : nietToegewezen;
  const tel = (c, r) => {
    const e = emmer(c);
    e.stuks += r.stuks || 0; e.omzet += r.omzet || 0; e.commissie += r.commissie || 0; e.overig += r.overig || 0;
    if (r.retour) { e.retourStuks += Math.abs(r.stuks || 0); e.retourBedrag += Math.abs(r.omzet || 0); }
    if (r.bron === 'order') e.schattingOmzet += r.omzet || 0;
    e.regels.push(r);
  };

  // 1. Bol-facturen
  let factuurAantal = 0;
  const maanden = [];
  for (const f of facturen) {
    if (!inPeriode(f.maand)) continue;
    factuurAantal++; maanden.push(f.maand);
    for (const r of f.regels || []) {
      const bn = String(r.bestelnr || '').trim();
      const datum = orderDatum.get(bn) || f.tot || f.maand;
      const c = perEan.get(String(r.ean || '').trim()) || null;
      const basis = { bron: 'factuur', factuur: f.id, datum, bestelnr: bn, ean: String(r.ean || ''), soort: r.soort, kanaal: 'Bol.com', titel: r.titel || '' };
      if (/TURNOVER/i.test(r.soort)) {
        const omzet = -num(r.bedrag), teken = omzet >= 0 ? 1 : -1;
        tel(c, { ...basis, stuks: teken * Math.abs(num(r.aantal)), omzet, retour: omzet < 0 });
        continue;
      }
      let kosten = num(r.bedrag) + num(r.btw);
      if (num(r.btw) === 0 && /COMMISSION/i.test(r.soort)) kosten = num(r.bedrag) * BOL_BTW;
      const isCommissie = /COMMISSION/i.test(r.soort);
      const maak = kst => (isCommissie ? { commissie: kst } : { overig: kst });
      if (c) { tel(c, { ...basis, ...maak(kosten), retour: kosten < 0 }); continue; }
      // Zonder (gekoppelde) EAN: verdeel over de artikelen van dezelfde bestelling, naar omzet.
      const delen = !r.ean && bn ? (turnoverPerBestelnr.get(bn) || []) : [];
      const totaal = delen.reduce((s, d) => s + d.omzet, 0);
      if (delen.length && totaal > 0) {
        for (const d of delen) tel(d.c, { ...basis, ...maak(kosten * d.omzet / totaal), retour: kosten < 0, verdeeld: true });
      } else tel(null, { ...basis, ...maak(kosten), retour: kosten < 0 });
    }
  }

  // 2. Orders die nog op geen factuur staan: schatting uit de order.
  let nogNietGefactureerd = 0;
  for (const o of bestellingen) {
    if (gefactureerd.has(String(o.order_id)) || !inPeriode(o.datum)) continue;
    let aanwezig = false;
    for (const it of o.items || []) {
      const aantal = num(it.aantal), n = Math.max(0, aantal - num(it.geannuleerd));
      if (!n) continue;
      aanwezig = true;
      const c = perEan.get(String(it.ean || '').trim()) || null;
      tel(c, { bron: 'order', datum: String(o.datum).slice(0, 10), bestelnr: String(o.order_id), ean: String(it.ean || ''), soort: 'ORDER', kanaal: 'Bol.com', titel: it.titel || '',
        stuks: n, omzet: n * num(it.prijs), commissie: num(it.commissie) * (n / Math.max(1, aantal)) * BOL_BTW });
    }
    if (aanwezig) nogNietGefactureerd++;
  }

  // 3. Andere kanalen: je eigen verkoopregels (Bol-regels alleen als het artikel geen Bol-data heeft).
  for (const c of covers) {
    for (const v of verkopenUit(c.id)) {
      if (!inPeriode(v.datum) || v.bolId) continue;
      if (v.kanaal === 'Bol.com' && heeftBolData.has(String(c.id))) continue;
      const bedrag = Number(v.bedrag), aantal = num(v.aantal);
      tel(c, { bron: 'regel', datum: String(v.datum || ''), bestelnr: '', ean: '', soort: 'VERKOOPREGEL', kanaal: v.kanaal || 'Overig', titel: v.omschr || '',
        stuks: aantal, omzet: Number.isFinite(bedrag) ? bedrag : 0, commissie: num(v.kosten), retour: aantal < 0, bedragOntbreekt: !Number.isFinite(bedrag) });
    }
  }

  // 4. Verzending en verpakking: één pakket per Bol-order die je zelf verstuurt, verdeeld over de artikelen erin.
  // Orders die niet (meer) als bestelling zijn opgeslagen, worden uit de factuurregels samengesteld.
  const pakketOrders = new Map();   // bestelnr -> order
  const perId = new Map(bestellingen.map(o => [String(o.order_id), o]));
  // Op de factuur is een verkoop een negatief bedrag; een retour (positief) levert geen nieuw pakket op.
  const isVerkoop = r => /TURNOVER/i.test(r.soort) && num(r.bedrag) < 0;
  for (const f of facturen) {
    if (!inPeriode(f.maand)) continue;   // zelfde periode als de omzet hierboven
    for (const r of f.regels || []) {
      const bn = String(r.bestelnr || '').trim();
      if (!bn || !isVerkoop(r) || pakketOrders.has(bn)) continue;
      const items = (f.regels || []).filter(x => String(x.bestelnr || '').trim() === bn && isVerkoop(x))
        .map(x => ({ ean: String(x.ean || ''), aantal: Math.abs(num(x.aantal)) || 1, prijs: -num(x.bedrag) / (Math.abs(num(x.aantal)) || 1) }));
      pakketOrders.set(bn, perId.get(bn) || { order_id: bn, items });
    }
  }
  for (const o of bestellingen) if (!gefactureerd.has(String(o.order_id)) && inPeriode(o.datum)) pakketOrders.set(String(o.order_id), o);
  const pakketPer = new Map();
  let pakketNietToegewezen = 0;
  const artikelVanEan = e => perEan.get(e);
  for (const o of pakketOrders.values()) {
    let rest = orderPakket(o, artikelVanEan).totaal;
    const perArt = new Map();
    for (const it of o.items || []) { const c = perEan.get(String(it.ean || '').trim()); if (c) { if (!perArt.has(String(c.id))) perArt.set(String(c.id), new Set()); perArt.get(String(c.id)).add(String(it.ean).trim()); } }
    for (const [id, eans] of perArt) { const deel = pakketAandeel(o, [...eans], artikelVanEan); pakketPer.set(id, (pakketPer.get(id) || 0) + deel); rest -= deel; }
    pakketNietToegewezen += Math.max(0, rest);
  }

  const rijen = [];
  for (const c of covers) {
    const e = perArtikel.get(String(c.id)) || mk();
    const ink = inkoopTotalen(inkopenUit(c.id));
    const kost = inkoopprijsVan(c, bankPr, null);
    let inkoopStuks = ink.n, inkoopBedrag = ink.bedrag, geschat = false;
    if (!(ink.n > 0)) {
      const uitJaren = Object.values(c.jaren || {}).reduce((s, j) => s + num(j?.inkoop), 0);
      if (uitJaren > 0) { inkoopStuks = uitJaren; inkoopBedrag = kost != null ? uitJaren * kost : null; geschat = true; }
    }
    const voorraad = Math.max(0, num(c.voorraad));
    const netto = e.omzet - e.commissie - e.overig;
    const pakket = pakketPer.get(String(c.id)) || 0;
    const inkoopVerkocht = kost != null && e.stuks > 0 ? e.stuks * kost : null;
    const heeftVerkoop = e.regels.length > 0;
    const winst = heeftVerkoop && e.stuks > 0 && inkoopVerkocht != null ? netto - inkoopVerkocht - pakket : null;
    const nettoPerStuk = e.stuks > 0 ? (netto - pakket) / e.stuks : null;
    rijen.push({
      id: c.id, artikel: c.artikel, handelsvoorraad: c.handelsvoorraad,
      inkoopStuks, inkoopBedrag: inkoopBedrag != null ? r2(inkoopBedrag) : null, inkoopGeschat: geschat,
      voorraad, voorraadWaarde: kost != null ? r2(voorraad * kost) : null, kostprijs: kost,
      stuks: e.stuks, retourStuks: e.retourStuks, retourBedrag: r2(e.retourBedrag),
      omzet: r2(e.omzet), commissie: r2(e.commissie), overig: r2(e.overig), netto: r2(netto), pakket: r2(pakket),
      schatting: e.schattingOmzet > 0, inkoopVerkocht: inkoopVerkocht != null ? r2(inkoopVerkocht) : null,
      winst: winst != null ? r2(winst) : null, winstPerStuk: winst != null ? r2(winst / e.stuks) : null,
      nettoPerStuk: nettoPerStuk != null ? r2(nettoPerStuk) : null,
      verwacht: nettoPerStuk != null && voorraad > 0 ? r2(voorraad * nettoPerStuk) : null,
      regels: e.regels, heeftVerkoop
    });
  }
  const som = k => r2(rijen.reduce((s, r) => s + (r[k] || 0), 0));
  const nt = nietToegewezen;
  return {
    jaar, rijen, nietToegewezen: { stuks: nt.stuks, omzet: r2(nt.omzet), commissie: r2(nt.commissie), overig: r2(nt.overig), netto: r2(nt.omzet - nt.commissie - nt.overig), regels: nt.regels, pakket: r2(pakketNietToegewezen) },
    totaal: {
      inkoopBedrag: som('inkoopBedrag'), voorraadWaarde: som('voorraadWaarde'), voorraad: som('voorraad'), stuks: som('stuks'),
      omzet: som('omzet'), commissie: som('commissie'), overig: som('overig'), netto: som('netto'), pakket: som('pakket'), winst: som('winst'), verwacht: som('verwacht')
    },
    dekking: { facturen: factuurAantal, eersteMaand: maanden.sort()[0] || null, laatsteMaand: maanden.sort().slice(-1)[0] || null, nogNietGefactureerd, bestellingen: bestellingen.length }
  };
}

// ─── Pagina ────────────────────────────────────────────────────────────────

let gelezen = null, jaarKeuze = null, alleenVerkocht = false;

export function overzichtJaarZet(j) { jaarKeuze = String(j); teken(); }
export function overzichtFilterZet(b) { alleenVerkocht = !!b; teken(); }

const kleur = w => (w == null || w === 0 ? '' : w < 0 ? 'neg' : 'pos');
const g = v => (v == null ? '<span class="muted">—</span>' : fmt(v));

function teken() {
  const doel = document.getElementById('artikeloverzicht-inhoud');
  if (!doel || !gelezen) return;
  const huidig = String(lopendJaar());
  const jaar = jaarKeuze || huidig;
  const jaren = new Set([huidig]);
  for (const f of gelezen.facturen || []) if (f.maand) jaren.add(f.maand.slice(0, 4));
  for (const o of gelezen.bestellingen || []) if (o.datum) jaren.add(String(o.datum).slice(0, 4));
  const a = artikelOverzicht({ facturen: gelezen.facturen || [], bestellingen: gelezen.bestellingen || [], bankPr: bankPrijzenNu(), jaar });
  const rijen = a.rijen.filter(r => r.inkoopStuks > 0 || r.voorraad > 0 || r.heeftVerkoop)
    .filter(r => !alleenVerkocht || r.heeftVerkoop)
    .sort((x, y) => String(x.artikel).localeCompare(String(y.artikel), 'nl'));
  const t = a.totaal, nt = a.nietToegewezen, d = a.dekking;
  const rechts = x => `<td style="text-align:right;white-space:nowrap;padding-left:8px;padding-right:8px">${x}</td>`;
  const rij = r => `<tr>
    <td style="min-width:150px;max-width:200px"><b>${esc(r.artikel)}</b></td>
    ${rechts(r.inkoopStuks ? (r.inkoopGeschat ? '~' : '') + r.inkoopStuks : '—')}${rechts(r.inkoopBedrag != null ? (r.inkoopGeschat ? '~' : '') + fmt(r.inkoopBedrag) : '—')}
    ${rechts(r.voorraad)}${rechts(g(r.voorraadWaarde))}
    ${rechts(r.heeftVerkoop ? `${r.stuks}${r.retourStuks ? ` <span class="neg" title="Retour/creditering: ${r.retourStuks} stuks (${fmt(r.retourBedrag)}), al afgetrokken">(−${r.retourStuks} retour)</span>` : ''}` : '—')}
    ${rechts(r.heeftVerkoop ? fmt(r.omzet) + (r.schatting ? ' <span class="muted" title="Deels schatting uit orders die nog niet op een factuur staan">~</span>' : '') : '—')}
    ${rechts(r.heeftVerkoop ? fmt(r.commissie) : '—')}${rechts(r.heeftVerkoop ? fmt(r.overig) : '—')}${rechts(r.heeftVerkoop ? `<b>${fmt(r.netto)}</b>` : '—')}${rechts(r.pakket ? fmt(r.pakket) : '—')}
    ${rechts(r.winst != null ? `<span class="${kleur(r.winst)}"><b>${fmt(r.winst)}</b></span>` : (r.heeftVerkoop ? '<span class="muted" title="Inkoopprijs onbekend">—</span>' : '—'))}
    ${rechts(r.winstPerStuk != null ? `<span class="${kleur(r.winstPerStuk)}">${fmt(r.winstPerStuk)}</span>` : '—')}
    ${rechts(r.verwacht != null ? fmt(r.verwacht) : (r.voorraad > 0 && !r.heeftVerkoop ? '<span class="muted" title="Nog geen verkopen om op te baseren">geen verkopen</span>' : '—'))}
  </tr>`;
  const kopRij = `<tr><th></th><th colspan="2" style="text-align:center">Ingekocht (totaal)</th><th colspan="2" style="text-align:center">Voorraad nu</th><th colspan="6" style="text-align:center">Verkocht (${jaar === 'alle' ? 'alle jaren' : esc(jaar)})</th><th colspan="2" style="text-align:center">Resultaat</th><th style="text-align:center">Nog te verwachten</th></tr>
    <tr><th>Artikel</th><th style="text-align:right">Stuks</th><th style="text-align:right">Inkoop</th><th style="text-align:right">Stuks</th><th style="text-align:right">Waarde</th><th style="text-align:right">Stuks</th><th style="text-align:right">Omzet</th><th style="text-align:right" title="Commissie en platformkosten, incl. btw">Commissie</th><th style="text-align:right" title="Verzend- en overige kosten van Bol (incl. btw)">Overig</th><th style="text-align:right">Netto</th><th style="text-align:right" title="Verzending en verpakking die je zelf betaalt, één pakket per Bol-order">Pakket</th><th style="text-align:right" title="Netto opbrengst min inkoop van de verkochte stuks en min het pakket">Winst</th><th style="text-align:right">/ stuk</th><th style="text-align:right" title="Voorraad × gemiddelde netto opbrengst per verkocht stuk">Verwacht</th></tr>`;
  const ntRij = nt.regels.length ? `<tr><td colspan="5"><i>Niet aan een artikel toe te wijzen</i><div class="muted" style="font-size:12px">${nt.regels.length} factuur- of orderregels zonder gekoppelde EAN</div></td>${rechts(nt.stuks || '—')}${rechts(fmt(nt.omzet))}${rechts(fmt(nt.commissie))}${rechts(fmt(nt.overig))}${rechts(`<b>${fmt(nt.netto)}</b>`)}${rechts(nt.pakket ? fmt(nt.pakket) : '—')}<td colspan="3"></td></tr>` : '';
  doel.innerHTML = `
    <div class="card" style="margin-bottom:var(--spacing-4);padding:var(--spacing-3) var(--spacing-4)">
      <div style="display:flex;gap:16px;align-items:flex-end;flex-wrap:wrap">
        <label style="display:flex;flex-direction:column;gap:2px;font-size:13px">Verkocht in
          <select onchange="overzichtJaarZet(this.value)">${[...jaren].sort().reverse().map(j => `<option value="${j}"${j === jaar ? ' selected' : ''}>${j}</option>`).join('')}<option value="alle"${jaar === 'alle' ? ' selected' : ''}>Alle jaren</option></select></label>
        <label style="font-size:13px;display:flex;gap:6px;align-items:center;padding-bottom:4px"><input type="checkbox" ${alleenVerkocht ? 'checked' : ''} onchange="overzichtFilterZet(this.checked)"> Alleen artikelen met verkopen</label>
      </div>
      <p class="muted" style="font-size:13px;margin:10px 0 0">Alleen een overzicht: er wordt niets in je voorraad of boekhouding aangepast. <b>Ingekocht</b> en <b>Voorraad</b> gaan over alle tijd; <b>Verkocht</b> over de gekozen periode.
      Bol-verkopen komen uit de Bol-facturen (${d.facturen} in deze periode${d.eersteMaand ? `, ${esc(d.eersteMaand)} t/m ${esc(d.laatsteMaand)}` : ''}); commissie en kosten zijn incl. btw (die draag je zelf onder de KOR). Retouren en crediteringen op de factuur zijn al afgetrokken.
      ${d.nogNietGefactureerd ? `<b>${d.nogNietGefactureerd}</b> bestellingen staan nog op geen factuur: die tellen als schatting mee (<span class="muted">~</span>), met de commissie uit de order. ` : ''}
      Winst = netto opbrengst − inkoop van de verkochte stuks − verzending en verpakking (Pakket, één per Bol-order; instellen op Hardlopers). Verkoopregels van andere kanalen: vul die kosten bij de regel zelf in. "~" bij Ingekocht: geschat uit stuks × inkoopprijs omdat er geen inkoopregels zijn.</p>
    </div>
    <div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact tbl-krap" style="font-size:12.5px">
      <thead>${kopRij}</thead>
      <tbody>${rijen.map(rij).join('') || '<tr><td colspan="14" class="muted">Geen artikelen gevonden.</td></tr>'}${ntRij}
      <tr style="font-weight:700;border-top:2px solid var(--border-default)"><td>Totaal</td><td></td>${rechts(fmt(t.inkoopBedrag))}${rechts(t.voorraad)}${rechts(fmt(t.voorraadWaarde))}${rechts(t.stuks)}${rechts(fmt(t.omzet))}${rechts(fmt(t.commissie))}${rechts(fmt(t.overig))}${rechts(fmt(t.netto))}${rechts(fmt(t.pakket))}${rechts(`<span class="${kleur(t.winst)}">${fmt(t.winst)}</span>`)}<td></td>${rechts(fmt(t.verwacht))}</tr>
      </tbody></table></div></div>
    <p class="muted" style="font-size:13px">Het totaal hierboven is de som van de artikelen. De regel "Niet toe te wijzen" staat daar niet in; samen met de artikelen komt hij uit op de factuurtotalen.</p>`;
}

export async function renderArtikeloverzicht() {
  const doel = document.getElementById('artikeloverzicht-inhoud');
  if (!doel) return;
  doel.innerHTML = '<p class="muted">Laden…</p>';
  let facturen = [], bestellingen = [], factuurFout = false;
  if (overzichtTestHaak.facturen !== undefined) { facturen = overzichtTestHaak.facturen || []; bestellingen = overzichtTestHaak.bestellingen || []; }
  else {
    try { bestellingen = await leesBestellingen(); } catch { bestellingen = []; }
    try { const f = await leesBolFacturen(); if (f === null) factuurFout = true; else facturen = f; } catch { factuurFout = true; }
  }
  gelezen = { facturen, bestellingen };
  teken();
  if (factuurFout) doel.insertAdjacentHTML('afterbegin', '<p style="font-size:13px"><b>Let op:</b> de Bol-facturen konden niet worden gelezen; Bol-verkopen zijn nu alleen een schatting uit de bestellingen.</p>');
}
