// home.js — de startpagina: een portaal met tegels naar de hoofdonderdelen.
//
// Dit is bewust GEEN financieel overzicht. Dat is de pagina 'Overzicht'
// (dashboard.js), die ongewijzigd blijft bestaan als onderdeel van de
// administratie. Home is het startpunt na inloggen: waar wil ik heen?
//
// De tegels tonen hooguit een paar cijfers om te laten zien of er aandacht
// nodig is. Alle gebruikte functies zijn alleen-lezend; deze module wijzigt
// nooit data.

import { draaiControles } from './controle.js?v=20261230g';
import { factuurSamenvatting } from './facturen.js?v=20261230g';
import { esc, fmt } from './helpers.js?v=20261230g';
import { filamentOnderMinimum } from './filament.js?v=20261230g';
import { standaardMinVoorraad, state, bedrijfsNaam } from './storage.js?v=20261230g';
import { telInbox } from './bankinbox.js?v=20261230g';
import { onverwerkteInkoop } from './artikelregels.js?v=20261230g';
import { nogTeVerwerken } from './bolartikelen.js?v=20261230g';
import { leesBestellingen } from './bol.js?v=20261230g';
import { berekenJaarMetrics, berekenBanksaldo, vorigJaarMetrics, berekenVoorraad, kpi, kpiTrend } from './dashboard.js?v=20261230g';
import { txVanJaar, lopendJaar } from './jaren.js?v=20261230g';
import { charts, cssVar, dc, baseOpts, lijn } from './charts.js?v=20261230g';
import { korStatus, korExtraRegel, korKaartPlek } from './kor.js?v=20261230g';
import { leesBolFacturen, perMaand } from './bol-facturen.js?v=20261230g';
import { backupHerinnering, verbergBackupHerinnering } from './backupstatus.js?v=20261230g';
import { totaalBonnetjes } from './bonnetjes.js?v=20261230g';
import { fmtKort, isInkomst, isOmzet, ddmm, weergaveNaam } from './helpers.js?v=20261230g';

const el = id => document.getElementById(id);

// ─── Bol-verkopen die nog niet in de voorraad staan ───────────────────────

/** Zuivere telling uit nogTeVerwerken(): artikelen en stuks (alleen wat erbij komt) die nog wachten. */
export function bolWachtTelling(nieuw) {
  const lijst = (nieuw || []).filter(n => Number(n.delta) > 0);
  return { artikelen: lijst.length, stuks: lijst.reduce((s, n) => s + Number(n.delta), 0) };
}

// De bestellingen komen uit Supabase en zijn groot: een paar minuten onthouden, zodat Home snel blijft.
let bolCache = { t: 0, best: null };
async function bolBestellingenKort() {
  if (bolCache.best && Date.now() - bolCache.t < 5 * 60 * 1000) return bolCache.best;
  const best = await leesBestellingen();
  bolCache = { t: Date.now(), best };
  return best;
}
export function wisBolCache() { bolCache = { t: 0, best: null }; }
if (typeof window !== 'undefined') window.wisBolHomeCache = wisBolCache;

// ─── Kleine, alleen-lezende tellers ────────────────────────────────────────

/**
 * Zuivere telling, met dezelfde regels als de statusbalk op de pagina Voorraad:
 * geen vastgelegde voorraad = niet meegeteld, 0 of minder = op, tot en met het
 * minimum (eigen minimum, anders de standaard uit Beheer) = onder minimum.
 */
export function voorraadTelling(artikelen, standaardMin) {
  const drempel = c => (c.minVoorraad != null && c.minVoorraad !== '' ? Number(c.minVoorraad) : standaardMin);
  let op = 0, bijna = 0;
  for (const c of artikelen || []) {
    if (c.voorraad == null) continue;           // niet vastgelegd (zoals 'onbekend' op de pagina Voorraad)
    const v = Number(c.voorraad);
    if (Number.isNaN(v)) continue;
    if (v <= 0) op++;
    else if (v <= drempel(c)) bijna++;
  }
  return { totaal: (artikelen || []).length, op, bijna };
}

function voorraadStand() {
  return voorraadTelling(state.COVERS || [], standaardMinVoorraad());
}

