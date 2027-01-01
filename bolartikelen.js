// bolartikelen.js — Bol-artikelen (op EAN) koppelen aan je eigen artikelen in de voorraad.
// Dit past de voorraad NIET aan: het laat alleen zien hoeveel Bol dit jaar van elk gekoppeld artikel
// heeft verkocht, naast wat jij als verkocht hebt vastgelegd. Zo zie je eerst of de cijfers kloppen
// voordat iets automatisch wordt bijgewerkt.

import { blokkeerJaar } from './storage.js?v=20270101b';
import { state, saveCoversData } from './storage.js?v=20270101b';
import { saveCoverToSupabase, addToPendingQueue } from './supabase-client-v2.js?v=20270101b';
import { legVast } from './voorraadlog.js?v=20270101b';
import { leesBestellingen } from './bol.js?v=20270101b';
import { esc, oudAantal, OUDE_VELDEN_JAAR } from './helpers.js?v=20270101b';
import { lopendJaar } from './jaren.js?v=20270101b';
import { vraagAi, leesJson, zorgVoorAi, AiFout } from './ai.js?v=20270101b';
import { bolVerkoopResultaat, voorraadNaVerwerken } from './bolwinst.js?v=20270101b';
import { pakketAandeel } from './pakket.js?v=20270101b';
import { bankPrijzenNu, inkoopprijsVan } from './voorraadwaarde.js?v=20270101b';
import { fmt } from './helpers.js?v=20270101b';

export const eansVan = a => (Array.isArray(a.ean) ? a.ean : a.ean ? [a.ean] : []).map(String);

/** Per EAN: titel en aantal stuks (zonder geannuleerde) in het gegeven jaar en in totaal. */
export function bolPerEan(bestellingen, jaar) {
  const kaart = new Map();
  for (const o of bestellingen || []) {
    for (const it of o.items || []) {
      const ean = String(it.ean || '').trim();
      if (!ean) continue;
      const e = kaart.get(ean) || { ean, titel: it.titel || ean, jaar: 0, totaal: 0 };
      const n = Math.max(0, (Number(it.aantal) || 0) - (Number(it.geannuleerd) || 0));
      e.totaal += n;
      if (String(o.datum || '').startsWith(String(jaar))) e.jaar += n;
      if (it.titel && (!e.titel || e.titel === ean)) e.titel = it.titel;
      kaart.set(ean, e);
    }
  }
  return [...kaart.values()].sort((a, b) => b.jaar - a.jaar || b.totaal - a.totaal);
}

const basis = (a, ean, jaar) => Number(a.bolVerwerkt?.[ean]?.[jaar]) || 0;

/** Nieuwe Bol-verkopen (dit jaar) per gekoppeld artikel die nog niet in de voorraad zijn verwerkt. */
export function nogTeVerwerken(bestellingen) {
  const jaar = String(lopendJaar());
  const perEan = new Map(bolPerEan(bestellingen, jaar).map(e => [e.ean, e.jaar]));
  const uit = [];
  for (const a of state.COVERS || []) {
    const eans = eansVan(a);
    if (!eans.length) continue;
    const delta = eans.reduce((som, e) => som + (perEan.get(e) || 0) - basis(a, e, jaar), 0);
    if (delta) uit.push({ artikel: a, delta, jaar });
  }
  return uit;
}

// ─── Voorstel uit woorden ──────────────────────────────────────────────────

const STOP = new Set(['de', 'het', 'een', 'en', 'voor', 'met', 'van', 'in', 'op', 'te', 'set', 'stuks', 'stuk', 'pcs']);
const normaliseer = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const woorden = t => normaliseer(t).split(' ').filter(w => w && !STOP.has(w) && (w.length >= 3 || /^\d+$/.test(w)));

/** Zelfde woord, ook als het in enkelvoud/meervoud staat (konijn ~ konijnen, panda ~ pandas). Korte woorden moeten exact kloppen. */
function zelfdeWoord(a, b) {
  if (a === b) return true;
  const [kort, lang] = a.length <= b.length ? [a, b] : [b, a];
  return kort.length >= 5 && lang.startsWith(kort) && lang.length - kort.length <= 2;
}

