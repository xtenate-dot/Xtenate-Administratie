// boekhouderpakket.js — "Download Boekhouder-pakket (.zip)" op de Jaarafsluiting.
//
// Eén zip voor het gekozen boekjaar, om aan een boekhouder te geven:
//   Administratie_<jaar>.xlsx          het complete Excel-bestand (dezelfde als bij Exporteer Excel, dus met Balans en Grootboek)
//   Samenvatting_<jaar>.html           BTW per kwartaal, resultaat en inkoop, jaarafsluiting (printbaar als pdf)
//   Bonnetjes_en_Facturen/             alle bijlagen van boekingen en facturen uit dat jaar, hernoemd naar Datum_Naam_Bedrag.ext
//   LEESMIJ.txt                        wat erin zit, en wat er eventueel niet bij kon
//
// Alleen lezen: er wordt niets in de administratie aangepast. De samenvatting gebruikt dezelfde modellen als de
// pdf's van BTW en aangifte (btwModel, aangifteModel), dus nergens een tweede berekening.

import { state, BEDRIJFSGEGEVENS, uitAdministratie } from './storage.js?v=20261224a';
import { esc, fmt, weergaveNaam, isUitgave } from './helpers.js?v=20261224a';
import { lopendJaar, txVanJaar, banksaldoTot } from './jaren.js?v=20261224a';
import { bouwWerkboek } from './export.js?v=20261224a';
import { btwModel } from './btw.js?v=20261224a';
import { aangifteModel, inkoopOverzicht, ibOver } from './belasting.js?v=20261224a';
import { draaiControles } from './controle.js?v=20261224a';
import { facturenVan, restBedrag } from './facturen.js?v=20261224a';
import { bijlagenVan, bijlageBlob, heeftBonnetje } from './bonnetjes.js?v=20261224a';
import { leesBestellingen } from './bol.js?v=20261224a';
import { noteerBackupGedownload } from './backupstatus.js?v=20261224a';
import { veiligeNaam } from './bonnetjespad.js?v=20261224a';

const JSZIP = new URL('./lib/jszip-3.10.1/jszip.min.js', import.meta.url).href;
let zipBelofte = null;

/** Laadt JSZip pas als je de knop gebruikt (zoals de OCR-bibliotheek). */
export function laadJsZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (!zipBelofte) zipBelofte = new Promise((ok, fout) => {
    const s = document.createElement('script');
    s.src = JSZIP; s.async = true;
    s.onload = () => window.JSZip ? ok(window.JSZip) : fout(new Error('Zip-bibliotheek niet beschikbaar'));
    s.onerror = () => { zipBelofte = null; fout(new Error('De zip-bibliotheek kon niet worden geladen (internet?)')); };
    document.head.appendChild(s);
  });
  return zipBelofte;
}

// ─────────────────────────────────────────────────────────── bestandsnamen

const EXT_VAN_TYPE = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/gif': 'gif' };

/** Extensie van een bijlage: uit de bestandsnaam, anders uit het type. */
export function extVan(m) {
  const uitNaam = /\.([A-Za-z0-9]{2,5})$/.exec(String(m?.naam || ''))?.[1]?.toLowerCase();
  return (uitNaam === 'jpeg' ? 'jpg' : uitNaam) || EXT_VAN_TYPE[m?.type] || 'bin';
}

const bedragTekst = b => (Math.round(Math.abs(Number(b) || 0) * 100) / 100).toFixed(2).replace('.', '-');

/** `2026-05-17_Hornbach_12-50.pdf`. Dubbele namen krijgen -2, -3, … achter de bedragen; `gebruikt` houdt dat bij. */
export function pakketNaam({ datum, naam, bedrag, ext }, gebruikt = new Set()) {
  const basis = `${String(datum || 'zonder-datum').slice(0, 10)}_${veiligeNaam(naam || 'bijlage').replace(/\.[A-Za-z0-9]{1,8}$/, '').replace(/_+/g, '_')}_${bedragTekst(bedrag)}`;
  let kandidaat = `${basis}.${ext}`, n = 1;
  while (gebruikt.has(kandidaat.toLowerCase())) kandidaat = `${basis}-${++n}.${ext}`;
  gebruikt.add(kandidaat.toLowerCase());
  return kandidaat;
}