function controleStand() {
  try {
    const regels = draaiControles();
    return {
      fout: regels.filter(r => r.ernst === 'fout' && !r.ok).length,
      waarschuwing: regels.filter(r => r.ernst === 'waarschuwing' && !r.ok).length
    };
  } catch (e) {
    // Een kapotte controle mag de startpagina niet meeslepen.
    console.error('Controles konden niet worden gedraaid voor de startpagina:', e);
    return null;
  }
}

function hnviStand() {
  const loten = state.HNVI_LOTS || [];
  return {
    voorraad: loten.filter(l => l.status === 'voorraad').length,
    totaal: loten.length
  };
}

function boekingenStand() {
  return { jaar: (state.TX || []).length, historisch: (state.HIST_TX || []).length };
}

// ─── Cijfertegels en jaarvergelijk ─────────────────────────────────────────
// Alleen-lezen. De cijfers komen uit dezelfde functies als de pagina
// Overzicht, zodat Home en Overzicht nooit verschillende bedragen tonen.

function homeJaar() {
  const j = String(state.huidigJaar);
  return /^\d{4}$/.test(j) ? j : String(lopendJaar());
}

function kpiRij(jaar) {
  try {
    const m = berekenJaarMetrics(jaar, txVanJaar(jaar));
    const vorig = vorigJaarMetrics(jaar);
    const winst = m.omzet - m.kosten;
    const bank = berekenBanksaldo(jaar);
    const groei = (nu, toen) =>
      (vorig && Number.isFinite(toen) && toen !== 0) ? ((nu - toen) / Math.abs(toen)) * 100 : NaN;
    const pas = `<div class="bankpas-stack"><div class="bankpas" aria-label="Bankrekening">
      <div class="bankpas-top"><span class="bankpas-merk">${esc(bedrijfsNaam() || 'Administratie')}</span>
        <svg class="bankpas-nfc" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 8c2.5 2.5 2.5 5.5 0 8"/><path d="M12 5c4.5 4 4.5 10 0 14"/><path d="M16 2.5c6.5 5.5 6.5 13.500 0 19"/></svg></div>
      <div class="bankpas-chip"></div>
      <div><div class="bankpas-saldo-label">Saldo</div>
      <div class="bankpas-saldo${bank.saldo !== null && bank.saldo < 0 ? ' neg' : ''}">${bank.saldo === null ? '\u2014' : fmt(bank.saldo)}</div></div>
      <div class="bankpas-voet"><span class="bankpas-nr">\u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022</span><span>${esc(bank.label || 'Zakelijke rekening')}</span></div>
    </div></div>`;
    return `<div class="home-top">` + pas + `<div class="kpi-grid home-kpi-rij">` +
      kpi(`Omzet ${jaar}`, fmt(m.omzet), 'pos', `Eigen verkoop ${fmt(m.omzXt)} \u00b7 Bol ${fmt(m.omzBol)}`, '',
          { icoon: 'omzet', trend: kpiTrend(groei(m.omzet, vorig?.omzet), true), primair: true }) +
      kpi('Totale kosten', fmt(m.kosten), 'neg', '', '',
          { icoon: 'kosten', trend: kpiTrend(groei(m.kosten, vorig?.kosten), false) }) +
      kpi('Netto resultaat', fmt(winst), winst >= 0 ? 'pos' : 'neg',
          m.omzet > 0 ? `kasresultaat \u00b7 marge ${Math.round(winst / m.omzet * 100)}%` : '', '',
          { icoon: 'winst', trend: kpiTrend(groei(winst, vorig ? vorig.omzet - vorig.kosten : NaN), true) }) +
      kpi('Banksaldo', bank.saldo === null ? '\u2014' : fmt(bank.saldo), bank.saldo !== null && bank.saldo < 0 ? 'neg' : '', bank.label, '',
          { icoon: 'bank' }) +
      `</div></div>`;
  } catch (e) {
    console.error('Cijfertegels voor Home konden niet worden berekend:', e);
    return '';
  }
}

const MND = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

/** Omzet per maand, opgeteld. Zelfde omzetdefinitie als de tegel Omzet. */
function omzetOpgeteld(jaar, tot = 12) {
  const alle = [...(state.HIST_TX || []), ...(state.TX || [])]
    .filter(t => t.datum && t.datum.startsWith(jaar) && isInkomst(t) && isOmzet(t.gb));
  const perMaand = Array(12).fill(0);
  for (const t of alle) perMaand[Number(t.datum.slice(5, 7)) - 1] += t.bedrag;
  let som = 0;
  return perMaand.map((v, i) => (i < tot ? (som += v) : null));
}