/** Hoeveel van de woorden van het artikel staan in de titel? Ook de zoektermen van het artikel tellen als alternatieve naam. */
function matchScore(titelWoorden, a) {
  const namen = [a.artikel, ...String(a.zoekterm || '').split(/[,;\n]/)].map(woorden).filter(w => w.length);
  let beste = { score: 0, hits: 0, totaal: 0 };
  for (const w of namen) {
    const hits = w.filter(x => titelWoorden.some(t => zelfdeWoord(x, t))).length;
    const score = hits / w.length;
    if (score > beste.score || (score === beste.score && hits > beste.hits)) beste = { score, hits, totaal: w.length };
  }
  return beste;
}

/**
 * Welk artikel hoort waarschijnlijk bij deze Bol-titel? Geeft { artikel, zekerheid: 'hoog'|'middel', reden } of null.
 * hoog = alle woorden van de artikelnaam staan in de titel en het artikel is de duidelijke winnaar;
 * middel = minstens twee derde van de woorden (en twee of meer woorden). Bij gelijke kandidaten: geen voorstel.
 */
export function voorstelUitWoorden(titel, covers = state.COVERS || []) {
  const tw = woorden(titel);
  if (!tw.length) return null;
  const kand = [];
  for (const a of covers) {
    if (!a.artikel || String(a.artikel).trim().length < 3) continue;
    const m = matchScore(tw, a);
    if (m.hits >= 1 && m.score >= 0.67 && (m.score === 1 || m.hits >= 2)) kand.push({ a, ...m });
  }
  if (!kand.length) return null;
  kand.sort((x, y) => y.score - x.score || y.hits - x.hits);
  const [w, tweede] = kand;
  if (tweede && tweede.score === w.score && tweede.hits === w.hits) return { artikel: null, twijfel: kand.slice(0, 3).map(k => k.a.artikel) };
  return { artikel: w.a, zekerheid: w.score === 1 ? 'hoog' : 'middel', reden: `${w.hits} van ${w.totaal} woorden uit de naam staan in de titel` };
}

// ─── Voorstellen en keuzes in het koppelscherm ─────────────────────────────

const aiVoorstel = new Map();   // ean → { artikelId, zekerheid, reden }   (van AI, alleen in dit browservenster)
const keuze = new Map();        // ean → true/false: wat jij zelf aan- of uitvinkte
let laatsteEans = [];           // [{ ean, titel, jaar, totaal }] van de laatste weergave
let aiMelding = '';

/** Het voorstel voor één Bol-product: eerst wat AI voorstelde, anders de woordmatch. */
function voorstelVoorEan(e) {
  const ai = aiVoorstel.get(e.ean);
  if (ai) {
    const a = (state.COVERS || []).find(x => String(x.id) === String(ai.artikelId));
    if (a) return { artikel: a, zekerheid: ai.zekerheid, reden: ai.reden, bron: 'AI' };
  }
  const w = voorstelUitWoorden(e.titel);
  return w?.artikel ? { ...w, bron: 'woorden' } : (w?.twijfel ? { twijfel: w.twijfel } : null);
}

const staatAan = (ean, v) => keuze.has(ean) ? keuze.get(ean) : v.zekerheid === 'hoog';

/** Welke ongekoppelde Bol-producten hebben een voorstel, en welke daarvan staan aangevinkt? */
function koppelOverzicht() {
  const bezet = new Set((state.COVERS || []).flatMap(eansVan));
  const open = laatsteEans.filter(e => !bezet.has(e.ean));
  const metVoorstel = [];
  for (const e of open) { const v = voorstelVoorEan(e); if (v?.artikel) metVoorstel.push({ e, v }); }
  const aangevinkt = metVoorstel.filter(({ e, v }) => staatAan(e.ean, v));
  return { open, metVoorstel, aangevinkt, zonder: open.length - metVoorstel.length };
}

export function zetBolKeuze(ean, aan) {
  keuze.set(String(ean), !!aan);
  const knop = document.getElementById('bol-koppel-selectie');
  if (knop) { const n = koppelOverzicht().aangevinkt.length; knop.textContent = `Koppel geselecteerde (${n})`; knop.disabled = !n; }
}