/**
 * Alle bijlagen die bij dit jaar horen: van boekingen met een datum in het jaar en van facturen met een factuurdatum
 * in het jaar. Een bijlage komt maar één keer voor, ook als boeking en factuur samen horen.
 */
export function verzamelBijlagen(jaar) {
  const uit = [], gezien = new Set();
  const voeg = (m, datum, naam, bedrag, bron) => {
    if (!m || gezien.has(m.bid)) return;
    gezien.add(m.bid);
    uit.push({ m, datum, naam, bedrag, bron });
  };
  for (const t of txVanJaar(jaar)) {
    for (const m of bijlagenVan(t.id)) voeg(m, t.datum, weergaveNaam(t) || m.naam, t.bedrag, 'boeking');
  }
  for (const soort of ['debiteur', 'crediteur']) {
    for (const f of facturenVan(soort, { jaar })) {
      for (const m of bijlagenVan('F-' + f.id)) voeg(m, f.datum, f.relatie || f.factuurnummer || m.naam, f.bedrag, 'factuur');
    }
  }
  return uit.sort((a, b) => String(a.datum).localeCompare(String(b.datum)) || String(a.naam).localeCompare(String(b.naam)));
}

// ───────────────────────────────────────────────────────────── samenvatting

/** Zet een document-model (zoals bij de pdf's: kop, regel, tekst, tabel, …) om naar HTML. */
export function modelNaarHtml(doc) {
  const eur = b => `€ ${(Math.round((Number(b) || 0) * 100) / 100).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const delen = [];
  for (const b of doc.blokken || []) {
    if (b.type === 'kop') delen.push(`<h4>${esc(b.tekst)}</h4>`);
    else if (b.type === 'regel') delen.push(`<div class="regel${b.totaal ? ' totaal' : ''}"><span>${esc(b.label)}</span><span>${b.aftrek ? '– ' : ''}${eur(b.bedrag)}</span></div>`);
    else if (b.type === 'toelichting') delen.push(`<div class="regel"><span><strong>${esc(b.label)}</strong></span><span>${eur(b.bedrag)}</span></div><p class="klein">${esc(b.tekst)}</p>`);
    else if (b.type === 'tabel') {
      const k = b.kolommen || [];
      delen.push(`${b.kop ? `<h4>${esc(b.kop)}</h4>` : ''}<table><thead><tr>${k.map(x => `<th${x.rechts ? ' class="r"' : ''}>${esc(x.kop)}</th>`).join('')}</tr></thead><tbody>${(b.rijen || []).map(r => `<tr${(r.vet) ? ' class="totaal"' : ''}>${(r.cellen || r).map((c, i) => `<td${k[i]?.rechts ? ' class="r"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    } else if (b.type === 'tekst') delen.push(`<p>${esc(b.tekst)}</p>`);
    else if (b.type === 'voet') delen.push(`<p class="klein">${esc(b.tekst)}</p>`);
  }
  return `<section><h3>${esc(doc.titel || '')}</h3><div class="sub">${esc(doc.ondertitel || '')}</div>${delen.join('')}</section>`;
}

const STIJL = `
  body { font: 14px/1.5 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #1c1c1c; max-width: 820px; margin: 24px auto; padding: 0 20px; }
  h1 { font-size: 24px; margin: 0 0 2px; } h2 { font-size: 18px; margin: 32px 0 8px; border-bottom: 2px solid #1c1c1c; padding-bottom: 4px; }
  h3 { font-size: 16px; margin: 20px 0 0; } h4 { font-size: 14px; margin: 14px 0 4px; }
  .sub, .klein, .meta { color: #666; font-size: 12.5px; } .meta { margin-bottom: 8px; }
  .regel { display: flex; justify-content: space-between; gap: 16px; padding: 2px 0; border-bottom: 1px solid #eee; }
  .regel.totaal, tr.totaal td { font-weight: 700; border-top: 1px solid #999; }
  table { border-collapse: collapse; width: 100%; margin: 6px 0; } th, td { text-align: left; padding: 3px 8px 3px 0; border-bottom: 1px solid #eee; vertical-align: top; }
  th.r, td.r { text-align: right; } section { break-inside: avoid-page; margin-bottom: 8px; }
  .ok { color: #1a7f37; } .let { color: #9a6700; } .fout { color: #b42318; }
  @media print { body { margin: 0; max-width: none; } h2 { break-after: avoid; } }`;

/** Het controle-overzicht van de jaarafsluiting als platte lijst: wat is in orde, wat niet. */
export function jaarafsluitingPunten(jaar) {
  const tx = txVanJaar(jaar);
  const punten = [];
  let ctrl = [];
  try { ctrl = draaiControles(); } catch { /* geen controles beschikbaar */ }
  const fouten = ctrl.filter(c => c.ernst === 'fout'), warn = ctrl.filter(c => c.ernst === 'waarschuwing');
  punten.push(fouten.length ? { ernst: 'fout', tekst: `${fouten.length} controle(s) met een fout: ${fouten.map(c => c.titel).join('; ')}` }
    : warn.length ? { ernst: 'let', tekst: `${warn.length} controle(s) met een waarschuwing: ${warn.map(c => c.titel).join('; ')}` }
    : { ernst: 'ok', tekst: 'Alle controles van de app zijn in orde.' });
  const uitgaven = tx.filter(isUitgave);
  const zonder = uitgaven.filter(t => !heeftBonnetje(t.id));
  punten.push({ ernst: zonder.length ? 'let' : 'ok', tekst: `${uitgaven.length - zonder.length} van ${uitgaven.length} uitgaven hebben een bonnetje of factuur in de app.` });
  const open = [...facturenVan('debiteur'), ...facturenVan('crediteur')].filter(f => String(f.datum) <= `${jaar}-12-31` && f.status !== 'oninbaar' && restBedrag(f) > 0.01);
  punten.push({ ernst: open.length ? 'let' : 'ok', tekst: open.length ? `${open.length} factuur/facturen waren per 31-12-${jaar} nog niet (volledig) betaald.` : 'Alle facturen waren betaald of afgerond.' });
  try { punten.push({ ernst: 'info', tekst: `Banksaldo ${jaar === lopendJaar() ? 'nu' : `per 31-12-${jaar}`}: ${fmt(banksaldoTot(jaar === lopendJaar() ? null : `${jaar}-12-31`))}.` }); } catch { /* geen saldo */ }
  punten.push({ ernst: 'info', tekst: (state.VERGRENDELD || []).includes(jaar) ? `${jaar} is vergrendeld.` : `${jaar} is niet vergrendeld.` });
  return punten;
}

export function samenvattingHtml(jaar, nu = new Date()) {
  const g = BEDRIJFSGEGEVENS || {};
  const delen = [];
  const veilig = (naam, fn) => { try { delen.push(fn()); } catch (e) { delen.push(`<p class="fout">${esc(naam)} kon niet worden berekend.</p>`); console.error(naam, e); } };

  veilig('Resultaat', () => {
    const m = aangifteModel(jaar);
    const ib = ibOver(m.resultaat.winst, jaar);
    return `<h2>Resultaat en aangifte ${esc(jaar)}</h2>
      <div class="regel"><span>Omzet</span><span>${fmt(m.resultaat.omzet)}</span></div>
      <div class="regel"><span>Fiscale winst</span><span>${fmt(m.resultaat.winst)}</span></div>
      <div class="regel"><span>Geschatte inkomstenbelasting</span><span>${fmt(ib)}</span></div>
      ${modelNaarHtml(m)}`;
  });
  veilig('Inkoop', () => {
    const i = inkoopOverzicht(jaar);
    return `<h2>Inkoop: wel en niet meegeteld</h2><table><thead><tr><th>Inkoop</th><th class="r">Beginvoorraad</th><th class="r">Betaald</th><th class="r">Wel aftrekbaar</th><th class="r">Op voorraad</th><th class="r">Niet toegerekend</th></tr></thead><tbody>
      ${i.rijen.map(x => `<tr><td>${esc(x.rekening)} ${esc(x.naam)}</td><td class="r">${fmt(x.begin)}</td><td class="r">${fmt(x.ingekocht)}</td><td class="r">${fmt(x.aftrekbaar)}</td><td class="r">${fmt(x.voorraad)}</td><td class="r">${fmt(x.teVerdelen)}</td></tr>`).join('')}
      <tr class="totaal"><td>Totaal</td><td class="r">${fmt(i.totaal.begin)}</td><td class="r">${fmt(i.totaal.ingekocht)}</td><td class="r">${fmt(i.totaal.aftrekbaar)}</td><td class="r">${fmt(i.totaal.voorraad)}</td><td class="r">${fmt(i.totaal.teVerdelen)}</td></tr></tbody></table>`;
  });
  veilig('BTW', () => `<h2>BTW per kwartaal ${esc(jaar)}</h2>${[1, 2, 3, 4].map(q => modelNaarHtml(btwModel(`${jaar}-Q${q}`))).join('')}`);
  veilig('Jaarafsluiting', () => `<h2>Jaarafsluiting ${esc(jaar)}</h2><ul>${jaarafsluitingPunten(jaar).map(p => `<li class="${p.ernst}">${esc(p.tekst)}</li>`).join('')}</ul>`);

  return `<!DOCTYPE html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Samenvatting ${esc(jaar)}${g.naam ? ' — ' + esc(g.naam) : ''}</title><style>${STIJL}</style></head><body>
<h1>Samenvatting boekjaar ${esc(jaar)}</h1>
<div class="meta">${g.naam ? esc(g.naam) + ' · ' : ''}opgesteld op ${nu.toLocaleDateString('nl-NL')} uit de administratie. Indicatief overzicht, geen vervanging van een aangifte. Afdrukken als pdf kan via de printfunctie van je browser.</div>
${delen.join('\n')}
</body></html>`;
}

// ───────────────────────────────────────────────────────────────────── zip

/**
 * De opgeslagen Bol-orders van een jaar als CSV (puntkomma, UTF-8 met BOM zodat Excel het goed opent): één regel per orderregel.
 * Velden die met = + - @ beginnen krijgen een voorloop-apostrof, zodat Excel ze niet als formule uitvoert.
 */
export function bolBestellingenCsv(bestellingen, jaar) {
  const veilig = v => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[";\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const kop = ['account', 'order_id', 'datum', 'ean', 'titel', 'aantal', 'geannuleerd'];
  const regels = [];
  const orders = (bestellingen || []).filter(o => String(o.datum || '').startsWith(String(jaar)))
    .sort((a, b) => String(a.datum).localeCompare(String(b.datum)) || String(a.order_id).localeCompare(String(b.order_id)));
  for (const o of orders) for (const it of o.items || []) {
    regels.push([o.account, o.order_id, o.datum, it.ean, it.titel, Number(it.aantal) || 0, Number(it.geannuleerd) || 0].map(veilig).join(';'));
  }
  return { csv: '\uFEFF' + [kop.join(';'), ...regels].join('\r\n') + '\r\n', orders: orders.length, regels: regels.length };
}

/** Bouwt de zip. `voortgang(tekst)` krijgt statusregels. Geeft { blob, bestandsnaam, aantal, ontbreekt }. */
export async function bouwBoekhouderPakket(jaar, voortgang = () => {}, { bestellingen } = {}) {
  if (!/^\d{4}$/.test(String(jaar))) throw new Error('Kies rechtsboven eerst één boekjaar.');
  const JSZip = await laadJsZip();
  const zip = new JSZip();

  voortgang('Excel-bestand maken…');
  const wb = bouwWerkboek(jaar);
  const xlsx = window.XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  zip.file(`Administratie_${jaar}.xlsx`, xlsx);

  voortgang('Samenvatting maken…');
  zip.file(`Samenvatting_${jaar}.html`, samenvattingHtml(jaar));

  // Opgeslagen Bol-orders: een reservekopie van de historie, want die staat alleen in de cloud-tabel. Lukt lezen niet, dan gaat het pakket gewoon door.
  let bol = { orders: 0, regels: 0, fout: '' };
  try {
    voortgang('Bol-orders ophalen…');
    const best = bestellingen !== undefined ? bestellingen : await leesBestellingen();
    const b = bolBestellingenCsv(best, jaar);
    if (b.orders) zip.file(`Bol-bestellingen_${jaar}.csv`, b.csv);
    bol = { ...bol, orders: b.orders, regels: b.regels };
  } catch (e) { bol.fout = 'de Bol-orders konden niet worden gelezen'; }

  const lijst = verzamelBijlagen(jaar);
  const gebruikt = new Set();
  const ontbreekt = [];
  const gelukt = [];
  const map = zip.folder('Bonnetjes_en_Facturen');
  let klaar = 0;
  // Een paar tegelijk: bijlagen die alleen in de cloud staan moeten eerst worden opgehaald.
  const wachtrij = lijst.map(item => ({ item, naam: pakketNaam({ datum: item.datum, naam: item.naam, bedrag: item.bedrag, ext: extVan(item.m) }, gebruikt) }));
  const werk = async () => {
    for (let r = wachtrij.shift(); r; r = wachtrij.shift()) {
      const blob = await bijlageBlob(r.item.m.bid).catch(() => null);
      const data = blob ? await alsBytes(blob).catch(() => null) : null;
      if (data) { map.file(r.naam, data); gelukt.push(r.naam); } else ontbreekt.push(`${r.naam} (${r.item.m.naam || 'onbekend'})`);
      voortgang(`Bijlagen ophalen… ${++klaar} van ${lijst.length}`);
    }
  };
  await Promise.all([werk(), werk(), werk(), werk()]);

  zip.file('LEESMIJ.txt', [
    `Boekhouder-pakket boekjaar ${jaar}`,
    `Opgesteld op ${new Date().toLocaleDateString('nl-NL')} uit ${uitAdministratie()}.`, '',
    `Administratie_${jaar}.xlsx   het complete Excel-bestand van ${jaar} (bank per maand, per periode, jaartotalen, voorraad, grootboekschema en balans)`,
    `Samenvatting_${jaar}.html    BTW per kwartaal, resultaat, inkoop en jaarafsluiting; open in de browser, afdrukken als pdf kan`,
    bol.orders ? `Bol-bestellingen_${jaar}.csv    ${bol.orders} opgeslagen Bol-order(s) van ${jaar} (${bol.regels} orderregels), als reservekopie van je Bol-historie; opent in Excel` : `Bol-bestellingen              ${bol.fout ? `niet toegevoegd: ${bol.fout}` : `geen opgeslagen Bol-orders in ${jaar}`}`,
    `Bonnetjes_en_Facturen/       ${gelukt.length} bijlage(n) bij boekingen en facturen uit ${jaar}, genoemd naar Datum_Naam_Bedrag`, '',
    ontbreekt.length ? `Niet opgehaald (${ontbreekt.length}): deze bijlagen stonden niet op dit apparaat en konden niet uit de cloud worden gehaald:\n- ${ontbreekt.join('\n- ')}` : 'Alle bijlagen zijn toegevoegd.'
  ].join('\n'));

  voortgang('Zip samenstellen…');
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  return { blob, bestandsnaam: `Boekhouderpakket_${jaar}.zip`, aantal: gelukt.length, ontbreekt, bolOrders: bol.orders, bolFout: bol.fout };
}

/** Het bestand als bytes (werkt ook voor oudere browsers zonder Blob.arrayBuffer). */
function alsBytes(blob) {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((ok, fout) => { const l = new FileReader(); l.onload = () => ok(l.result); l.onerror = () => fout(l.error); l.readAsArrayBuffer(blob); });
}

let bezig = false;

/** De knop op de Jaarafsluiting. */
export async function downloadBoekhouderPakket() {
  const jaar = state.huidigJaar || lopendJaar();
  if (!/^\d{4}$/.test(String(jaar))) { window.alert('Kies rechtsboven eerst één boekjaar (niet "Alle jaren"). Het pakket hoort bij één jaar.'); return; }
  if (bezig) return;
  const knop = document.getElementById('boekhouderpakket-knop');
  const status = document.getElementById('boekhouderpakket-status');
  const toon = t => { if (status) status.textContent = t; };
  bezig = true; if (knop) knop.disabled = true;
  try {
    const r = await bouwBoekhouderPakket(jaar, toon);
    const url = URL.createObjectURL(r.blob);
    const a = document.createElement('a');
    a.href = url; a.download = r.bestandsnaam; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    noteerBackupGedownload();   // telt mee voor de back-upherinnering op Home
    toon(`✅ ${r.bestandsnaam}: Excel, samenvatting${r.bolOrders ? `, ${r.bolOrders} Bol-orders` : ''} en ${r.aantal} bijlage(n)${r.bolFout ? '; Bol-orders niet toegevoegd (niet te lezen)' : ''}${r.ontbreekt.length ? `; ${r.ontbreekt.length} bijlage(n) konden niet worden opgehaald (staat in LEESMIJ.txt)` : ''}.`);
  } catch (e) {
    toon(`❌ ${e.message || 'Het pakket kon niet worden gemaakt.'}`);
  } finally { bezig = false; if (knop) knop.disabled = false; }
}

window.downloadBoekhouderPakket = downloadBoekhouderPakket;