function tekenJaarVergelijk(jaar) {
  const canvas = document.getElementById('c-home-jaren');
  if (!canvas || typeof Chart === 'undefined') return;
  dc('c-home-jaren');
  const vorigJaar = String(Number(jaar) - 1);
  const tot = jaar === String(lopendJaar()) ? new Date().getMonth() + 1 : 12;
  const dit = omzetOpgeteld(jaar, tot);
  const toen = omzetOpgeteld(vorigJaar);
  const heeftVorig = toen.some(v => v);
  const sets = [lijn(jaar, dit, cssVar('--chart-revenue'), { punten: false })];
  if (heeftVorig) {
    const s = lijn(vorigJaar, toen, cssVar('--text-muted'), { vulling: false, punten: false });
    s.borderDash = [5, 5]; s.borderWidth = 1.6;
    sets.push(s);
  }
  charts['c-home-jaren'] = new Chart(canvas, {
    type: 'line',
    data: { labels: MND, datasets: sets },
    options: baseOpts({
      legend: heeftVorig, yFmt: fmtKort,
      tooltipFmt: ctx => ` ${ctx.dataset.label}: ${fmt(ctx.parsed.y)}`
    })
  });
}

function bijzakenBalk(fac) {
  try {
    const vrd = berekenVoorraad();
    const open = f => `${f.aantal} open${f.teLaat ? ` \u00b7 ${f.teLaat} te laat` : ''}`;
    return `<div class="kpi-grid home-kpi-rij">` +
      kpi('Voorraadwaarde', fmt(vrd.waarde), '', `Artikelen ${fmt(vrd.coversWaarde)} \u00b7 Veiling ${fmt(vrd.lotenWaarde)}`, ' kpi--secondary') +
      kpi('Te ontvangen', fmt(fac.debiteuren.bedrag), '', open(fac.debiteuren), ' kpi--secondary') +
      kpi('Te betalen', fmt(fac.crediteuren.bedrag), '', open(fac.crediteuren), ' kpi--secondary') +
      `</div>`;
  } catch (e) {
    console.error('Bijzaken-balk voor Home kon niet worden berekend:', e);
    return '';
  }
}

function recenteBoekingen() {
  const rijen = [...(state.TX || [])]
    .filter(t => t.datum)
    .sort((a, b) => (a.datum < b.datum ? 1 : a.datum > b.datum ? -1 : 0))
    .slice(0, 8);
  if (!rijen.length) return '<div class="muted" style="font-size:13px">Nog geen boekingen.</div>';
  return `<table class="tbl-compact"><tbody>${rijen.map(t => {
    const plus = isInkomst(t) || t.type === 'prive_storting';
    return `<tr class="row-click" onclick="gaNaar('dagboeken')">
      <td style="width:54px;color:var(--text-muted)">${esc(ddmm(t.datum))}</td>
      <td class="td-trunc">${esc(weergaveNaam(t))}</td>
      <td class="td-num ${plus ? 'pos' : 'neg'}">${plus ? '+' : '\u2013'}${fmt(t.bedrag)}</td></tr>`;
  }).join('')}</tbody></table>`;
}


// ─── Aandachtsbalk, KOR-meter en Bol per maand (alleen lezen) ──────────────

function groet() {
  const u = new Date().getHours();
  return u < 6 ? 'Goedenacht' : u < 12 ? 'Goedemorgen' : u < 18 ? 'Goedemiddag' : 'Goedenavond';
}

/** Zet de tekst en de knop van de aandachtsbalk op basis van de lijst met punten. */
function zetBanner(punten) {
  const t = document.getElementById('hb-tekst'), k = document.getElementById('hb-knop');
  if (!t || !k) return;
  if (!punten.length) {
    t.textContent = 'Alles is op orde: geen openstaande punten.';
    k.style.display = 'none';
    return;
  }
  t.textContent = `${punten.length} ${punten.length === 1 ? 'punt vraagt' : 'punten vragen'} aandacht: ${punten.map(p => p.tekst).join(' \u00b7 ')}.`;
  k.style.display = '';
  k.textContent = punten[0].knop;
  k.setAttribute('onclick', punten[0].actie);
}

