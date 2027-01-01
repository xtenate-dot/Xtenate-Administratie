// hardlopers.js — hardlopers, winkeldochters en besteladvies per artikel.
// Alleen lezen: dit past geen voorraad, boeking of aangifte aan en slaat niets op.
//
// Verkopen met een datum komen uit (zonder dubbeltelling):
//  1. Bol-bestellingen via de EAN-koppeling (orderdatum), van alle Bol-accounts, min geaccepteerde retouren;
//  2. verkoopregels per artikel (artikelregels). Regels die uit Bol-bestellingen zijn opgehaald
//     (bolId) tellen niet mee, handmatige Bol-regels alleen als het artikel geen Bol-bestellingen heeft;
//  3. alleen als 1 en 2 niets hebben: het voorraadlogboek (reden Verkoop, zonder Bol), als schatting.
// Verkopen zonder datum (alleen jaartotalen, bijv. webshop of veiling) kunnen niet in de snelheid
// worden meegenomen; per artikel tonen we hoeveel stuks dit jaar zonder datum zijn vastgelegd.

import { state } from './storage.js?v=20270101c';
import { esc, fmt } from './helpers.js?v=20270101c';
import { lopendJaar } from './jaren.js?v=20270101c';
import { leesBestellingen, leesRetouren } from './bol.js?v=20270101c';
import { leesMarge, BOL_BTW } from './marge.js?v=20270101c';
import { pakketInstellingen, keuzeVoor, EIGEN_BEDRAG } from './pakket.js?v=20270101c';
import { bankPrijzenNu, inkoopprijsVan } from './voorraadwaarde.js?v=20270101c';
import { eansVan } from './bolartikelen.js?v=20270101c';
import { heleLog } from './voorraadlog.js?v=20270101c';

export const HARDLOPER_MIN_STUKS = 3;
export const HARDLOPER_TOP = 0.2;
export const WINKELDOCHTER_DAGEN = 90;

/** Test-haak: levert bestellingen aan zonder Supabase. */
export const hardloperTestHaak = { bestellingen: undefined, retouren: undefined };

export const PRIJS_DAGEN = 90;   // verkoopprijs en commissie: gemiddelde van de orders uit deze periode

const instelling = { venster: 60, levertijd: 30, dekking: 30 };
export const hardloperInstelling = () => ({ ...instelling });

