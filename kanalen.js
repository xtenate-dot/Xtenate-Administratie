// Kanaal-vergelijker: omzet, platformkosten en wat er overblijft per verkoopkanaal, naast elkaar.
// Alleen een overzicht. Er wordt niets in boekingen, voorraad of aangifte aangepast; de enige
// opslag is welke omzetrekening en welke kostenregels bij welk kanaal horen.
//
// Bol.com: omzet en commissie komen uit de Bol-facturen (de bank toont alleen wat Bol na
// inhouding uitbetaalde). Andere kanalen: omzet uit de omzetrekeningen in de bank (kasstelsel),
// Veilingen ook uit verkochte HNVI-loten die nog niet in de bank staan. Platformkosten van andere
// kanalen zoek je met een naam (bijv. "Shopify" of "Mollie") in je kostenboekingen.
// "Na platformkosten" is vóór inkoop: de inkoopwaarde per kanaal staat nog niet in dit overzicht.

import { state, saveKanalen } from './storage.js?v=20261224a';
import { esc, fmt, gbCode, isOmzet, isInkomst, isUitgave } from './helpers.js?v=20261224a';
import { grootboekNamen } from './storage.js?v=20261224a';
import { lopendJaar, txVanJaar } from './jaren.js?v=20261224a';
import { isKostenpost, hnviLotenVanJaar, hnviOmzetBuitenBank } from './belasting.js?v=20261224a';
import { leesBolFacturen } from './bol-facturen.js?v=20261224a';