function aandachtsBalk() {
  return `<div class="home-banner">
    <div>
      <h2>${groet()}${bedrijfsNaam() ? `, <em>${esc(bedrijfsNaam())}</em>` : ''}</h2>
      <p id="hb-tekst">Even kijken wat er klaarstaat\u2026</p>
    </div>
    <button type="button" class="banner-knop" id="hb-knop" style="display:none"></button>
  </div>`;
}

function korKaart(jaar) {
  try {
    const k = korStatus(jaar);
    const pct = Math.max(0, Math.min(100, Math.round(k.pct * 100)));
    const tekst = k.niveau === 'over' ? 'Boven de KOR-grens'
      : k.voorOver ? 'Let op: v\u00f3\u00f3r retouren boven de grens' : k.niveau === 'let-op' ? 'Let op: de grens komt in zicht' : 'Ruim onder de grens';
    return `<div class="card">
      <div style="font-weight:600">KOR-meter ${esc(String(jaar))}</div>
      <div class="muted" style="font-size:13px">Wat klanten betaalden, na retouren, tegenover de grens van ${fmt(k.grens)}</div>
      <div class="kor-meter-groot" style="margin-top:10px">${fmt(k.omzet)}</div>
      <div class="kor-meter-balk ${k.niveau === 'ok' ? '' : k.niveau}"><span style="width:${pct}%"></span></div>
      <div style="display:flex;justify-content:space-between;font-size:13px;gap:8px;flex-wrap:wrap">
        <span>${pct}% \u00b7 ${k.ruimte >= 0 ? `nog ${fmt(k.ruimte)} ruimte` : `${fmt(-k.ruimte)} erboven`}</span>
        <span class="muted">${esc(tekst)}${k.prognose !== null ? ` \u00b7 prognose jaareinde ${fmt(k.prognose)}` : ''}</span>
      </div>
      ${korExtraRegel(k)}
      <button type="button" class="btn btn-sm" style="margin-top:8px" onclick="nav('btw')">Opbouw per maand \u2192</button></div>`;
  } catch (e) {
    console.error('KOR-meter kon niet worden berekend:', e);
    return '';
  }
}

function bolKaartLeeg() {
  return `<div class="card" id="home-bol">
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <span style="font-weight:600">Bol.com per maand</span>
      <button type="button" class="btn-details" onclick="gaNaar('bol')">Bol.com \u2192</button>
    </div>
    <div class="muted" style="font-size:13px">Omzet (balk) en wat Bol uitbetaalde (gevuld)</div>
    <div id="home-bol-inhoud" class="muted" style="font-size:13px;margin-top:10px">Laden\u2026</div></div>`;
}

async function vulBolKaart() {
  const doel = document.getElementById('home-bol-inhoud');
  if (!doel) return;
  let lijst = [];
  try { lijst = (await leesBolFacturen()) || []; } catch { lijst = []; }
  const ids = new Set(lijst.map(f => String(f.id)));
  for (const [id, m] of Object.entries(state.BOL_MAAND || {})) {
    if (ids.has(String(id))) continue;
    lijst.push({ id, account: '1', maand: m.maand, omzet: m.omzet, commissie: m.commissie, overig: m.overig,
      netto: Math.round((m.omzet - m.commissie - m.overig) * 100) / 100, uitbetaling: m.uitbetaling, klopt: true });
  }
  const rijen = perMaand(lijst).filter(r => r.omzet > 0).slice(0, 6).reverse();
  if (!document.getElementById('home-bol-inhoud')) return;
  if (!rijen.length) { doel.textContent = 'Nog geen Bol-facturen ingelezen.'; return; }
  const max = Math.max(...rijen.map(r => r.omzet));
  doel.className = '';
  doel.innerHTML = `<div class="pb-bars">${rijen.map(r => {
    const hoogte = Math.max(8, Math.round(r.omzet / max * 100));
    const vul = Math.max(0, Math.min(100, Math.round(Math.max(0, r.uitbetaling) / r.omzet * 100)));
    return `<div class="pb-bar" title="${esc(r.maand)}: omzet ${fmt(r.omzet)}, uitbetaald ${fmt(r.uitbetaling)}">
      <div class="pb-pill" style="height:${hoogte}%"><div class="pb-vul" style="height:${vul}%"></div></div>
      <span class="pb-lbl">${esc(MND[Number(r.maand.slice(5)) - 1] || r.maand)}</span></div>`;
  }).join('')}</div>
  <div class="pb-legenda"><span><i style="background:rgba(127,127,160,.4)"></i>Omzet</span><span><i style="background:var(--chart-revenue)"></i>Uitbetaald (incl. btw)</span></div>`;
}