const dag = s => {
  const m = String(s || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null;
};
const vandaagStr = () => new Date().toISOString().slice(0, 10);
const getal = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/**
 * De analyse. Geeft per artikel de cijfers en de kwalificaties terug.
 * opties: { covers, bestellingen, retouren, verkopen, inkopen, log, vandaag, venster, levertijd, dekking }
 */
export function verkoopAnalyse(opties = {}) {
  const covers = opties.covers || state.COVERS || [];
  const bestellingen = opties.bestellingen || [];
  const verkopen = opties.verkopen || state.ARTIKELREGELS?.verkopen || [];
  const inkopen = opties.inkopen || state.ARTIKELREGELS?.inkopen || [];
  const log = opties.log || [];
  const vandaag = dag(opties.vandaag || vandaagStr());
  const venster = opties.venster || instelling.venster;
  const levertijd = opties.levertijd ?? instelling.levertijd;
  const dekking = opties.dekking ?? instelling.dekking;
  const jaar = String((opties.vandaag || vandaagStr()).slice(0, 4));

  const perEan = new Map();
  for (const c of covers) for (const e of eansVan(c)) perEan.set(e, c);

  const events = new Map();   // artikelId -> [{ dag, n, bron }]
  const heeftBol = new Set();
  const voeg = (id, d, n, bron, bruto = n) => {
    if (d == null || !(bruto > 0)) return;
    const k = String(id);
    if (!events.has(k)) events.set(k, []);
    events.get(k).push({ dag: d, n, bruto, bron });
  };
  // Geaccepteerde retouren per orderregel: die stuks zijn niet echt verkocht.
  const terug = new Map();
  for (const r of opties.retouren || []) {
    const k = `${r.account || '1'}|${r.order_id}|${String(r.ean || '').trim()}`;
    terug.set(k, (terug.get(k) || 0) + getal(r.geaccepteerd));
  }
  let oudsteBol = null, oudsteRegel = null;
  for (const o of bestellingen) {
    const d = dag(o.datum || o.besteld);
    if (d != null && (oudsteBol == null || d < oudsteBol)) oudsteBol = d;
    for (const it of o.items || []) {
      const c = perEan.get(String(it.ean || '').trim());
      if (!c) continue;
      heeftBol.add(String(c.id));
      const bruto = Math.max(0, getal(it.aantal) - getal(it.geannuleerd));
      const k = `${o.account || '1'}|${o.order_id}|${String(it.ean || '').trim()}`;
      const retour = Math.min(bruto, terug.get(k) || 0);
      if (retour) terug.set(k, terug.get(k) - retour);
      voeg(c.id, d, bruto - retour, 'bol', bruto);
    }
  }
  for (const r of verkopen) {
    const d = dag(r.datum);
    if (d != null && (oudsteRegel == null || d < oudsteRegel)) oudsteRegel = d;
    if (r.bolId) continue;
    if (r.kanaal === 'Bol.com' && heeftBol.has(String(r.artikelId))) continue;
    voeg(r.artikelId, d, getal(r.aantal), 'regel');
  }
  const logPer = new Map();
  for (const l of log) {
    if (l.reden !== 'Verkoop' || l.bron === 'bol') continue;
    const n = getal(l.van) - getal(l.naar);
    if (l.van == null || l.naar == null || !(n > 0)) continue;
    const k = String(l.artikelId);
    if (!logPer.has(k)) logPer.set(k, []);
    logPer.get(k).push({ dag: dag(l.datum), n, bruto: n, bron: 'log' });
  }
  const oudsteDagen = [oudsteBol, oudsteRegel].filter(x => x != null);
  const historieDagen = oudsteDagen.length ? Math.round(vandaag - Math.min(...oudsteDagen)) : 0;

  const rijen = [];
  for (const c of covers) {
    if (c.handelsvoorraad === false) continue;
    const k = String(c.id);
    let ev = events.get(k) || [];
    let schatting = false;
    if (!ev.length && logPer.has(k)) { ev = logPer.get(k).filter(e => e.dag != null); schatting = ev.length > 0; }
    const voorraad = Math.max(0, getal(c.voorraad));
    const stuks = ev.filter(e => vandaag - e.dag >= 0 && vandaag - e.dag < venster).reduce((s, e) => s + e.n, 0);
    const perDag = stuks / venster;
    const echt = ev.filter(e => e.n > 0);
    const laatste = echt.length ? Math.max(...echt.map(e => e.dag)) : null;
    const dagenGeleden = laatste != null ? Math.round(vandaag - laatste) : null;
    const gedateerdJaar = ev.filter(e => String(new Date(e.dag * 86400000).toISOString()).startsWith(jaar)).reduce((s, e) => s + e.bruto, 0);
    const jaarVerkocht = getal(c.jaren?.[jaar]?.verkocht);
    const zonderDatum = Math.max(0, jaarVerkocht - gedateerdJaar);
    const laatsteInkoop = inkopen.filter(r => String(r.artikelId) === k).map(r => dag(r.datum)).filter(x => x != null);
    const recentIngekocht = laatsteInkoop.length > 0 && vandaag - Math.max(...laatsteInkoop) < WINKELDOCHTER_DAGEN;
    rijen.push({
      id: c.id, artikel: c.artikel, voorraad, stuks, perDag, laatste: laatste != null ? new Date(laatste * 86400000).toISOString().slice(0, 10) : null,
      dagenGeleden, dagenVoorraad: perDag > 0 ? voorraad / perDag : null, zonderDatum, schatting, recentIngekocht,
      heeftDatumData: ev.length > 0, hardloper: false, winkeldochter: false, advies: null, aantal: 0, weinigData: stuks > 0 && stuks < HARDLOPER_MIN_STUKS
    });
  }

  // Hardloper: minstens HARDLOPER_MIN_STUKS en bij de snelste HARDLOPER_TOP van de verkopende artikelen.
  const verkopers = rijen.filter(r => r.stuks > 0).map(r => r.stuks).sort((a, b) => b - a);
  const grens = verkopers.length ? verkopers[Math.max(0, Math.ceil(verkopers.length * HARDLOPER_TOP) - 1)] : Infinity;
  const genoegHistorie = historieDagen >= WINKELDOCHTER_DAGEN;
  for (const r of rijen) {
    r.hardloper = r.stuks >= HARDLOPER_MIN_STUKS && r.stuks >= grens;
    r.winkeldochter = genoegHistorie && r.voorraad > 0 && !r.recentIngekocht && (r.dagenGeleden == null || r.dagenGeleden >= WINKELDOCHTER_DAGEN);
    if (r.perDag > 0) {
      if (r.dagenVoorraad <= levertijd) r.advies = 'nu';
      else if (r.dagenVoorraad <= levertijd + dekking) r.advies = 'binnenkort';
      if (r.advies) r.aantal = Math.max(0, Math.ceil(r.perDag * (levertijd + dekking)) - r.voorraad);
    }
  }
  return {
    rijen, venster, levertijd, dekking, historieDagen, genoegHistorie, grens: Number.isFinite(grens) ? grens : null,
    oudsteBol: oudsteBol != null ? new Date(oudsteBol * 86400000).toISOString().slice(0, 10) : null,
    bestellingen: bestellingen.length
  };
}

/**
 * Winst per stuk en de hoogste inkoopprijs waarbij je de minimumwinst nog haalt, voor artikelen met een
 * Bol-koppeling. Gerekend met één stuk per pakket (het ongunstigste geval) en de gemiddelde prijs en
 * commissie (× 1,21) van de orders uit de laatste 90 dagen. Zonder zulke orders: niet te berekenen.
 * opties: { covers, bestellingen, vandaag, inkoopVan(cover), kosten, instellingen }
 */
export function margeAnalyse(opties = {}) {
  const covers = opties.covers || state.COVERS || [];
  const vandaag = dag(opties.vandaag || vandaagStr());
  const inst = opties.instellingen || pakketInstellingen();
  const kosten = opties.kosten || leesMarge().kosten;
  const cijfers = new Map();   // ean -> { n, omzet, commissie }
  for (const o of opties.bestellingen || []) {
    const d = dag(o.datum || o.besteld);
    if (d == null || vandaag - d >= PRIJS_DAGEN || vandaag - d < 0) continue;
    for (const it of o.items || []) {
      const aantal = getal(it.aantal), n = Math.max(0, aantal - getal(it.geannuleerd));
      if (!n || !(getal(it.prijs) > 0) || !(getal(it.commissie) > 0) || String(it.methode || '').toUpperCase() === 'FBB') continue;
      const e = String(it.ean || '').trim();
      const x = cijfers.get(e) || { n: 0, omzet: 0, commissie: 0 };
      x.n += n; x.omzet += n * getal(it.prijs); x.commissie += getal(it.commissie) * (n / Math.max(1, aantal)) * BOL_BTW;
      cijfers.set(e, x);
    }
  }
  const r2 = n => Math.round(n * 100) / 100;
  return covers.filter(c => eansVan(c).length).map(c => {
    const t = eansVan(c).reduce((s, e) => { const x = cijfers.get(String(e)); if (x) { s.n += x.n; s.omzet += x.omzet; s.commissie += x.commissie; } return s; }, { n: 0, omzet: 0, commissie: 0 });
    const keuze = keuzeVoor(c.id, kosten, inst);
    const inkoop = opties.inkoopVan ? opties.inkoopVan(c) : null;
    const prijs = t.n ? r2(t.omzet / t.n) : null, commissie = t.n ? r2(t.commissie / t.n) : null;
    const voorInkoop = t.n ? r2(prijs - commissie - keuze.verzend - keuze.verpakking) : null;
    const winst = voorInkoop != null && inkoop > 0 ? r2(voorInkoop - inkoop) : null;
    const maxInkoop = voorInkoop != null && inst.minWinst != null ? r2(voorInkoop - inst.minWinst) : null;
    // Te weinig marge: ook met de huidige inkoopprijs haal je de minimumwinst niet (of het kan nooit uit).
    const teLaag = maxInkoop != null && (maxInkoop <= 0 || (inkoop > 0 && inkoop > maxInkoop));
    return { id: c.id, artikel: c.artikel, stuks: t.n, prijs, commissie, keuze, inkoop: inkoop > 0 ? r2(inkoop) : null, winst, maxInkoop, teLaag };
  });
}

// ─── Pagina ────────────────────────────────────────────────────────────────

let gelezen = null, gelezenRetouren = null;   // laatst gelezen gegevens (voor opnieuw tekenen bij een instelling)

export function hardloperZet(veld, waarde) {
  const n = Math.round(Number(waarde));
  if (!['venster', 'levertijd', 'dekking'].includes(veld) || !Number.isFinite(n)) return;
  if (veld === 'venster') instelling.venster = [30, 60, 90].includes(n) ? n : 60;
  else instelling[veld] = Math.min(365, Math.max(0, n));
  tekenHardlopers();
}

const d1 = n => (Math.round(n * 10) / 10).toLocaleString('nl-NL');
const datumNl = s => s ? s.split('-').reverse().join('-') : '—';

function tekenHardlopers() {
  const doel = document.getElementById('hardlopers-inhoud');
  if (!doel) return;
  const a = verkoopAnalyse({ bestellingen: gelezen || [], retouren: gelezenRetouren || [], log: heleLog(5000) });
  const bankPr = bankPrijzenNu(), jaarNu = String(lopendJaar()), inst = pakketInstellingen(), kosten = leesMarge().kosten;
  const marges = margeAnalyse({ bestellingen: gelezen || [], instellingen: inst, kosten, inkoopVan: c => inkoopprijsVan(c, bankPr, jaarNu) });
  const margePer = new Map(marges.map(m => [String(m.id), m]));
  const { rijen } = a;
  const opNaam = (x, y) => String(x.artikel).localeCompare(String(y.artikel), 'nl');
  const adviezen = rijen.filter(r => r.advies).sort((x, y) => (x.dagenVoorraad - y.dagenVoorraad) || opNaam(x, y));
  const hard = rijen.filter(r => r.hardloper).sort((x, y) => y.stuks - x.stuks || opNaam(x, y));
  const dochters = rijen.filter(r => r.winkeldochter).sort((x, y) => (y.dagenGeleden ?? 1e9) - (x.dagenGeleden ?? 1e9) || opNaam(x, y));
  const zonderData = rijen.filter(r => !r.heeftDatumData && r.voorraad > 0).length;
  const tabel = (kop, regels, leeg) => regels.length
    ? `<div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact"><thead><tr>${kop.map((k, i) => `<th${i ? ' style="text-align:right"' : ''}>${k}</th>`).join('')}</tr></thead><tbody>${regels.join('')}</tbody></table></div></div>`
    : `<p class="muted" style="font-size:14px;margin-bottom:var(--spacing-4)">${leeg}</p>`;
  const naamCel = r => `<td><b>${esc(r.artikel)}</b>${r.schatting ? '<div class="muted" style="font-size:12px">schatting uit voorraadlogboek</div>' : ''}${r.zonderDatum ? `<div class="muted" style="font-size:12px">${r.zonderDatum} stuks dit jaar zonder datum vastgelegd</div>` : ''}</td>`;
  const num = v => `<td style="text-align:right">${v}</td>`;
  const bedrag = x => x == null ? '<span class="muted">—</span>' : fmt(x);
  const winstPerStuk = r => bedrag(margePer.get(String(r.id))?.winst);
  const bulk = r => { const m = margePer.get(String(r.id)); return r.hardloper && m?.maxInkoop != null && m.winst != null && !m.teLaag ? '<div><span class="badge badge-green">geschikt voor bulk</span></div>' : m?.teLaag ? '<div><span class="badge badge-red">te weinig marge</span></div>' : ''; };
  const advRij = r => `<tr>${naamCel(r).replace('</td>', bulk(r) + '</td>')}${num(r.voorraad)}${num(d1(r.perDag * 7) + ' / wk')}${num(Math.round(r.dagenVoorraad) + ' dgn')}${num(`<b>${r.advies === 'nu' ? 'Nu bestellen' : 'Binnenkort'}</b>`)}${num(r.aantal ? `<b>${r.aantal}</b>` : '—')}${num(winstPerStuk(r))}${num(bedrag(margePer.get(String(r.id))?.maxInkoop))}</tr>`;
  const hardRij = r => `<tr>${naamCel(r).replace('</td>', bulk(r) + '</td>')}${num(r.stuks)}${num(d1(r.perDag * 7) + ' / wk')}${num(r.voorraad)}${num(r.dagenVoorraad != null ? Math.round(r.dagenVoorraad) + ' dgn' : '—')}${num(winstPerStuk(r))}</tr>`;
  const dochterRij = r => `<tr>${naamCel(r)}${num(r.voorraad)}${num(r.laatste ? datumNl(r.laatste) + ` (${r.dagenGeleden} dgn)` : 'geen verkoop met datum')}</tr>`;
  const veld = (naam, label, w) => `<label style="display:flex;flex-direction:column;gap:2px;font-size:13px">${label}<input type="number" min="0" max="365" value="${w}" style="width:90px" onchange="hardloperZet('${naam}',this.value)"></label>`;
  doel.innerHTML = `
    <div class="card" style="margin-bottom:var(--spacing-4);padding:var(--spacing-3) var(--spacing-4)">
      <div style="display:flex;gap:16px;align-items:flex-end;flex-wrap:wrap">
        <label style="display:flex;flex-direction:column;gap:2px;font-size:13px">Verkoopperiode
          <select onchange="hardloperZet('venster',this.value)">${[30, 60, 90].map(v => `<option value="${v}"${v === a.venster ? ' selected' : ''}>${v} dagen</option>`).join('')}</select></label>
        ${veld('levertijd', 'Levertijd (dagen)', a.levertijd)}
        ${veld('dekking', 'Extra voorraad erbij (dagen)', a.dekking)}
      </div>
      <p class="muted" style="font-size:13px;margin:10px 0 0">Alleen een overzicht: er wordt niets in je voorraad of boekhouding aangepast. De levertijd en extra dagen worden niet bewaard; ze gelden alleen voor dit scherm.
      Gerekend wordt met verkopen <b>met datum</b>: Bol-bestellingen (via de EAN-koppeling) en je verkoopregels per artikel.
      ${a.oudsteBol ? `Opgeslagen Bol-bestellingen lopen vanaf ${esc(datumNl(a.oudsteBol))} (${a.bestellingen} orders).` : 'Er zijn geen opgeslagen Bol-bestellingen gelezen.'}
      Verkopen via webshop, veiling of Marktplaats zonder datum tellen niet mee in de snelheid.</p>
      ${zonderData ? `<p class="muted" style="font-size:13px;margin:6px 0 0">${zonderData} artikel${zonderData === 1 ? '' : 'en'} met voorraad ${zonderData === 1 ? 'heeft' : 'hebben'} geen verkoop met datum; daarover valt niets te zeggen.</p>` : ''}
      ${a.genoegHistorie ? '' : `<p style="font-size:13px;margin:6px 0 0"><b>Winkeldochters worden nog niet getoond</b>: de verkoopgeschiedenis loopt ${a.historieDagen} dagen terug en daar zijn minstens ${WINKELDOCHTER_DAGEN} voor nodig.</p>`}
    </div>
    <div class="section-head"><div class="section-titel">Besteladvies</div></div>
    <p class="muted" style="font-size:13px">"Nu bestellen": de voorraad is op volgens het tempo van de laatste ${a.venster} dagen voordat een nieuwe levering er kan zijn (${a.levertijd} dagen). "Binnenkort": binnen ${a.levertijd + a.dekking} dagen op. Het aantal is genoeg voor levertijd plus ${a.dekking} dagen. Bij artikelen met weinig verkopen is dit een grove schatting.</p>
    ${tabel(['Artikel', 'Voorraad', 'Tempo', 'Voorraad reikt', 'Advies', 'Aantal', 'Winst / stuk', 'Max. inkoop'], adviezen.map(advRij), 'Geen artikel dat nu of binnenkort besteld moet worden.')}
    <div class="section-head"><div class="section-titel">Hardlopers</div></div>
    <p class="muted" style="font-size:13px">Minstens ${HARDLOPER_MIN_STUKS} stuks in ${a.venster} dagen en bij de snelste ${Math.round(HARDLOPER_TOP * 100)}% van je verkopende artikelen${a.grens ? ` (vanaf ${a.grens} stuks)` : ''}.</p>
    ${tabel(['Artikel', `Verkocht (${a.venster} dgn)`, 'Tempo', 'Voorraad', 'Voorraad reikt', 'Winst / stuk'], hard.map(hardRij), 'Nog geen hardlopers in deze periode.')}
    ${margeBlok(marges, inst, kosten)}
    <div class="section-head"><div class="section-titel">Winkeldochters</div></div>
    <p class="muted" style="font-size:13px">Voorraad aanwezig, maar ${WINKELDOCHTER_DAGEN} dagen of langer geen verkoop met datum, en niet recent ingekocht. Mogelijk wel verkocht zonder datum: zie de opmerking bij het artikel.</p>
    ${a.genoegHistorie ? tabel(['Artikel', 'Voorraad', 'Laatste verkoop'], dochters.map(dochterRij), 'Geen winkeldochters gevonden.') : ''}`;
}

function margeBlok(marges, inst, kosten) {
  const opties = (lijst, gekozen, leeg) => `${leeg ? `<option value="">${esc(leeg)}</option>` : ''}${lijst.map(([w, t]) => `<option value="${esc(w)}"${w === gekozen ? ' selected' : ''}>${esc(t)}</option>`).join('')}`;
  const methoden = kosten.verzending.map(v => [v.naam, `${v.naam} (${fmt(Number(v.nl) || 0)})`]);
  const verpakkingen = kosten.verpakking.map(v => [v.naam, v.naam]);
  const st = inst.standaard;
  const veld = (label, html) => `<label style="display:flex;flex-direction:column;gap:2px;font-size:13px">${label}${html}</label>`;
  const stdKeuze = keuzeVoor(null, kosten, inst);
  const bedrag = x => x == null ? '<span class="muted">—</span>' : fmt(x);
  const rijen = [...marges].sort((x, y) => (y.teLaag - x.teLaag) || String(x.artikel).localeCompare(String(y.artikel), 'nl')).map(m => {
    const eigen = inst.artikel[String(m.id)] || {};
    const keuze = (veldnaam, lijst, naam) => `<select aria-label="${naam} van ${esc(m.artikel)}" style="width:132px;min-width:0;max-width:132px" onchange="pakketArtikel('${esc(String(m.id))}','${veldnaam}',this.value)">${opties(lijst, eigen[veldnaam] || '', 'standaard')}</select>`;
    return `<tr${m.teLaag ? ' style="background:var(--semantic-danger-bg, rgba(220,60,60,.10))"' : ''}><td><b>${esc(m.artikel)}</b>${m.teLaag ? '<div><span class="badge badge-red">te weinig marge</span></div>' : ''}</td>
      <td>${keuze('methode', methoden, 'Pakketmaat')}</td><td>${keuze('verpakking', verpakkingen, 'Verpakking')}</td>
      <td style="text-align:right">${m.prijs == null ? '<span class="muted">niet te berekenen</span>' : fmt(m.prijs)}</td>
      <td style="text-align:right">${bedrag(m.commissie)}</td><td style="text-align:right">${fmt(m.keuze.verzend + m.keuze.verpakking)}</td>
      <td style="text-align:right">${bedrag(m.inkoop)}</td><td style="text-align:right" class="${m.winst != null && m.winst < 0 ? 'neg' : ''}">${bedrag(m.winst)}</td>
      <td style="text-align:right"><b>${bedrag(m.maxInkoop)}</b></td></tr>`;
  }).join('');
  return `<div class="section-head" id="marge-blok"><div class="section-titel">Winst en hoogste inkoopprijs</div></div>
    <div class="card" style="margin-bottom:var(--spacing-3);padding:var(--spacing-3) var(--spacing-4)">
      <div style="display:flex;gap:16px;align-items:flex-end;flex-wrap:wrap">
        ${veld('Minimumwinst per stuk (€)', `<input type="text" inputmode="decimal" style="width:110px" value="${inst.minWinst != null ? esc(String(inst.minWinst).replace('.', ',')) : ''}" onchange="pakketMinWinst(this.value)">`)}
        ${veld('Standaard pakketmaat', `<select onchange="pakketStandaard('methode',this.value)">${opties(methoden, st.methode)}</select>`)}
        ${veld('Standaard verpakking', `<select onchange="pakketStandaard('verpakking',this.value)">${opties([...verpakkingen, [EIGEN_BEDRAG, 'Eigen bedrag…']], st.verpakking, 'nog kiezen')}</select>`)}
        ${st.verpakking === EIGEN_BEDRAG ? veld('Verpakking per pakket (€)', `<input type="text" inputmode="decimal" style="width:110px" value="${st.bedrag != null ? esc(String(st.bedrag).replace('.', ',')) : ''}" onchange="pakketStandaard('bedrag',this.value)">`) : ''}
      </div>
      ${stdKeuze.verpakkingBekend ? '' : '<p style="font-size:13px;margin:8px 0 0"><b>Nog geen standaard verpakking gekozen</b>: die telt nu als € 0, dus de winst is te hoog.</p>'}
      ${inst.minWinst == null ? '<p style="font-size:13px;margin:8px 0 0">Vul een minimumwinst in om de hoogste inkoopprijs te zien.</p>' : ''}
      <p class="muted" style="font-size:13px;margin:8px 0 0">Hoogste inkoopprijs = gemiddelde verkoopprijs (laatste ${PRIJS_DAGEN} dagen) − commissie × 1,21 − verzending − verpakking − minimumwinst, voor één stuk per pakket. Tarieven wijzig je (ook DHL) onder Marge › Vaste kosten. Deze instellingen worden bewaard; er wordt niets in je boekhouding aangepast.</p>
    </div>
    ${marges.length ? `<div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact"><thead><tr><th>Artikel</th><th>Pakketmaat</th><th>Verpakking</th><th style="text-align:right">Prijs</th><th style="text-align:right">Commissie</th><th style="text-align:right">Pakket</th><th style="text-align:right">Inkoop nu</th><th style="text-align:right">Winst / stuk</th><th style="text-align:right">Max. inkoop</th></tr></thead><tbody>${rijen}</tbody></table></div></div>`
      : '<p class="muted" style="font-size:14px;margin-bottom:var(--spacing-4)">Nog geen artikelen met een Bol-koppeling (EAN).</p>'}`;
}

export async function renderHardlopers() {
  const doel = document.getElementById('hardlopers-inhoud');
  if (!doel) return;
  doel.innerHTML = '<p class="muted">Laden…</p>';
  try { gelezen = hardloperTestHaak.bestellingen !== undefined ? hardloperTestHaak.bestellingen : await leesBestellingen(); }
  catch { gelezen = []; }
  gelezenRetouren = hardloperTestHaak.retouren !== undefined ? hardloperTestHaak.retouren : hardloperTestHaak.bestellingen !== undefined ? [] : await leesRetouren();
  tekenHardlopers();
}