/** Koppelt alles wat is aangevinkt, na één bevestiging met de lijst. */
export async function koppelBolSelectie() {
  const { aangevinkt } = koppelOverzicht();
  if (!aangevinkt.length) { alert('Er is niets aangevinkt.'); return; }
  const tekst = aangevinkt.map(({ e, v }) => `${String(e.titel).slice(0, 60)}  →  ${v.artikel.artikel}`).join('\n');
  if (!confirm(`Deze ${aangevinkt.length} Bol-producten koppelen aan je artikelen?\n\n${tekst}\n\nDit verandert je voorraad niet; je verwerkt de verkopen daarna zelf.`)) return;
  const n = await koppelBolEanMeer(aangevinkt.map(({ e, v }) => [e.ean, v.artikel.id]));
  aiMelding = n ? `${n} Bol-product${n === 1 ? '' : 'en'} gekoppeld.` : '';
  window.hertekenHuidigePagina?.();
}

// ─── AI-voorstel voor de rest ──────────────────────────────────────────────

export const BOL_BATCH = 40;

const BOL_SYSTEEM = `Je koppelt producten van Bol.com aan de eigen artikelen van een kleine webwinkel (Nederlands).
Je krijgt Bol-producten (ean + titel) en een lijst eigen artikelen (id, naam, soms zoektermen).
Kies per Bol-product het eigen artikel dat hetzelfde product is: zelfde figuur, model of soort, ook als de titel langer is, een andere woordvolgorde heeft of in een andere taal staat. Een andere kleur, figuur of maat is een ander artikel.
Antwoord met ALLEEN een JSON-array, zonder uitleg eromheen:
[{"ean": "...", "artikel": id uit de lijst of null, "zekerheid": "hoog" | "middel" | "laag", "reden": "hooguit 10 woorden"}]
Regels:
- "hoog" alleen als je er vrijwel zeker van bent. Twijfel je tussen twee artikelen: "laag" of null.
- Gebruik alleen id's uit de lijst; verzin er geen. Past geen enkel artikel: artikel null.
- Neem elk Bol-product uit het verzoek op, met exact dezelfde ean.`;

/** Het verzoek voor één groep Bol-producten. */
export function bouwBolVraag(producten, covers = state.COVERS || []) {
  const artikelen = covers.filter(a => a.artikel).slice(0, 400).map(a => ({
    id: String(a.id), naam: String(a.artikel).slice(0, 80), ...(a.zoekterm ? { zoek: String(a.zoekterm).slice(0, 80) } : {})
  }));
  return `Eigen artikelen (JSON):\n${JSON.stringify(artikelen)}\n\nBol-producten (JSON):\n${JSON.stringify(producten.map(p => ({ ean: p.ean, titel: String(p.titel || '').slice(0, 140) })))}`;
}

/** Controleert het antwoord van AI: alleen bestaande artikelen, alleen gevraagde EAN's, geen 'laag' of lege keuzes. Geeft een Map ean → voorstel. */
export function normaliseerBolVoorstellen(ruw, producten, covers = state.COVERS || []) {
  const uit = new Map();
  if (!Array.isArray(ruw)) return uit;
  const eans = new Set(producten.map(p => String(p.ean)));
  const ids = new Map(covers.map(a => [String(a.id), a]));
  for (const r of ruw) {
    const ean = String(r?.ean ?? '');
    if (!eans.has(ean) || r.artikel == null || !ids.has(String(r.artikel))) continue;
    const zekerheid = ['hoog', 'middel', 'laag'].includes(r.zekerheid) ? r.zekerheid : 'middel';
    if (zekerheid === 'laag') continue;
    if (uit.has(ean)) continue;
    uit.set(ean, { artikelId: ids.get(String(r.artikel)).id, zekerheid, reden: String(r.reden || '').slice(0, 100) });
  }
  return uit;
}

