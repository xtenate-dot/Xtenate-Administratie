// kor.js — bewaking van de KOR-omzetgrens (kleineondernemersregeling).
//
// De grens is € 20.000 per kalenderjaar en gaat over wat je KLANTEN betalen, niet over wat je op de bank krijgt.
// Bol houdt commissie in vóór de uitbetaling; die commissie hoort dus wel bij de omzet. Daarom rekent deze
// meter met de bruto Bol-verkopen en staat hij los van de aangifte: de winst (box 1) verandert hier niet door.
//
// Bol, per maand de eerste bron die er is:
//   factuur       TURNOVER-regels van de Bol-factuur (creditregels = retouren)
//   bestellingen  nog niet gefactureerde bestellingen, min geaccepteerde retouren
//   bank          wat Bol uitbetaalde: te laag (na commissie), alleen als er niets beters is
// Andere kanalen: omzetrekeningen in de bank min terugbetalingen, plus HNVI-verkopen buiten de bank.
//
// Twee standen: `omzet` (na retouren, de hoofdstand) en `omzetVoor` (vóór retouren, de waarschuwing).
// Welke omzet precies meetelt (buitenland, bedrijfsmiddelen, retouren) bepaalt de Belastingdienst.

import { state } from './storage.js?v=20261224a';
import { esc, fmt, gbCode, isInkomst, isOmzet, isUitgave, MND_KORT } from './helpers.js?v=20261224a';
import { hnviLotenVanJaar, hnviOmzetBuitenBank } from './belasting.js?v=20261224a';
import { kanaalInstellingen } from './kanalen.js?v=20261224a';
import { leesBolFacturen } from './bol-facturen.js?v=20261224a';
import { leesBestellingen, leesRetouren } from './bol.js?v=20261224a';
import { txVanJaar, vandaagIso } from './jaren.js?v=20261224a';

export const KOR_GRENS = 20000;

const num = n => Number(n) || 0;
const r2 = n => Math.round(num(n) * 100) / 100;
const dagenInJaar = j => (j % 4 === 0 && (j % 100 !== 0 || j % 400 === 0)) ? 366 : 365;
const maandVan = d => String(d || '').slice(0, 7);

// ─── Rekenkern (zonder cloud, zonder scherm) ───────────────────────────────

/** Bruto verkopen op één factuur: vóór creditregels en erna. In de KOR telt het hele bedrag dat de klant betaalt. */
function factuurOmzet(f) {
  const t = (f.regels || []).filter(r => /TURNOVER/i.test(r.soort));
  if (!t.length) return { voor: num(f.omzet), na: num(f.omzet) };   // maandcijfer zonder regels
  let voor = 0, na = 0;
  for (const r of t) {
    const b = num(r.bedrag), bedrag = -(b + Math.sign(b) * Math.abs(num(r.btw)));   // negatief op de factuur = verkoop
    na += bedrag; if (bedrag > 0) voor += bedrag;
  }
  return { voor, na };
}

/**
 * Bol-omzet per maand van een jaar: { 'jjjj-mm': { voor, na, bron } }, zonder de maanden waarvan niets bekend is.
 */
