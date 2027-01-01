// aicontrole.js — "Vraag AI om controle" op de pagina Controle.
//
// Claude (Sonnet) leest een compact overzicht van de boekingen van het gekozen jaar en wijst aan wat nagekeken moet
// worden: mogelijke dubbele boekingen, privé-uitgaven op zakelijke kosten, buitenlandse software of advertenties die
// nog niet als verlegde btw (4a/4b) zijn gemarkeerd, en grote kosten (vanaf € 450 excl. btw) die misschien op Activa
// (afschrijving) horen. De app controleert elk antwoord zelf: een boekingsnummer moet bestaan en bij het jaar horen,
// een dubbele boeking moet echt dezelfde datum en hetzelfde bedrag hebben, een "verlegd" alleen bij een uitgave
// zonder markering, en "activa" alleen bij een kostenboeking vanaf de grens. De uitkomst is alleen een lijst om na te
// lopen: er wordt niets aangepast en niets opgeslagen.

import { state, btwVerlegdVan } from './storage.js?v=20270101c';
import { esc, fmt, gbCode, isOmzet, weergaveNaam } from './helpers.js?v=20270101c';
import { txVanJaar } from './jaren.js?v=20270101c';
import { vraagAi, leesJson, zorgVoorAi } from './ai.js?v=20270101c';

const el = id => document.getElementById(id);
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

export const ACTIVA_GRENS = 450;     // excl. btw
export const BATCH = 250;            // boekingen per vraag
export const MAX_BOEKINGEN = 1500;   // meer sturen we niet in één keer

export const SOORTEN = {
  dubbel:  { titel: 'Mogelijk dubbel geboekt', icoon: '👯' },
  prive:   { titel: 'Waarschijnlijk privé', icoon: '🏠' },
  verlegd: { titel: 'Buitenlandse dienst zonder verlegde btw', icoon: '🌍' },
  activa:  { titel: 'Groot bedrag: misschien Activa (afschrijving)', icoon: '📦' },
  anders:  { titel: 'Overig', icoon: '🔎' }
};

/** Bedrag zonder btw: bij btw-plichtige boekingen het bedrag min de opgeslagen btw, anders het bedrag zelf (KOR). */
export const bedragExcl = t => r2((Number(t.bedrag) || 0) - (Number(t.btw_bedrag) || 0));

/** Haalt rekeningnummers, e-mailadressen en lange codes uit een omschrijving. */
export function schoon(s) {
  return String(s || '')
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{4}\d{6,}[A-Z0-9]*\b/g, '')      // IBAN
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '')                          // e-mail
    .replace(/\b\d{9,}\b/g, '')                                        // lange nummers
    .replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** Boekingen die in aanmerking komen: alles behalve privé-stortingen/opnames op 600/601 en omzet. */
export function controleBoekingen(tx) {
  return tx
    .filter(t => t && t.id != null && t.datum && !['600', '601'].includes(gbCode(t.gb)))
    .sort((a, b) => String(a.datum).localeCompare(String(b.datum)) || Number(a.id) - Number(b.id));
}

/** Compacte regel per boeking: geen adressen, rekeningnummers of bijlagen. */
export function compacteRegel(t) {
  const naam = schoon(weergaveNaam(t));
  const om = schoon(t.omschr);
  const v = btwVerlegdVan(t.id);
  return {
    id: t.id, d: t.datum, b: r2(t.bedrag), t: t.type, gb: gbCode(t.gb),
    n: naam, ...(om && om !== naam ? { o: om } : {}), ...(v ? { v: v.rubriek } : {})
  };
}