/** Vraagt AI (Haiku) om voorstellen voor de Bol-producten zonder voorstel uit de woordmatch. Niets wordt gekoppeld. */
export async function vraagBolAiVoorstel() {
  const { open, metVoorstel } = koppelOverzicht();
  const hebben = new Set(metVoorstel.map(({ e }) => e.ean));
  const rest = open.filter(e => !hebben.has(e.ean));
  if (!rest.length) { alert('Alle producten hebben al een voorstel.'); return; }
  if (!(await zorgVoorAi('bol'))) return;
  let gekregen = 0, fout = '';
  for (let i = 0; i < rest.length; i += BOL_BATCH) {
    const deel = rest.slice(i, i + BOL_BATCH);
    aiMelding = `AI zoekt koppelingen… (${Math.min(i + BOL_BATCH, rest.length)} van ${rest.length})`;
    const el = document.getElementById('bol-ai-melding'); if (el) el.textContent = aiMelding;
    try {
      const tekst = await vraagAi({ taak: 'snel', system: BOL_SYSTEEM, inhoud: bouwBolVraag(deel), maxTokens: 3000 });
      for (const [ean, v] of normaliseerBolVoorstellen(leesJson(tekst), deel)) { aiVoorstel.set(ean, v); gekregen++; }
    } catch (e) { fout = e instanceof AiFout ? e.message : 'AI is niet bereikbaar. Probeer het later opnieuw.'; break; }
  }
  aiMelding = `${fout ? fout + ' ' : ''}AI deed ${gekregen} voorstel${gekregen === 1 ? '' : 'len'} voor ${rest.length} product${rest.length === 1 ? '' : 'en'}. ` +
    (gekregen ? 'Controleer ze en vink aan wat klopt; alleen "hoog" staat alvast aangevinkt.' : 'Koppel de rest met de keuzelijst.');
  window.hertekenHuidigePagina?.();
}

/** Aantal orderregels van dit jaar zonder EAN (niet te koppelen). Geannuleerde regels tellen niet mee. */
export function zonderEanTelling(bestellingen, jaar) {
  let n = 0;
  for (const o of bestellingen || []) {
    if (!String(o.datum || '').startsWith(String(jaar))) continue;
    for (const it of o.items || []) if (!String(it.ean || '').trim() && (Number(it.aantal) || 0) - (Number(it.geannuleerd) || 0) > 0) n++;
  }
  return n;
}