export function bolBrutoPerMaand(jaar, { facturen = [], bestellingen = [], retouren = [] } = {}) {
  const j = String(jaar), uit = {};
  const tel = (m, voor, na, bron) => {
    if (!m.startsWith(j)) return;
    const x = uit[m] = uit[m] || { voor: 0, na: 0, bronnen: new Set() };
    x.voor += voor; x.na += na; x.bronnen.add(bron);
  };
  const acc = x => String(x.account || '1');
  const heeftFactuur = new Set(), laatste = {}, bestelnrs = new Set();
  for (const f of facturen) {
    const m = String(f.maand || ''); if (!m) continue;
    heeftFactuur.add(`${acc(f)}|${m}`);
    if (!(laatste[acc(f)] >= m)) laatste[acc(f)] = m;
    for (const r of f.regels || []) if (r.bestelnr) bestelnrs.add(String(r.bestelnr).trim());
    const o = factuurOmzet(f); tel(m, o.voor, o.na, 'factuur');
  }
  // Alleen als bestelnummers op factuur en in de bestellingen echt overeenkomen, kunnen we zien wat nog niet is gefactureerd.
  const herkend = {};
  for (const b of bestellingen) if (bestelnrs.has(String(b.order_id))) herkend[acc(b)] = true;
  const prijs = new Map();
  for (const b of bestellingen) {
    const a = acc(b), m = maandVan(b.datum);
    for (const i of b.items || []) prijs.set(`${a}|${b.order_id}|${i.ean}`, num(i.prijs));
    if (bestelnrs.has(String(b.order_id))) continue;   // staat al op een factuur
    if (heeftFactuur.has(`${a}|${m}`) && !(m === laatste[a] && herkend[a])) continue;
    const som = (b.items || []).reduce((s, i) => s + Math.max(0, num(i.aantal) - num(i.geannuleerd)) * num(i.prijs), 0);
    if (som) tel(m, som, som, 'bestellingen');
  }
  let retourZonderPrijs = 0;
  for (const r of retouren || []) {
    const n = num(r.geaccepteerd), a = acc(r), m = maandVan(r.datum);
    if (!n || !m.startsWith(j) || heeftFactuur.has(`${a}|${m}`)) continue;   // op de factuur is de retour al verwerkt
    const p = prijs.get(`${a}|${r.order_id}|${r.ean}`);
    if (p === undefined) { retourZonderPrijs += n; continue; }
    tel(m, 0, -n * p, 'bestellingen');
  }
  // Maanden waarin bestellingen zijn opgehaald maar niets is verkocht: echt nul, dus niet terugvallen op de bank.
  const datums = bestellingen.map(b => maandVan(b.datum)).filter(Boolean).sort();
  const opgehaald = bestellingen.map(b => String(b.opgehaald_op || '')).filter(Boolean).sort().pop() || '';
  if (datums.length) for (let i = 1; i <= 12; i++) {
    const m = `${j}-${String(i).padStart(2, '0')}`;
    if (!uit[m] && m >= datums[0] && m <= (maandVan(opgehaald) || datums[datums.length - 1])) tel(m, 0, 0, 'bestellingen');
  }
  return { maanden: uit, opgehaald, retourZonderPrijs };
}

/** De hele KOR-omzet van een jaar, met opbouw per maand en opmerkingen over wat ontbreekt. */
export function korOmzet(jaar, bron = {}) {
  const j = String(jaar), tx = txVanJaar(j), inst = kanaalInstellingen();
  const bol = bolBrutoPerMaand(j, { facturen: bron.facturen || [], bestellingen: bron.bestellingen || [], retouren: bron.retouren || [] });
  const rijen = Array.from({ length: 12 }, (_, i) => ({ maand: `${j}-${String(i + 1).padStart(2, '0')}`,
    bolVoor: 0, bolNa: 0, bron: '', bankBij: 0, bankNetto: 0, anderVoor: 0, anderNa: 0, hnvi: 0 }));
  const rij = d => rijen[Number(String(d).slice(5, 7)) - 1];
  let vreemd = 0;
  for (const t of tx) {
    if (!isOmzet(t.gb) || !(isInkomst(t) || isUitgave(t))) continue;
    const r = rij(t.datum); if (!r) continue;
    const b = num(t.bedrag), bij = isInkomst(t);
    const naamBol = /bol\.?com/i.test(`${t.naam || ''} ${t.omschr || ''}`), gbBol = inst.omzet[gbCode(t.gb)] === 'Bol.com';
    if (naamBol || gbBol) {
      if (bij) { r.bankBij += b; r.bankNetto += b; if (!naamBol) vreemd += b; } else r.bankNetto -= b;
    } else if (bij) { r.anderVoor += b; r.anderNa += b; } else r.anderNa -= b;
  }
  for (const l of hnviOmzetBuitenBank(hnviLotenVanJaar(j), tx).buitenBank || []) {
    const r = rij(l.verkoopDatum || l.datum); if (r) r.hnvi += num(l.verkoop);
  }
  for (const r of rijen) {
    const b = bol.maanden[r.maand];
    if (b) { r.bolVoor = b.voor; r.bolNa = b.na; r.bron = [...b.bronnen].join(' + '); }
    else if (r.bankBij || r.bankNetto) { r.bolVoor = r.bankBij; r.bolNa = r.bankNetto; r.bron = 'bank'; }
    r.voor = r2(r.bolVoor + r.anderVoor + r.hnvi); r.na = r2(r.bolNa + r.anderNa + r.hnvi);
    for (const k of ['bolVoor', 'bolNa', 'bankBij', 'bankNetto', 'anderVoor', 'anderNa', 'hnvi']) r[k] = r2(r[k]);
  }
  const som = k => r2(rijen.reduce((s, r) => s + r[k], 0));

  const noten = [];
  const uitBank = rijen.filter(r => r.bron === 'bank');
  if (uitBank.length) noten.push(`Geen Bol-factuur of bestellingen voor ${uitBank.map(r => MND_KORT[Number(r.maand.slice(5)) - 1]).join(', ')}: daar telt nu de bankuitbetaling (${fmt(uitBank.reduce((s, r) => s + r.bolNa, 0))}). Die is na aftrek van commissie, dus de echte omzet is waarschijnlijk hoger. Haal de Bol-facturen op.`);
  const fout = (bron.facturen || []).filter(f => String(f.maand || '').startsWith(j) && f.klopt === false).length;
  if (fout) noten.push(`Bij ${fout} Bol-factuur/facturen tellen de regels niet op tot het factuurtotaal. Haal ze opnieuw op.`);
  if (!uitBank.length && som('bankNetto') > som('bolNa') + 1) noten.push(`Bol betaalde dit jaar ${fmt(som('bankNetto'))} uit, meer dan de bruto verkopen hier (${fmt(som('bolNa'))}). Er ontbreken waarschijnlijk facturen of bestellingen, of de uitbetaling hoort bij verkopen van vorig jaar.`);
  if (vreemd > 0) noten.push(`${fmt(vreemd)} staat op je Bol-omzetrekening zonder "bol.com" in de naam. De meter ziet dit als Bol-uitbetaling en telt het niet apart mee. Is het een andere verkoop, zet de boeking dan op een andere omzetrekening.`);
  if (bol.retourZonderPrijs) noten.push(`${bol.retourZonderPrijs} geretourneerde stuks horen bij een onbekende bestelling en zijn niet afgetrokken.`);
  return { rijen, omzet: som('na'), omzetVoor: som('voor'), noten, opgehaald: bol.opgehaald,
    delen: { bolVoor: som('bolVoor'), bolNa: som('bolNa'), bankBol: som('bankNetto'), anderVoor: som('anderVoor'), anderNa: som('anderNa'), hnvi: som('hnvi') } };
}