// ─── Tegel ─────────────────────────────────────────────────────────────────

/**
 * Eén tegel. `pagina` is een route uit ui.js; `actie` is een globale functie
 * voor tegels die een modal openen in plaats van te navigeren.
 */
function tegel({ titel, uitleg, icoon, pagina, actie, regels = [], nadruk = null }) {
  const doel = pagina
    ? `onclick="gaNaar('${pagina}')"`
    : `onclick="${actie}"`;
  const merk = nadruk
    ? `<span class="home-tegel-merk home-tegel-merk-${nadruk.soort}">${esc(nadruk.tekst)}</span>`
    : '';
  const detail = regels.length
    ? `<div class="home-tegel-regels">${regels.map(r => `<span>${esc(r)}</span>`).join('')}</div>`
    : '';

  return `
    <button type="button" class="home-tegel" ${doel}
            aria-label="${esc(titel)}${uitleg ? ' — ' + esc(uitleg) : ''}">
      <span class="home-tegel-kop">
        <span class="home-tegel-icoon">${icoon}</span>
        ${merk}
      </span>
      <span class="home-tegel-titel">${esc(titel)}</span>
      <span class="home-tegel-uitleg">${esc(uitleg)}</span>
      ${detail}
    </button>`;
}

const I = {
  boekhouding: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/></svg>',
  facturen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 2H6a2 2 0 00-2 2v16l3-2 3 2 3-2 3 2V8z"/><path d="M14 2v6h6"/><path d="M8 12h6M8 16h4"/></svg>',
  voorraad: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>',
  belasting: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  hnvi: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 7l9-4 9 4-9 4-9-4z"/><path d="M3 12l9 4 9-4"/><path d="M3 17l9 4 9-4"/></svg>',
  beheer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 008 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H2a2 2 0 110-4h.09A1.65 1.65 0 004.6 8a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 3.68 1.65 1.65 0 0010 2.17V2a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0020.32 8v0a1.65 1.65 0 001.51 1H22a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>'
};

// ─── Snelle start ───────────────────────────────────────────────────

const SNEL_WEG = 'xtenate_snelle_start_weg';
const SNEL_BTW = 'xtenate_snelle_start_btw';
const leesVlag = k => { try { return localStorage.getItem(k) === '1'; } catch { return false; } };
const zetVlag = (k, w) => { try { if (w) localStorage.setItem(k, '1'); else localStorage.removeItem(k); } catch { /* niet erg */ } };

/** De drie stappen voor een nieuwe gebruiker. "Klaar" volgt uit wat er al is: boekingen, bijlagen, of de stap bezocht. */
export function snelleStartStappen() {
  return [
    { nr: 1, tekst: 'Bank importeren', klaar: (state.TX || []).length > 0, actie: "gaNaar('bankimport')" },
    { nr: 2, tekst: 'Bonnen scannen', klaar: totaalBonnetjes() > 0, actie: 'openBonScan()' },
    { nr: 3, tekst: 'BTW en Controle checken', klaar: leesVlag(SNEL_BTW), actie: "zetSnelleStartBtw();gaNaar('btw')" }
  ];
}