export function bolArtikelenHtml(bestellingen) {
  const jaar = lopendJaar();
  const covers = state.COVERS || [];
  const perEan = bolPerEan(bestellingen, jaar);
  if (!perEan.length) return '';
  const eigenaar = new Map();
  for (const a of covers) for (const e of eansVan(a)) eigenaar.set(e, a);
  const opties = [...covers].sort((a, b) => String(a.artikel).localeCompare(String(b.artikel), 'nl'))
    .map(a => `<option value="${esc(a.id)}">${esc(a.artikel)}</option>`).join('');

  laatsteEans = perEan;
  const rijen = perEan.map(e => {
    const a = eigenaar.get(e.ean);
    const v = a ? null : voorstelVoorEan(e);
    const badge = v?.artikel ? `<span class="badge ${v.zekerheid === 'hoog' ? 'badge-green' : 'badge-amber'}" title="${esc(v.reden || '')}">${v.bron === 'AI' ? 'AI' : 'woorden'} · ${v.zekerheid}</span>` : '';
    const vink = v?.artikel ? `<input type="checkbox" aria-label="Koppelen" ${staatAan(e.ean, v) ? 'checked' : ''} onchange="zetBolKeuze('${esc(e.ean)}',this.checked)">` : '';
    return `<tr><td style="width:28px">${vink}</td><td>${esc(e.titel)}<div class="muted" style="font-size:12px">EAN ${esc(e.ean)}</div></td>
      <td style="text-align:right">${e.jaar}</td>
      <td>${a ? `<b>${esc(a.artikel)}</b> <button class="btn-details" onclick="ontkoppelBolEan('${esc(e.ean)}')">Loskoppelen</button>`
        : `${v?.artikel ? `<button class="btn btn-sm btn-primary" onclick="koppelBolEan('${esc(e.ean)}','${esc(v.artikel.id)}')">Koppel aan ${esc(v.artikel.artikel)}</button> ${badge} of ` : ''}
           ${v?.twijfel ? `<span class="muted" style="font-size:12px">Twijfel: ${esc(v.twijfel.join(' / '))}</span> ` : ''}
           <select onchange="if(this.value)koppelBolEan('${esc(e.ean)}',this.value)" style="font-size:13px;max-width:200px"><option value="">— kies artikel —</option>${opties}</select>`}</td></tr>`;
  }).join('');

  const ov = koppelOverzicht();
  const zonderEan = zonderEanTelling(bestellingen, jaar);
  const paneel = ov.open.length ? `<div class="card" style="margin-bottom:var(--spacing-3);padding:var(--spacing-3) var(--spacing-4)">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <span><b>${ov.open.length}</b> Bol-product${ov.open.length === 1 ? '' : 'en'} nog niet gekoppeld · <b>${ov.metVoorstel.length}</b> met voorstel</span>
        <span style="flex:1"></span>
        ${ov.metVoorstel.length ? `<button type="button" id="bol-koppel-selectie" class="btn btn-sm btn-primary" ${ov.aangevinkt.length ? '' : 'disabled'} onclick="koppelBolSelectie()">Koppel geselecteerde (${ov.aangevinkt.length})</button>` : ''}
        ${ov.zonder ? `<button type="button" class="btn btn-sm" onclick="vraagBolAiVoorstel()" title="Stuurt alleen de titels en EAN's van deze producten en je artikelnamen naar AI (Haiku). Er wordt niets gekoppeld.">AI-voorstel voor de overige ${ov.zonder}</button>` : ''}
      </div>
      <div id="bol-ai-melding" class="muted" style="font-size:13px;margin-top:6px">${esc(aiMelding)}</div>
      ${zonderEan ? `<div class="muted" style="font-size:13px;margin-top:6px">${zonderEan} orderregel${zonderEan === 1 ? '' : 's'} zonder EAN: die kunnen niet worden gekoppeld en staan niet in de lijst.</div>` : ''}
    </div>` : (aiMelding ? `<p class="muted" style="font-size:13px">${esc(aiMelding)}</p>` : '');

  // Vergelijking per gekoppeld artikel
  const som = new Map();
  for (const e of perEan) { const a = eigenaar.get(e.ean); if (a) som.set(a.id, (som.get(a.id) || 0) + e.jaar); }
  const vergelijk = [...som.entries()].map(([id, bol]) => {
    const a = covers.find(x => String(x.id) === String(id));
    const eigen = Number(a?.jaren?.[jaar]?.verkocht ?? oudAantal(a, jaar, 'verkoop')) || 0;
    const verschil = bol - eigen;
    return `<tr><td>${esc(a.artikel)}</td><td style="text-align:right">${bol}</td><td style="text-align:right">${eigen}</td>
      <td style="text-align:right" class="${verschil ? 'neg' : ''}">${verschil > 0 ? '+' : ''}${verschil}</td></tr>`;
  }).join('');

  const nieuw = nogTeVerwerken(bestellingen);
  const bankPr = nieuw.length ? bankPrijzenNu() : null;
  const artikelOpEan = new Map();
  for (const a of state.COVERS || []) for (const e of eansVan(a)) artikelOpEan.set(e, a);
  const pakketVan = (order, ean) => pakketAandeel(order, [ean], e => artikelOpEan.get(e));
  const kolom = nieuw.map(n => ({ n, ...voorraadNaVerwerken(n.artikel.voorraad, n.delta), res: bolVerkoopResultaat(n.artikel, n.delta, bestellingen, n.jaar, inkoopprijsVan(n.artikel, bankPr, n.jaar), pakketVan) }));
  const kleur = w => (w == null ? '' : w < 0 ? 'neg' : 'pos');
  const winstCel = k => {
    const r = k.res;
    if (r.winst != null) return `<span class="${kleur(r.winst)}"><b>${fmt(r.winst)}</b></span><div class="muted" style="font-size:12px">${fmt(r.perStuk)} per stuk</div>`;
    const reden = r.zonderCommissie ? 'commissie onbekend' : r.zonderPrijs ? 'prijs onbekend' : !r.inkoopBekend ? 'inkoopprijs onbekend' : 'geen orders gevonden';
    return `<span class="muted" title="Winst kan niet worden berekend">— (${reden})</span>`;
  };
  const prijsCel = r => r.prijsMin == null ? '—' : r.prijsMin === r.prijsMax ? fmt(r.prijsMin) : `${fmt(r.prijsMin)} – ${fmt(r.prijsMax)}`;
  const naCel = k => k.status === 'min' ? `<span class="neg"><b>${k.wordt}</b></span><div style="font-size:12px" class="neg">onder nul</div>`
    : k.status === 'nul' ? `<b>0</b><div style="font-size:12px" class="neg">op na verwerken</div>` : String(k.wordt);
  const probleem = kolom.filter(k => k.status !== 'ok');
  const verlies = kolom.filter(k => k.res.winst != null && k.res.winst < 0);
  const meldingen = (probleem.length ? `<div class="card" style="margin-bottom:var(--spacing-3);padding:var(--spacing-3) var(--spacing-4);border-color:var(--semantic-danger)"><b>Let op voorraad:</b> ${probleem.map(k => `${esc(k.n.artikel.artikel)} komt ${k.status === 'min' ? `onder nul (${k.wordt})` : 'op 0'}`).join('; ')}. Controleer eerst of er een inkoop of telling is blijven liggen.</div>` : '')
    + (verlies.length ? `<div class="card" style="margin-bottom:var(--spacing-3);padding:var(--spacing-3) var(--spacing-4);border-color:var(--semantic-warning)"><b>Verlies bij:</b> ${verlies.map(k => `${esc(k.n.artikel.artikel)} (${fmt(k.res.winst)})`).join('; ')}.</div>` : '');
  const tot = kolom.filter(k => k.res.winst != null).reduce((t, k) => t + k.res.winst, 0);
  const verwerk = nieuw.length ? `<div class="section-head"><div class="section-titel">Nieuwe Bol-verkopen, nog niet in je voorraad</div></div>
    ${meldingen}
    <div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact">
      <thead><tr><th>Artikel</th><th style="text-align:right">Verkocht erbij</th><th style="text-align:right">Voorraad nu</th><th style="text-align:right">Wordt</th><th style="text-align:right">Prijs per stuk</th><th style="text-align:right">Omzet</th><th style="text-align:right" title="Commissie uit de Bol-order, excl. btw, × 1,21 (de btw draag je zelf onder de KOR)">Commissie</th><th style="text-align:right">Inkoop</th><th style="text-align:right" title="Verzending en verpakking">Pakket</th><th style="text-align:right">Winst / verlies</th></tr></thead>
      <tbody>${kolom.map(k => `<tr${k.status !== 'ok' ? ' style="background:var(--semantic-danger-bg, rgba(220,60,60,.10))"' : ''}><td>${esc(k.n.artikel.artikel)}${k.res.minder ? `<div class="muted" style="font-size:12px">slechts ${k.res.gevonden} van ${k.n.delta} stuks terug te vinden in de orders</div>` : ''}</td><td style="text-align:right">${k.n.delta > 0 ? '+' : ''}${k.n.delta}</td><td style="text-align:right">${Number(k.n.artikel.voorraad) || 0}</td><td style="text-align:right">${naCel(k)}</td>
        <td style="text-align:right">${prijsCel(k.res)}</td><td style="text-align:right">${k.res.stuks ? fmt(k.res.omzet) : '—'}</td><td style="text-align:right">${k.res.stuks && !k.res.zonderCommissie ? fmt(k.res.commissie) : '—'}</td><td style="text-align:right">${k.res.inkoop != null ? fmt(k.res.inkoop) : '—'}</td><td style="text-align:right">${k.res.stuks ? fmt(k.res.pakket) : '—'}</td><td style="text-align:right">${winstCel(k)}</td></tr>`).join('')}
        <tr style="font-weight:700"><td colspan="9">Totaal winst / verlies (alleen waar alles bekend is)</td><td style="text-align:right" class="${kleur(tot)}">${fmt(tot)}</td></tr></tbody></table></div></div>
    <p class="muted" style="font-size:13px;margin-bottom:var(--spacing-3)">De winst is na verzending en verpakking (instellen op Hardlopers) en zonder retouren: omzet uit de order, min de ingehouden commissie (× 1,21), min je gemiddelde inkoopprijs, min het pakket. Het venster kent alleen het aantal nieuwe stuks; daarom zijn de nieuwste orders van het artikel genomen. Dit is alleen weergave.</p>
    <div style="margin-bottom:var(--spacing-4)"><button class="btn btn-primary" onclick="verwerkBolVerkopen()">Verwerk in voorraad</button>
    <span class="muted" style="font-size:13px;margin-left:8px">Verhoogt "verkocht" en verlaagt de voorraad en de eindstand van dit jaar; staat in het logboek. Inkoop en retour blijf je zelf bijwerken.</span></div>` : '';

  return `${verwerk}<div class="section-head"><div class="section-titel">Bol-artikelen koppelen aan je voorraad</div></div>
    ${paneel}<div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact">
      <thead><tr><th></th><th>Bol-artikel</th><th style="text-align:right">Stuks ${jaar}</th><th>Jouw artikel</th></tr></thead>
      <tbody>${rijen}</tbody></table></div></div>
    ${vergelijk ? `<div class="section-head"><div class="section-titel">Bol versus je voorraadadministratie (${jaar})</div><button type="button" class="btn btn-sm" style="margin-left:auto" onclick="openVerkochtCorrectie()" title="Verkochte aantallen in één lijstje rechttrekken">Verkocht corrigeren</button></div>
    <div class="card card-flush" style="margin-bottom:var(--spacing-4)"><div class="table-wrap"><table class="tbl-compact">
      <thead><tr><th>Artikel</th><th style="text-align:right">Bol verkocht</th><th style="text-align:right">Jij legde vast</th><th style="text-align:right">Verschil</th></tr></thead>
      <tbody>${vergelijk}</tbody></table></div></div>
    <p class="muted" style="font-size:13px;margin-bottom:var(--spacing-4)">Er wordt niets aan je voorraad veranderd. Een verschil kan komen doordat je ook via andere kanalen verkoopt, of doordat je verkopen nog niet hebt bijgewerkt. Retouren zijn hier niet verrekend.</p>` : ''}`;
}