// ─── Bol-gegevens laden (één keer, daarna uit het geheugen) ────────────────

/** Test-haak: { facturen, bestellingen, retouren } zonder Supabase. */
export const korTestHaak = { bron: undefined };
let bron = null, status = 'niet', geladenOp = 0, bezig = null;

/** Laadt de Bol-gegevens en ververst daarna alleen de KOR-kaarten op het scherm. */
export function laadKorBron(opnieuw = false) {
  if (bezig) return bezig;
  const oud = Date.now() - geladenOp;
  if (!opnieuw && (status === 'klaar' && oud < 300000 || status === 'fout' && oud < 60000)) return Promise.resolve();
  bezig = (async () => {
    try {
      let b = korTestHaak.bron;
      if (b === undefined) {
        const [facturen, bestellingen, retouren] = await Promise.all([leesBolFacturen(), leesBestellingen().catch(() => null), leesRetouren()]);
        b = facturen === null || bestellingen === null ? null : { facturen, bestellingen, retouren: retouren || [] };
      }
      if (b) {
        const ids = new Set((b.facturen || []).map(f => String(f.id)));
        const extra = Object.entries(state.BOL_MAAND || {}).filter(([id]) => !ids.has(String(id))).map(([id, m]) => ({ id, account: '1', maand: m.maand, omzet: m.omzet }));
        bron = { ...b, facturen: [...(b.facturen || []), ...extra] }; status = 'klaar';
      } else if (status !== 'klaar') status = 'fout';
    } catch { if (status !== 'klaar') status = 'fout'; }
    geladenOp = Date.now();
  })().finally(() => { bezig = null; ververs(); });
  return bezig;
}

const kaarten = {}, luisteraars = [];
/** Een kaart die zichzelf ververst zodra de Bol-gegevens binnen zijn. */
export function korKaartPlek(soort, jaar, teken) {
  kaarten[soort] = teken;
  return `<div style="display:contents" data-kor-kaart="${esc(soort)}" data-jaar="${esc(String(jaar))}">${teken(String(jaar))}</div>`;
}
export function bijKorVernieuwd(fn) { luisteraars.push(fn); }
function ververs() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('[data-kor-kaart]').forEach(p => { const t = kaarten[p.dataset.korKaart]; if (t) p.innerHTML = t(p.dataset.jaar); });
  luisteraars.forEach(fn => { try { fn(); } catch (e) { console.warn('KOR verversen mislukt:', e); } });
}

// ─── Status voor de schermen ───────────────────────────────────────────────