export function snelleStartKaart() {
  if (leesVlag(SNEL_WEG)) {
    return `<div style="margin:0 0 12px"><button type="button" class="btn-details" onclick="toonSnelleStart()">Snelle start weer tonen</button></div>`;
  }
  const stappen = snelleStartStappen();
  return `<div class="card snelle-start" id="home-snelle-start">
      <div class="snelle-start-kop">
        <div><strong>Snelle start</strong> <span class="muted" style="font-size:13px">drie stappen om op gang te komen</span></div>
        <button type="button" class="btn-details" onclick="verbergSnelleStart()" aria-label="Snelle start verbergen">Verbergen ✕</button>
      </div>
      <ol>${stappen.map(s => `<li class="${s.klaar ? 'klaar' : ''}"><button type="button" onclick="${s.actie}"><span class="stap-nr">${s.klaar ? '✓' : s.nr}</span>${esc(s.tekst)} \u2192</button></li>`).join('')}</ol>
      <div class="muted" style="font-size:13px;margin-top:8px">Stap 3: kijk eerst bij BTW naar de kwartaaloverzichten, en loop daarna de punten bij <button type="button" class="btn-details" onclick="zetSnelleStartBtw();gaNaar('controle')">Controle \u2192</button></div>
    </div>`;
}

window.verbergSnelleStart = () => { zetVlag(SNEL_WEG, true); renderPortaal(); };
window.toonSnelleStart = () => { zetVlag(SNEL_WEG, false); renderPortaal(); };
window.zetSnelleStartBtw = () => zetVlag(SNEL_BTW, true);

// ─── Back-upherinnering ─────────────────────────────────────────────────────
// Alleen de lokale downloads (Excel-export, Boekhouder-pakket) tellen mee; zie backupstatus.js.

const fmtDatumNl = iso => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;

export function backupKaart(nu = new Date()) {
  const h = backupHerinnering(nu);
  if (!h.toon) return '';
  const jaar = homeJaar();
  const tekst = h.dagen === null
    ? 'Je hebt nog geen reservekopie op dit apparaat gedownload.'
    : `Je laatste reservekopie op dit apparaat is ${h.dagen} dagen oud (${fmtDatumNl(h.laatste)}).`;
  return `<div class="card back-up-herinnering" id="home-backup">
      <div class="snelle-start-kop">
        <div><strong>Reservekopie maken?</strong> <span class="muted" style="font-size:13px">${esc(tekst)} Een Excel-kopie van ${esc(jaar)} bewaart je cijfers ook buiten de cloud.</span></div>
        <span style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary btn-sm" onclick="downloadBackupVanHome()">Reservekopie downloaden</button>
          <button type="button" class="btn-details" onclick="verbergBackupMelding()" aria-label="Herinnering verbergen">Later \u2715</button>
        </span>
      </div>
    </div>`;
}

window.verbergBackupMelding = () => { verbergBackupHerinnering(); renderPortaal(); };
window.downloadBackupVanHome = async () => {
  try {
    const { exporteerNaarExcel } = await import('./export.js?v=20261230g');
    exporteerNaarExcel(homeJaar());   // noteert zelf de datum van de download
  } catch (e) {
    console.error('Reservekopie downloaden mislukt:', e);
    window.alert('De reservekopie kon niet worden gemaakt. Probeer het via Beheer, of ververs de pagina en probeer het opnieuw.');
    return;
  }
  renderPortaal();
};

// ─── Renderen ──────────────────────────────────────────────────────────────