const SYSTEEM = `Je controleert de boekhouding van een Nederlandse eenmanszaak (KOR: geen btw-afdracht, kasstelsel, alles via de bank).
Je krijgt de boekingen van één jaar als JSON-regels met: id, d = datum, b = bedrag, t = soort (uitgave / inkomst / prive_storting), gb = grootboeknummer, n = naam, o = omschrijving, v = al gemarkeerd als verlegde btw (4a of 4b).
Je krijgt ook het grootboekschema. Zoek ALLEEN dit:
1. "dubbel": boekingen met dezelfde datum en hetzelfde bedrag (en dezelfde richting) die dubbel lijken. Geef het id van de boeking die de dubbele is in "id" en het id van de andere in "ander".
2. "prive": uitgaven op een zakelijke kostenrekening die er privé uitzien (supermarkt, horeca, kleding, streaming, sportschool, tankstation zonder zakelijke link, enzovoort). Wees voorzichtig: een inkoop bij een webshop of leverancier is meestal zakelijk.
3. "verlegd": uitgaven aan een buitenlandse partij voor een zakelijke dienst (advertenties als Meta of Google Ads, software of abonnementen als Anthropic, Claude, OpenAI, Adobe, hosting) zonder markering v. Boekingen met v ingevuld sla je over. Geef het "land" (tweeletterige code) van de partij.
4. "activa": kosten (gb 4000 of hoger, niet 7000 inkoop) met een bedrag van 450 of meer die eruitzien als een bedrijfsmiddel dat je moet afschrijven (computer, printer, machine, gereedschap, meubilair) in plaats van directe kosten. Advertenties, abonnementen, verzendkosten, handelsgoederen en diensten zijn geen activa.
Verzin niets; neem alleen op wat je in de gegevens ziet. Twijfel je sterk, laat het weg.
Antwoord met ALLEEN een JSON-array: [{"soort":"dubbel|prive|verlegd|activa","id":nummer,"ander":nummer of null,"land":"NL of ander landcode of null","zekerheid":"hoog|midden|laag","toelichting":"één korte zin in het Nederlands"}]. Geen bevindingen? Antwoord [].`;

export function bouwControleVraag(regels) {
  const schema = (state.GROOTBOEK || []).filter(g => !g.gearchiveerd && !['600', '601'].includes(String(g.nummer))).map(g => `${g.nummer} ${g.naam}`).join('\n');
  return `Grootboekschema:\n${schema}\n\nBoekingen (JSON):\n${JSON.stringify(regels)}`;
}

/**
 * Controleert de antwoorden van AI tegen de echte boekingen. Geeft een lijst bevindingen:
 * { soort, id, ander?, land?, zekerheid, toelichting, bron:'AI' }.
 */
export function valideerBevindingen(ruw, boekingen) {
  if (!Array.isArray(ruw)) return [];
  const perId = new Map(boekingen.map(t => [String(t.id), t]));
  const uit = [], gezien = new Set();
  for (const a of ruw) {
    const soort = String(a?.soort || '');
    const t = perId.get(String(a?.id));
    if (!SOORTEN[soort] || soort === 'anders' || !t) continue;
    const f = { soort, id: t.id, zekerheid: ['hoog', 'midden', 'laag'].includes(a.zekerheid) ? a.zekerheid : 'midden', toelichting: String(a.toelichting || '').slice(0, 160), bron: 'AI' };
    if (soort === 'dubbel') {
      const o = perId.get(String(a.ander));
      if (!o || o === t || o.datum !== t.datum || r2(o.bedrag) !== r2(t.bedrag) || o.type !== t.type) continue;
      f.ander = o.id;
    } else if (soort === 'prive') {
      if (t.type !== 'uitgave' || Number(gbCode(t.gb)) < 4000) continue;
    } else if (soort === 'verlegd') {
      if (t.type !== 'uitgave' || btwVerlegdVan(t.id)) continue;
      const l = String(a.land || '').toUpperCase();
      if (l === 'NL') continue;
      if (/^[A-Z]{2}$/.test(l)) f.land = l;
    } else if (soort === 'activa') {
      if (!(t.type === 'uitgave' || t.type === 'prive_storting') || Number(gbCode(t.gb)) < 4000 || Number(gbCode(t.gb)) >= 7000 || isOmzet(t.gb)) continue;
      if (bedragExcl(t) < ACTIVA_GRENS) continue;
    }
    const sleutel = `${soort}:${t.id}`;
    if (gezien.has(sleutel)) continue;
    gezien.add(sleutel);
    uit.push(f);
  }
  return uit;
}