export const KANALEN = ['Bol.com', 'Eigen webshop', 'Veilingen', 'Marktplaats / Overig'];
export const STANDAARD_OMZETKANAAL = { '8000': 'Eigen webshop', '8010': 'Bol.com', '8020': 'Eigen webshop' };
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const nieuwId = () => `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** Test-haak: levert facturen aan zonder Supabase. */
export const kanaalTestHaak = { facturen: undefined };

/** De instellingen, aangevuld met de standaard (zonder iets op te slaan). */
export function kanaalInstellingen() {
  const k = state.KANALEN && typeof state.KANALEN === 'object' ? state.KANALEN : {};
  return { omzet: { ...STANDAARD_OMZETKANAAL, ...(k.omzet || {}) }, kosten: Array.isArray(k.kosten) ? k.kosten : [] };
}
const bewaarInstellingen = i => { state.KANALEN = { omzet: i.omzet, kosten: i.kosten }; saveKanalen(); window.hertekenHuidigePagina?.(); };

export function zetOmzetKanaal(gb, kanaal) {
  if (!KANALEN.includes(kanaal)) return;
  const i = kanaalInstellingen(); i.omzet[String(gb)] = kanaal; bewaarInstellingen(i);
}
export function voegKostenRegelToe(kanaal, zoek) {
  const z = String(zoek || '').trim();
  if (!z || !KANALEN.includes(kanaal)) return false;
  const i = kanaalInstellingen();
  if (i.kosten.some(r => r.kanaal === kanaal && r.zoek.toLowerCase() === z.toLowerCase())) return false;
  i.kosten.push({ id: nieuwId(), kanaal, zoek: z }); bewaarInstellingen(i); return true;
}
export function verwijderKostenRegel(id) {
  const i = kanaalInstellingen(); i.kosten = i.kosten.filter(r => r.id !== id); bewaarInstellingen(i);
}

/** Bol-facturen van een jaar, per maand opgeteld: { omzet, commissie, overig, maanden } of null zonder facturen. */
export function bolFactuurTotaal(facturen, jaar) {
  const lijst = (facturen || []).filter(f => String(f.maand || '').startsWith(String(jaar)));
  if (!lijst.length) return null;
  const som = k => r2(lijst.reduce((s, f) => s + (Number(f[k]) || 0), 0));
  return { omzet: som('omzet'), commissie: som('commissie'), overig: som('overig'), facturen: lijst.length, maanden: new Set(lijst.map(f => f.maand)).size };
}

/**
 * Het overzicht per kanaal voor een jaar. Geeft { rijen, totaal, aangifte, onbekendeKosten }.
 * rij: { kanaal, omzet, bron, bank, kosten, kostenDetail, na, kostenPct, aandeel, opmerking }.
 */
export function kanaalOverzicht(jaar, { facturen = null, tx = null, loten = null, instellingen = kanaalInstellingen() } = {}) {
  const belTX = tx || txVanJaar(jaar);
  const rijen = Object.fromEntries(KANALEN.map(k => [k, { kanaal: k, omzet: 0, bron: 'bank', bank: 0, kosten: 0, kostenDetail: [], opmerking: '' }]));

  // Bank: netto omzet (inkomsten min terugbetalingen) per omzetrekening, bij het gekozen kanaal.
  const perGb = {};
  for (const t of belTX) {
    if (!isOmzet(t.gb)) continue;
    const gb = gbCode(t.gb);
    const b = Number(t.bedrag) || 0;
    if (isInkomst(t)) perGb[gb] = (perGb[gb] || 0) + b; else if (isUitgave(t)) perGb[gb] = (perGb[gb] || 0) - b;
  }
  let aangifteBank = 0;
  for (const [gb, bedrag] of Object.entries(perGb)) {
    const kanaal = KANALEN.includes(instellingen.omzet[gb]) ? instellingen.omzet[gb] : 'Marktplaats / Overig';
    rijen[kanaal].bank += bedrag; rijen[kanaal].omzet += bedrag; aangifteBank += bedrag;
  }

  // Veilingen: verkochte HNVI-loten die nog niet als inkomst in de bank staan (zoals de aangifte).
  const lotenJaar = loten || hnviLotenVanJaar(String(jaar));
  const hnvi = hnviOmzetBuitenBank(lotenJaar, belTX).bedrag || 0;
  if (hnvi) { rijen['Veilingen'].omzet += hnvi; rijen['Veilingen'].opmerking = `Inclusief ${fmt(hnvi)} aan verkochte veilingkavels die nog niet in de bank staan.`; }
  const aangifte = aangifteBank + hnvi;

  // Bol.com: bruto omzet en commissie uit de facturen, als die er zijn.
  const bol = bolFactuurTotaal(facturen, jaar);
  const b = rijen['Bol.com'];
  if (bol) {
    b.bron = 'facturen'; b.omzet = bol.omzet; b.kosten = r2(bol.commissie + bol.overig);
    b.kostenDetail.push({ naam: 'Commissie volgens Bol-facturen', bedrag: bol.commissie });
    if (bol.overig) b.kostenDetail.push({ naam: 'Overige Bol-kosten (o.a. verzending)', bedrag: bol.overig });
    b.opmerking = `Uit ${bol.facturen} Bol-factuur/facturen (${bol.maanden} maand${bol.maanden === 1 ? '' : 'en'}), per factuurmaand. Op de bank kwam ${fmt(b.bank)} binnen.`;
  } else if (b.omzet || b.bank) {
    b.opmerking = 'Geen Bol-facturen van dit jaar: dit is het bedrag dat Bol uitbetaalde, dus na inhouding van de commissie. De commissie is onbekend.';
  }

  // Platformkosten van de kanalen via je kostenregels (op naam in naam of omschrijving van een uitgave).
  const gebruikt = new Set();
  const regels = instellingen.kosten.filter(r => r && r.zoek);
  for (const t of belTX) {
    if (!isKostenpost(t) || isOmzet(t.gb)) continue;
    const tekst = `${t.naam || ''} ${t.omschr || ''}`.toLowerCase();
    const r = regels.find(x => tekst.includes(String(x.zoek).toLowerCase()));
    if (!r || gebruikt.has(t.id) || !rijen[r.kanaal]) continue;
    gebruikt.add(t.id);
    const bedrag = Number(t.bedrag) || 0;
    const rij = rijen[r.kanaal];
    rij.kosten += bedrag;
    const d = rij.kostenDetail.find(x => x.naam === r.zoek);
    if (d) d.bedrag += bedrag; else rij.kostenDetail.push({ naam: r.zoek, bedrag });
  }

  const lijst = KANALEN.map(k => rijen[k]);
  for (const r of lijst) { r.omzet = r2(r.omzet); r.bank = r2(r.bank); r.kosten = r2(r.kosten); r.na = r2(r.omzet - r.kosten); r.kostenPct = r.omzet > 0 ? r.kosten / r.omzet : null; r.kostenDetail.forEach(d => { d.bedrag = r2(d.bedrag); }); }
  const totaal = { omzet: r2(lijst.reduce((s, r) => s + r.omzet, 0)), kosten: r2(lijst.reduce((s, r) => s + r.kosten, 0)) };
  totaal.na = r2(totaal.omzet - totaal.kosten);
  for (const r of lijst) r.aandeel = totaal.omzet > 0 ? r.omzet / totaal.omzet : null;
  const onbekendeKosten = lijst.filter(r => !r.kosten && r.omzet > 0 && !(r.kanaal === 'Bol.com' && r.bron === 'facturen')).map(r => r.kanaal);
  return { rijen: lijst, totaal, aangifte: r2(aangifte), onbekendeKosten };
}

// ─── Pagina ────────────────────────────────────────────────────────────────

let paginaJaar = null;
export function zetKanaalJaar(j) { paginaJaar = j; renderKanalen(); }
export function kanaalRegelToevoegen() {
  const k = document.getElementById('kn-kanaal')?.value, z = document.getElementById('kn-zoek')?.value;
  if (!voegKostenRegelToe(k, z)) alert('Vul een zoektekst in die nog niet bij dit kanaal staat.');
}
export { verwijderKostenRegel as kanaalRegelWeg, zetOmzetKanaal as kanaalOmzetZet };

const pct = x => x == null ? '—' : (x * 100).toLocaleString('nl-NL', { maximumFractionDigits: 1 }) + '%';

export async function renderKanalen() {
  const doel = document.getElementById('kanalen-inhoud');
  if (!doel) return;
  const jaar = paginaJaar || String(lopendJaar());
  const jaren = [...new Set([...[...(state.HIST_TX || []), ...(state.TX || [])].map(t => String(t.datum).slice(0, 4)), jaar])].filter(Boolean).sort().reverse();
  doel.innerHTML = '<p class="muted">Laden…</p>';
  let facturen = null;
  try {
    facturen = kanaalTestHaak.facturen !== undefined ? kanaalTestHaak.facturen : await leesBolFacturen();
    const extra = Object.entries(state.BOL_MAAND || {}).filter(([id]) => !(facturen || []).some(f => String(f.id) === String(id)))
      .map(([id, m]) => ({ id, account: '1', maand: m.maand, omzet: m.omzet, commissie: m.commissie, overig: m.overig }));
    if (extra.length) facturen = [...(facturen || []), ...extra];
  } catch { facturen = null; }
  const inst = kanaalInstellingen();
  const o = kanaalOverzicht(jaar, { facturen, instellingen: inst });
  const GB = grootboekNamen();
  const omzetGbs = ['8000', '8010', '8020'];
  const rij = r => `<tr><td><b>${esc(r.kanaal)}</b>${r.opmerking ? `<div class="muted" style="font-size:12px;max-width:340px">${esc(r.opmerking)}</div>` : ''}</td>
    <td style="text-align:right">${fmt(r.omzet)}${r.bron === 'facturen' ? '<div class="muted" style="font-size:12px">bruto</div>' : ''}</td>
    <td style="text-align:right">${r.kosten ? fmt(r.kosten) : '—'}${r.kostenDetail.length ? `<div class="muted" style="font-size:12px">${esc(r.kostenDetail.map(d => `${d.naam} ${fmt(d.bedrag)}`).join(' · '))}</div>` : ''}</td>
    <td style="text-align:right">${pct(r.kostenPct)}</td><td style="text-align:right"><b>${fmt(r.na)}</b></td><td style="text-align:right">${pct(r.aandeel)}</td></tr>`;
  const verschil = r2(o.totaal.omzet - o.aangifte);
  doel.innerHTML = `
    <div class="card" style="margin-bottom:var(--spacing-4);padding:var(--spacing-3) var(--spacing-4)">
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><b>Boekjaar</b>
        <select onchange="zetKanaalJaar(this.value)" aria-label="Jaar">${jaren.map(y => `<option${y === jaar ? ' selected' : ''}>${esc(y)}</option>`).join('')}</select></div>
      <p class="muted" style="font-size:13px;margin:8px 0 0">Alleen een overzicht: er wordt niets in je boekingen of aangifte aangepast. "Na platformkosten" is <b>vóór inkoop</b>. Bol.com telt bruto (excl. btw) uit de Bol-facturen; je bank toont alleen wat Bol uitbetaalde.</p></div>
    <div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact">
      <thead><tr><th>Kanaal</th><th style="text-align:right">Omzet</th><th style="text-align:right">Platformkosten</th><th style="text-align:right">Kosten %</th><th style="text-align:right">Na platformkosten</th><th style="text-align:right">Aandeel</th></tr></thead>
      <tbody>${o.rijen.map(rij).join('')}
        <tr style="font-weight:700"><td>Totaal</td><td style="text-align:right">${fmt(o.totaal.omzet)}</td><td style="text-align:right">${fmt(o.totaal.kosten)}</td><td style="text-align:right">${pct(o.totaal.omzet > 0 ? o.totaal.kosten / o.totaal.omzet : null)}</td><td style="text-align:right">${fmt(o.totaal.na)}</td><td></td></tr></tbody></table></div></div>
    <div class="card" style="margin-bottom:var(--spacing-4);padding:var(--spacing-3) var(--spacing-4);font-size:14px">
      <b>Vergelijking met je aangifte ${esc(jaar)}</b>
      <div style="margin-top:6px">Omzet volgens de bank (zoals de aangifte): <b>${fmt(o.aangifte)}</b>${o.totaal.omzet !== o.aangifte ? ` · bruto omzet volgens deze kanalen: <b>${fmt(o.totaal.omzet)}</b> (${verschil > 0 ? '+' : ''}${fmt(verschil)})` : ''}</div>
      <div class="muted" style="font-size:13px;margin-top:4px">Het verschil komt vooral door de commissie die Bol inhoudt vóór de uitbetaling. De KOR-meter (Home en BTW) telt Bol ook bruto en vult maanden zonder factuur aan met je bestellingen. Hij kan daarom hoger uitkomen dan dit overzicht.</div></div>
    ${o.onbekendeKosten.length ? `<p class="muted" style="font-size:13px">Nog geen platformkosten bekend bij: ${esc(o.onbekendeKosten.join(', '))}. Voeg hieronder een kostenregel toe (bijv. "Shopify" of "Mollie") om die kosten bij het juiste kanaal te zien.</p>` : ''}
    <div class="section-head"><div class="section-titel">Instellingen</div></div>
    <div class="card" style="padding:var(--spacing-3) var(--spacing-4)">
      <div style="font-weight:600;margin-bottom:6px">Welke omzetrekening hoort bij welk kanaal?</div>
      ${omzetGbs.map(gb => `<div style="display:flex;gap:10px;align-items:center;margin-bottom:6px"><span style="min-width:190px">${esc(gb)} ${esc(GB[gb] || '')}</span>
        <select onchange="kanaalOmzetZet('${gb}',this.value)" aria-label="Kanaal voor ${esc(gb)}">${KANALEN.map(k => `<option${inst.omzet[gb] === k ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select></div>`).join('')}
      <div style="font-weight:600;margin:14px 0 6px">Kostenregels: welke uitgaven zijn platformkosten van een kanaal?</div>
      ${inst.kosten.length ? `<table class="tbl-compact"><tbody>${inst.kosten.map(r => `<tr><td>${esc(r.kanaal)}</td><td>bevat "${esc(r.zoek)}"</td><td style="text-align:right"><button type="button" class="btn-details" onclick="kanaalRegelWeg('${esc(r.id)}')" aria-label="Verwijderen">×</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted" style="font-size:13px;margin:0 0 6px">Nog geen kostenregels.</p>'}
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
        <select id="kn-kanaal" aria-label="Kanaal">${KANALEN.map(k => `<option>${esc(k)}</option>`).join('')}</select>
        <input id="kn-zoek" placeholder="naam bevat… (bijv. Shopify)" style="min-width:200px">
        <button type="button" class="btn btn-sm" onclick="kanaalRegelToevoegen()">Toevoegen</button></div>
      <p class="muted" style="font-size:13px;margin:8px 0 0">Een uitgave telt één keer: bij de eerste regel die past. Alleen kostenboekingen (4000 en hoger) tellen mee, niet je inkoop.</p>
    </div>`;
}