export function renderPortaal() {
  const doel = el('home-inhoud');
  if (!doel) return;

  const fac = factuurSamenvatting();
  const vrd = voorraadStand();
  const ctr = controleStand();
  const hn = hnviStand();
  const bk = boekingenStand();
  const jaar = homeJaar();

  const open = fac.debiteuren.aantal + fac.crediteuren.aantal;
  const teLaat = fac.debiteuren.teLaat + fac.crediteuren.teLaat;
  const ctrlTekst = ctr
    ? (ctr.fout + ctr.waarschuwing === 0 ? 'Controle: alles in orde' : `Controle: ${ctr.fout} fout \u00b7 ${ctr.waarschuwing} aandachtspunt${ctr.waarschuwing === 1 ? '' : 'en'}`)
    : 'Controle niet beschikbaar';

  const tegels = [
    tegel({
      titel: 'Bank en facturen', uitleg: 'Bank, inkoop- en verkoopfacturen, vaste posten', icoon: I.facturen,
      pagina: 'bank',
      nadruk: teLaat > 0 ? { soort: 'fout', tekst: `${teLaat} te laat` }
        : (open > 0 ? { soort: 'info', tekst: `${open} open` } : null),
      regels: open ? [`Te ontvangen ${fmt(fac.debiteuren.bedrag)}`, `Te betalen ${fmt(fac.crediteuren.bedrag)}`] : ['Niets openstaand']
    }),
    tegel({
      titel: 'Relaties', uitleg: 'Klanten en leveranciers met hun facturen', icoon: I.boekhouding,
      pagina: 'debiteuren',
      regels: [`${fac.debiteuren.aantal} open bij klanten`, `${fac.crediteuren.aantal} open bij leveranciers`]
    }),
    tegel({
      titel: 'Handel en voorraad', uitleg: 'Bol, voorraad, veiling en veilingkavels', icoon: I.voorraad,
      // Is er iets onder het minimum, dan opent de tegel meteen die lijst; anders gewoon de pagina Voorraad.
      ...(vrd.op + vrd.bijna > 0 ? { actie: "toonVoorraadStatus('onder')" } : { pagina: 'voorraad' }),
      nadruk: vrd.op + vrd.bijna > 0
        ? { soort: vrd.op > 0 ? 'waarschuwing' : 'info', tekst: `${vrd.op + vrd.bijna} onder minimum` }
        : null,
      regels: [vrd.op + vrd.bijna > 0
        ? `${vrd.bijna} bijna op \u00b7 ${vrd.op} uitverkocht`
        : `${vrd.totaal} artikelen`, `${hn.voorraad} veilingkavels in voorraad`]
    }),
    tegel({
      titel: 'Overzichten', uitleg: 'Resultaat, perioden en grootboek', icoon: I.boekhouding,
      pagina: 'overzicht',
      regels: [`${bk.jaar} boekingen dit jaar`, `${bk.historisch} historisch`]
    }),
    tegel({
      titel: 'Belasting en aangifte', uitleg: 'Inkomstenbelasting, jaarafsluiting, uren en kilometers', icoon: I.belasting,
      pagina: 'jaarafsluiting',
      regels: [`Boekjaar ${state.huidigJaar}`, 'Jaarafsluiting met controlelijst']
    }),
    tegel({
      titel: 'Beheer', uitleg: 'Controle, import, back-up en onderhoud', icoon: I.beheer,
      pagina: 'beheer',
      nadruk: ctr && ctr.fout > 0 ? { soort: 'fout', tekst: `${ctr.fout} te doen` }
        : (ctr && ctr.waarschuwing > 0 ? { soort: 'waarschuwing', tekst: `${ctr.waarschuwing} let op` } : null),
      regels: [ctrlTekst]
    })
  ].join('');

  const taak = (tekst, pagina) => `<li><button type="button" class="btn-details" onclick="gaNaar('${pagina}')">${esc(tekst)} \u2192</button></li>`;
  const taken = [];
  if (teLaat > 0) taken.push(taak(`${teLaat} factuur${teLaat === 1 ? '' : 'en'} te laat`, 'inkoopfacturen'));
  const openInkoop = onverwerkteInkoop(String(state.huidigJaar));
  const filOp = filamentOnderMinimum().length;
  if (filOp > 0) taken.push(taak(`${filOp} grondstof${filOp === 1 ? '' : 'fen'} bijna op`, 'filament'));
  if (openInkoop > 0) taken.push(`<li><button type="button" class="btn-details" onclick="openInkoopLijst()">${openInkoop} inkoopbetaling${openInkoop === 1 ? '' : 'en'} zonder artikelen \u2192</button></li>`);
  if (ctr && ctr.fout > 0) taken.push(taak(`${ctr.fout} fout${ctr.fout === 1 ? '' : 'en'} in de controle`, 'controle'));
  if (ctr && ctr.waarschuwing > 0) taken.push(taak(`${ctr.waarschuwing} aandachtspunt${ctr.waarschuwing === 1 ? '' : 'en'} in de controle`, 'controle'));

  doel.innerHTML = `
    ${backupKaart()}
    ${snelleStartKaart()}
    ${aandachtsBalk()}
    ${kpiRij(jaar)}
    <div class="card" id="home-todo" style="margin-bottom:16px;padding:14px 18px">
      <div style="font-weight:600;margin-bottom:6px">Nog te doen</div>
      <ul id="home-todo-lijst" style="margin:0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:8px">${taken.join('')}</ul>
      <div id="home-todo-leeg" class="muted" style="font-size:14px;display:${taken.length ? 'none' : 'block'}">Alles op orde.</div>
    </div>
    ${bijzakenBalk(fac)}
    <div class="home-twee">${korKaartPlek('home', jaar, korKaart)}${bolKaartLeeg()}</div>
    <div class="home-twee">
      <div class="card home-jaren">
        <div style="font-weight:600">Omzet, opgeteld per maand</div>
        <div class="muted" style="font-size:13px;margin-bottom:8px">${esc(jaar)} tegenover het jaar ervoor</div>
        <div class="chart-box"><canvas id="c-home-jaren" role="img" aria-label="Omzet opgeteld per maand, dit jaar tegenover vorig jaar"></canvas></div>
      </div>
      <div class="card home-recent">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px">
          <span style="font-weight:600">Recente boekingen</span>
          <button type="button" class="btn-details" onclick="gaNaar('dagboeken')">Alle boekingen \u2192</button>
        </div>
        ${recenteBoekingen()}
      </div>
    </div>
    <div class="home-tegels">${tegels}</div>`;
  tekenJaarVergelijk(jaar);

  const punten = [];
  if (teLaat > 0) punten.push({ tekst: `${teLaat} factuur${teLaat === 1 ? '' : 'en'} te laat`, knop: 'Bekijk facturen', actie: "gaNaar('inkoopfacturen')" });
  if (openInkoop > 0) punten.push({ tekst: `${openInkoop} inkoopbetaling${openInkoop === 1 ? '' : 'en'} zonder artikelen`, knop: 'Artikelen koppelen', actie: 'openInkoopLijst()' });
  if (ctr && ctr.fout > 0) punten.push({ tekst: `${ctr.fout} fout${ctr.fout === 1 ? '' : 'en'} in de controle`, knop: 'Naar de controle', actie: "gaNaar('controle')" });
  if (vrd.op + vrd.bijna > 0) {
    const n = vrd.op + vrd.bijna;
    punten.push({
      tekst: `${n} artikel${n === 1 ? '' : 'en'} onder het minimum${vrd.op ? ` (${vrd.op} uitverkocht)` : ''}`,
      knop: 'Bekijk wat je moet bijbestellen',
      actie: "toonVoorraadStatus('onder')"
    });
  }
  zetBanner(punten);
  vulBolKaart();

  // Nieuwe Bol-verkopen: ook uit Supabase, dus pas daarna. Alleen gekoppelde artikelen tellen mee.
  bolBestellingenKort().then(best => {
    const t = bolWachtTelling(nogTeVerwerken(best));
    if (!t.stuks || document.getElementById('home-todo-bol')) return;
    const lijst = document.getElementById('home-todo-lijst');
    if (!lijst) return;
    const tekst = `${t.stuks} nieuwe Bol-${t.stuks === 1 ? 'verkoop' : 'verkopen'} (${t.artikelen} artikel${t.artikelen === 1 ? '' : 'en'}) wachten op je voorraad`;
    lijst.insertAdjacentHTML('afterbegin', taak(tekst, 'bol').replace('<li>', '<li id="home-todo-bol">'));
    const leeg = document.getElementById('home-todo-leeg');
    if (leeg) leeg.style.display = 'none';
    punten.unshift({ tekst, knop: 'Naar Bol.com', actie: "gaNaar('bol')" });
    zetBanner(punten);
  }).catch(() => { /* geen Bol-gegevens of geen verbinding: dan geen melding */ });

  // De bank-inbox komt uit Supabase en wordt daarom pas daarna toegevoegd.
  telInbox().then(n => {
    if (document.getElementById('home-todo-inbox')) return;
    const lijst = document.getElementById('home-todo-lijst');
    if (!lijst || !n) return;
    lijst.insertAdjacentHTML('afterbegin', taak(`${n} nieuwe bankregel${n === 1 ? '' : 's'} in de inbox`, 'bank').replace('<li>', '<li id="home-todo-inbox">'));
    const leeg = document.getElementById('home-todo-leeg');
    if (leeg) leeg.style.display = 'none';
    punten.unshift({ tekst: `${n} nieuwe bankregel${n === 1 ? '' : 's'} in de inbox`, knop: 'Naar de bank', actie: "gaNaar('bank')" });
    zetBanner(punten);
  });
}