/** Zeker weten, zonder AI: zelfde datum, bedrag en soort bij ≥ 2 boekingen (eerste blijft, de rest is "dubbel"). */
export function lokaleDubbelen(boekingen) {
  const groepen = new Map();
  for (const t of boekingen) {
    if (!(Number(t.bedrag) > 0)) continue;
    const k = `${t.datum}|${r2(t.bedrag)}|${t.type}`;
    (groepen.get(k) || groepen.set(k, []).get(k)).push(t);
  }
  const uit = [];
  for (const g of groepen.values()) for (const t of g.slice(1)) {
    uit.push({ soort: 'dubbel', id: t.id, ander: g[0].id, zekerheid: 'midden', toelichting: 'Zelfde datum, bedrag en soort.', bron: 'app' });
  }
  return uit;
}

/** Voegt de lokaal gevonden dubbelen toe aan wat AI vond, zonder paren dubbel te tonen. */
export function voegSamen(ai, lokaal) {
  const uit = [...ai];
  const paar = f => [f.id, f.ander].map(String).sort().join('-');
  const bekend = new Set(ai.filter(f => f.soort === 'dubbel').map(paar));
  for (const f of lokaal) if (!bekend.has(paar(f))) { uit.push(f); bekend.add(paar(f)); }
  const rang = { hoog: 0, midden: 1, laag: 2 };
  return uit.sort((a, b) => rang[a.zekerheid] - rang[b.zekerheid]);
}

export async function draaiAiControle(boekingen, voortgang = () => {}) {
  const regels = boekingen.map(compacteRegel);
  let ruw = [];
  for (let s = 0; s < regels.length; s += BATCH) {
    voortgang(`✨ AI kijkt naar boeking ${s + 1} t/m ${Math.min(s + BATCH, regels.length)} van ${regels.length}…`);
    const tekst = await vraagAi({ taak: 'controle', maxTokens: 6000, system: SYSTEEM, inhoud: bouwControleVraag(regels.slice(s, s + BATCH)) });
    const dit = leesJson(tekst);
    if (Array.isArray(dit)) ruw = ruw.concat(dit);
  }
  return voegSamen(valideerBevindingen(ruw, boekingen), lokaleDubbelen(boekingen));
}

// ------------------------------------------------------------------- scherm

let toestand = { bezig: '', fout: '', resultaat: null, jaar: '', weg: new Set(), aantal: 0 };

function txLabel(t) { return `${t.datum} · ${weergaveNaam(t) || '(geen naam)'} · ${fmt(t.bedrag)}`; }

export function renderAiControle() {
  const vak = el('controle-ai');
  if (!vak) return;
  const r = toestand.resultaat;
  const jaar = state.huidigJaar || 'all';
  const alle = r ? r.filter(f => !toestand.weg.has(`${f.soort}:${f.id}`)) : [];
  const perSoort = Object.keys(SOORTEN).map(s => [s, alle.filter(f => f.soort === s)]).filter(([, l]) => l.length);
  vak.innerHTML = `
    <div class="section-head"><div class="eyebrow">✨ AI-controle</div></div>
    <div class="card">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-sm" onclick="vraagAiControle()"${toestand.bezig ? ' disabled' : ''} title="Stuurt per boeking van het gekozen jaar nummer, datum, bedrag, naam, omschrijving, grootboek en btw-markering naar Anthropic. Geen bijlagen, adressen of rekeningnummers.">✨ Vraag AI om controle</button>
        <span class="muted" style="font-size:13px">${toestand.bezig ? esc(toestand.bezig) : `Kijkt naar ${jaar === 'all' ? 'alle jaren' : esc(jaar)}: dubbele boekingen, privé-uitgaven, buitenlandse diensten zonder verlegde btw en grote kosten vanaf ${fmt(ACTIVA_GRENS)}. Er wordt niets aangepast.`}</span>
      </div>
      ${toestand.fout ? `<div class="alert alert-info" style="margin-top:10px">❌ ${esc(toestand.fout)}</div>` : ''}
      ${r ? `<div class="muted" style="font-size:13px;margin:10px 0">${toestand.aantal} boekingen bekeken (${toestand.jaar === 'all' ? 'alle jaren' : esc(toestand.jaar)}). ${alle.length ? `${alle.length} ${alle.length === 1 ? 'punt' : 'punten'} om na te lopen.` : '✓ Geen punten gevonden.'} AI kan zich vergissen: loop de punten zelf na.</div>` : ''}
      ${perSoort.map(([s, lijst]) => `
        <div style="margin-top:12px"><strong>${SOORTEN[s].icoon} ${esc(SOORTEN[s].titel)}</strong> <span class="muted">(${lijst.length})</span></div>
        <div class="ctrl-items">${lijst.map(f => regel(f)).join('')}</div>`).join('')}
    </div>`;
}