/** Omzet tot nu toe, ruimte tot de grens en een verwachting voor het hele jaar. */
export function korStatus(jaar) {
  laadKorBron();
  const o = korOmzet(jaar, bron || {});
  const { omzet, omzetVoor } = o;
  const nu = new Date(vandaagIso() + 'T12:00:00');
  const lopend = String(nu.getFullYear()) === String(jaar);
  const j = Number(jaar);
  let prognose = null;
  if (lopend) {
    const dag = Math.floor((nu - new Date(j, 0, 0)) / 86400000);
    if (dag >= 30) prognose = omzet / dag * dagenInJaar(j);
  }
  const noten = [...o.noten];
  if (lopend && status === 'klaar' && o.opgehaald && o.opgehaald.slice(0, 10) < vandaagIso()) noten.push(`Bol-bestellingen zijn het laatst opgehaald op ${o.opgehaald.slice(8, 10)}-${o.opgehaald.slice(5, 7)}-${o.opgehaald.slice(0, 4)}. Nieuwere verkopen tellen nog niet mee.`);
  const voorlopig = status === 'klaar' ? '' : status === 'fout'
    ? 'De Bol-gegevens konden niet worden geladen. Bol telt nu als bankuitbetaling, dus deze stand is te laag.'
    : 'De Bol-gegevens worden geladen…';
  const voorOver = omzetVoor > KOR_GRENS;
  return {
    ...o, noten, jaar, grens: KOR_GRENS, ruimte: r2(KOR_GRENS - omzet), pct: omzet / KOR_GRENS, prognose, voorlopig, voorOver,
    niveau: omzet > KOR_GRENS ? 'over' : voorOver || (prognose !== null && prognose > KOR_GRENS) || omzetVoor / KOR_GRENS >= 0.8 ? 'let-op' : 'ok'
  };
}

/** Eén regel met de stand vóór retouren en eventuele voorlopigheid; hoort onder elke KOR-stand. */
export function korExtraRegel(k) {
  const voor = `Vóór retouren, inclusief Bol-commissie: <b>${fmt(k.omzetVoor)}</b>`;
  return `<div style="font-size:13px;margin-top:6px${k.voorOver ? ';color:var(--semantic-danger-bright)' : ''}">${voor}${k.voorOver && k.omzet <= k.grens
    ? '. Dat is boven de grens: vraag je boekhouder of je je moet afmelden, want een latere retour maakt een overschrijding misschien niet ongedaan.' : ''}</div>
    ${k.voorlopig ? `<div style="font-size:13px;margin-top:4px;color:var(--semantic-warning-bright)">${esc(k.voorlopig)}</div>`
      : k.noten.length ? `<div style="font-size:13px;margin-top:4px;color:var(--semantic-warning-bright)">${k.noten.length} aandachtspunt${k.noten.length === 1 ? '' : 'en'} bij deze stand, zie de opbouw.</div>` : ''}`;
}

/** Uitklapbare opbouw per maand, zodat elk bedrag na te rekenen is. */
export function korOpbouw(k, open = false) {
  const c = n => `<td style="text-align:right;white-space:nowrap">${n ? fmt(n) : '—'}</td>`;
  const rijen = k.rijen.filter(r => r.voor || r.na || r.bron);
  const d = k.delen;
  return `<details${open ? ' open' : ''} style="margin-top:12px"><summary style="cursor:pointer;font-weight:600">Opbouw per maand</summary>
    ${k.noten.map(n => `<p style="font-size:13px;margin:8px 0;color:var(--semantic-warning-bright)">⚠ ${esc(n)}</p>`).join('')}
    <div class="table-wrap" style="margin-top:8px"><table class="tbl-compact"><thead><tr><th>Maand</th><th style="text-align:right">Bol bruto</th><th style="text-align:right">Bol-retouren</th><th>Bron Bol</th>
      <th style="text-align:right">Andere kanalen</th><th style="text-align:right">Veiling buiten bank</th><th style="text-align:right">Na retouren</th></tr></thead>
    <tbody>${rijen.map(r => `<tr><td>${MND_KORT[Number(r.maand.slice(5)) - 1]}</td>${c(r.bolVoor)}${c(r2(r.bolNa - r.bolVoor))}<td class="muted">${esc(r.bron || '—')}</td>${c(r.anderNa)}${c(r.hnvi)}<td style="text-align:right;white-space:nowrap"><b>${fmt(r.na)}</b></td></tr>`).join('')}
      <tr style="font-weight:700"><td>Totaal</td>${c(d.bolVoor)}${c(r2(d.bolNa - d.bolVoor))}<td></td>${c(d.anderNa)}${c(d.hnvi)}<td style="text-align:right;white-space:nowrap">${fmt(k.omzet)}</td></tr></tbody></table></div>
    <p class="muted" style="font-size:12.5px;margin:8px 0 0">Bol telt in de verkoop- of factuurmaand, niet bij de uitbetaling (op de bank kwam ${fmt(d.bankBol)} binnen). "Andere kanalen" is wat op de bank kwam, min terugbetalingen: houdt Mollie of Shopify kosten in vóór de uitbetaling, dan is die omzet iets hoger.
    Verkoop van bedrijfsmiddelen of omzet die in een ander land belast is, herkent de app niet. Je aangifte en winst rekenen los hiervan met de bank.</p></details>`;
}

if (typeof window !== 'undefined') window.korVernieuw = () => laadKorBron(true);