/** Koppelt één EAN aan een artikel en zet de beginstand. Past alleen de gegevens aan; opslaan doet de aanroeper. */
function koppelKern(a, ean, bolStuks, jaar) {
  const huidig = eansVan(a);
  if (huidig.includes(ean)) return false;
  // Beginstand: wat jij al als verkocht hebt vastgelegd, telt als verwerkt (maximaal het aantal Bol-stuks).
  // Zo worden verkopen die je al zelf had bijgewerkt niet nog eens afgetrokken.
  const eigen = Number(a.jaren?.[jaar]?.verkocht ?? oudAantal(a, jaar, 'verkoop')) || 0;
  const reedsVerwerkt = huidig.reduce((som, e) => som + basis(a, e, jaar), 0);
  const ruimte = Math.max(0, eigen - reedsVerwerkt);
  a.ean = [...huidig, ean];
  a.bolVerwerkt = { ...(a.bolVerwerkt || {}), [ean]: { ...(a.bolVerwerkt?.[ean] || {}), [jaar]: Math.min(bolStuks, ruimte) } };
  return true;
}

export async function koppelBolEan(ean, artikelId) {
  const a = (state.COVERS || []).find(x => String(x.id) === String(artikelId));
  if (!a) return;
  ean = String(ean);
  const jaar = String(lopendJaar());
  let bolStuks = 0;
  try { bolStuks = bolPerEan(await leesBestellingen(), jaar).find(e => e.ean === ean)?.jaar || 0; } catch { /* zonder stand: alles telt als nieuw */ }
  if (!koppelKern(a, ean, bolStuks, jaar)) return;
  aiVoorstel.delete(ean); keuze.delete(ean);
  saveCoversData();
  window.hertekenHuidigePagina?.();
}