function regel(f) {
  const t = state.TX.concat(state.HIST_TX || []).find(x => String(x.id) === String(f.id));
  if (!t) return '';
  const o = f.ander != null ? state.TX.concat(state.HIST_TX || []).find(x => String(x.id) === String(f.ander)) : null;
  const extra = [
    f.land ? `land ${f.land} → ${['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','PL','PT','RO','SK','SI','ES','SE'].includes(f.land) ? '4b (EU)' : '4a (buiten EU)'}` : '',
    f.toelichting,
    f.zekerheid === 'laag' ? '(AI is onzeker)' : '',
    f.bron === 'app' ? '(gevonden door de app)' : ''
  ].filter(Boolean).join(' · ');
  return `<div class="ctrl-item">
      <button class="ctrl-item-main" data-ga="tx:${esc(t.id)}">
        <span class="ctrl-item-label">${esc(txLabel(t))}</span>
        <span class="ctrl-item-sub">${esc(extra)}</span>
        <span class="ctrl-item-ga">Openen om te herstellen →</span>
      </button>
      ${o ? `<div class="ctrl-item-acties"><button class="btn btn-sm btn-ghost" data-ga-tx="${esc(o.id)}" onclick="bewerkBoeking('${esc(o.id)}')" title="${esc(txLabel(o))}">Andere boeking</button></div>` : ''}
      <div class="ctrl-item-acties"><button class="btn btn-sm btn-ghost" onclick="aiControleKlaar('${f.soort}','${esc(t.id)}')">Klaar</button></div>
    </div>`;
}

export function aiControleKlaar(soort, id) { toestand.weg.add(`${soort}:${id}`); renderAiControle(); }

export async function vraagAiControle() {
  if (toestand.bezig) return;
  const jaar = state.huidigJaar || 'all';
  const boekingen = controleBoekingen(txVanJaar(jaar));
  if (!boekingen.length) { toestand = { ...toestand, fout: 'Geen boekingen in deze periode om te controleren.', resultaat: null }; renderAiControle(); return; }
  if (boekingen.length > MAX_BOEKINGEN) { toestand = { ...toestand, fout: `Dat zijn ${boekingen.length} boekingen; kies eerst één jaar (maximaal ${MAX_BOEKINGEN} per controle).`, resultaat: null }; renderAiControle(); return; }
  if (!(await zorgVoorAi('controle'))) return;
  toestand = { bezig: '✨ AI start…', fout: '', resultaat: null, jaar, weg: new Set(), aantal: boekingen.length };
  renderAiControle();
  try {
    const res = await draaiAiControle(boekingen, t => { toestand.bezig = t; renderAiControle(); });
    toestand = { ...toestand, bezig: '', resultaat: res };
  } catch (e) {
    toestand = { ...toestand, bezig: '', fout: e.message || 'AI-controle mislukte' };
  }
  renderAiControle();
}

window.vraagAiControle = vraagAiControle;
window.aiControleKlaar = aiControleKlaar;
window.renderAiControle = renderAiControle;