/** Koppelt meerdere EAN's in één keer. `paren` = [[ean, artikelId], …]. Slaat al gekoppelde EAN's over. Geeft het aantal gekoppelde terug. */
export async function koppelBolEanMeer(paren) {
  const jaar = String(lopendJaar());
  let perEan = new Map();
  try { perEan = new Map(bolPerEan(await leesBestellingen(), jaar).map(e => [e.ean, e.jaar])); } catch { /* zonder stand: alles telt als nieuw */ }
  const bezet = new Set((state.COVERS || []).flatMap(eansVan));
  let n = 0;
  for (const [eanRuw, artikelId] of paren) {
    const ean = String(eanRuw);
    const a = (state.COVERS || []).find(x => String(x.id) === String(artikelId));
    if (!a || bezet.has(ean)) continue;
    if (koppelKern(a, ean, perEan.get(ean) || 0, jaar)) { n++; bezet.add(ean); aiVoorstel.delete(ean); keuze.delete(ean); }
  }
  if (n) saveCoversData();
  window.hertekenHuidigePagina?.();
  return n;
}

/** Zet de nieuwe Bol-verkopen om in de voorraad. Vraagt eerst bevestiging met de lijst. */
export async function verwerkBolVerkopen() {
  let best;
  try { best = await leesBestellingen(); } catch { alert('De Bol-bestellingen konden niet gelezen worden.'); return; }
  const lijst = nogTeVerwerken(best);
  if (!lijst.length) { alert('Er is niets nieuws te verwerken.'); return; }
  const tekst = lijst.map(n => `${n.artikel.artikel}: ${n.delta > 0 ? '+' : ''}${n.delta} verkocht (voorraad ${Number(n.artikel.voorraad) || 0} → ${(Number(n.artikel.voorraad) || 0) - n.delta})`).join('\n');
  const negatief = lijst.filter(n => (Number(n.artikel.voorraad) || 0) - n.delta < 0).map(n => n.artikel.artikel);
  const waarschuwing = negatief.length ? `\n\n⚠ Let op: bij ${negatief.join(', ')} komt de voorraad onder nul. Dan is er een inkoop of telling niet bijgewerkt. Pas dat eerst aan, of verwerk het toch en corrigeer daarna de voorraad.` : '';
  if ([...new Set(lijst.map(n => String(n.jaar)))].some(j => blokkeerJaar(j))) return;
  if (!confirm(`Deze Bol-verkopen verwerken in je voorraad?\n\n${tekst}${waarschuwing}`)) return;
  const perEan = new Map(bolPerEan(best, lopendJaar()).map(e => [e.ean, e.jaar]));
  for (const { artikel: a, delta, jaar } of lijst) {
    const j = String(jaar);
    const oud = a.jaren?.[j] || {};
    const verkochtOud = Number(oud.verkocht ?? oudAantal(a, j, 'verkoop')) || 0;
    const vorigEind = a.jaren?.[String(Number(j) - 1)]?.eind;
    // Na 2026 zonder vastgelegde eindstand van vorig jaar is de voorraad nu de stand van dit jaar.
    const eindOud = oud.eind != null ? Number(oud.eind)
      : vorigEind == null && j > OUDE_VELDEN_JAAR && j === String(lopendJaar()) ? Number(a.voorraad) || 0
      : (Number(vorigEind) || 0) + (Number(oud.inkoop) || 0) - verkochtOud + (Number(oud.retour) || 0);
    const voorraadOud = Number(a.voorraad) || 0;
    a.jaren = { ...(a.jaren || {}), [j]: { ...oud, verkocht: verkochtOud + delta, eind: eindOud - delta } };
    if (j === OUDE_VELDEN_JAAR && String(a.verkoop ?? '') === String(verkochtOud)) a.verkoop = verkochtOud + delta;
    if (j === OUDE_VELDEN_JAAR) a.omzet2026 = verkochtOud + delta;
    a.voorraad = voorraadOud - delta;
    a.bolVerwerkt = { ...(a.bolVerwerkt || {}) };
    for (const e of eansVan(a)) a.bolVerwerkt[e] = { ...(a.bolVerwerkt[e] || {}), [j]: perEan.get(e) || 0 };
    legVast({ artikelId: a.id, artikel: a.artikel, van: voorraadOud, naar: a.voorraad, reden: 'Verkoop', notitie: `Bol: ${delta} stuk(s) verwerkt via EAN-koppeling`, bron: 'bol' });
  }
  saveCoversData();
  for (const { artikel: a } of lijst) {
    try { if (!await saveCoverToSupabase(a)) addToPendingQueue(a, 'cover', false); } catch { addToPendingQueue(a, 'cover', false); }
  }
  window.hertekenHuidigePagina?.();
}

export function ontkoppelBolEan(ean) {
  for (const a of state.COVERS || []) {
    const h = eansVan(a);
    if (h.includes(String(ean))) {
      a.ean = h.filter(x => x !== String(ean));
      if (a.bolVerwerkt) { const n = { ...a.bolVerwerkt }; delete n[String(ean)]; a.bolVerwerkt = n; }
    }
  }
  saveCoversData();
  window.hertekenHuidigePagina?.();
}
