// toegangbeheer.js — Beheer: de aanvragen van "Toegang aanvragen" (inlogscherm) bekijken en afhandelen.
//
// De lijst komt uit de Edge Function `toegang` en is alleen voor jouw account (EIGENAAR_EMAIL). Een aanvraag afhandelen
// betekent hier alleen: markeren als afgehandeld of afgewezen. Het account zelf maak je in Supabase aan
// (Authentication, Users, Add user, Create new user met wachtwoord en Auto Confirm).

import { getClient } from './supabase.js?v=20261212n';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js?v=20261212n';
import { esc } from './helpers.js?v=20261212n';

const el = id => document.getElementById(id);

/** Alleen voor tests: levert het token zonder echte Supabase-client. */
export const toegangTestHaak = { token: null };

async function roep(body) {
  let token = toegangTestHaak.token;
  if (!token) {
    const sb = await getClient();
    const { data } = await sb.auth.getSession();
    token = data?.session?.access_token;
  }
  if (!token) throw new Error('Je bent niet ingelogd.');
  const res = await fetch(`${SUPABASE_URL}/functions/v1/toegang`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: SUPABASE_PUBLISHABLE_KEY },
    body: JSON.stringify(body)
  });
  let antwoord = {};
  try { antwoord = await res.json(); } catch { /* geen json */ }
  if (!res.ok || !antwoord.ok) {
    const code = antwoord?.error?.code;
    throw new Error(code === 'niet_toegestaan' ? 'Dit account staat niet in het secret EIGENAAR_EMAIL.'
      : code === 'niet_ingelogd' ? 'Je bent niet ingelogd.'
      : res.status === 404 ? 'De functie toegang is nog niet uitgerold in Supabase.'
      : 'De gegevens konden niet worden opgehaald.');
  }
  return antwoord;
}

const STATUS_TEKST = { open: 'Open', afgehandeld: 'Afgehandeld', afgewezen: 'Afgewezen' };
const fmtTijd = iso => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };

/** De rijen als HTML; alles wat een bezoeker heeft ingevuld wordt geëscaped. */
export function aanvragenHtml(lijst) {
  if (!lijst.length) return '<p class="muted">Er zijn geen aanvragen.</p>';
  return `<div class="table-wrap"><table class="tbl-compact"><thead><tr><th>Wanneer</th><th>Naam</th><th>E-mail</th><th>Reden</th><th>Status</th><th></th></tr></thead><tbody>${lijst.map(a => `
    <tr${a.status !== 'open' ? ' style="opacity:.6"' : ''}>
      <td class="muted" style="white-space:nowrap">${esc(fmtTijd(a.gemaakt))}${a.mail_verzonden ? '' : ' <span title="De mailmelding is niet verstuurd; alleen deze lijst heeft de aanvraag">⚠️</span>'}</td>
      <td>${esc(a.naam)}</td>
      <td><a href="mailto:${esc(a.email)}">${esc(a.email)}</a></td>
      <td style="white-space:pre-wrap;max-width:260px">${esc(a.reden)}</td>
      <td>${esc(STATUS_TEKST[a.status] || a.status)}</td>
      <td style="text-align:right;white-space:nowrap">${a.status === 'open'
        ? `<button class="btn-details" data-id="${esc(a.id)}" data-status="afgehandeld">Afgehandeld</button> <button class="btn-details" data-id="${esc(a.id)}" data-status="afgewezen">Afwijzen</button>`
        : `<button class="btn-details" data-id="${esc(a.id)}" data-status="open">Heropenen</button>`}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

export async function openToegangsaanvragen() {
  document.getElementById('toegang-laag')?.remove();
  const laag = document.createElement('div');
  laag.className = 'dl-laag'; laag.id = 'toegang-laag';
  laag.setAttribute('role', 'dialog'); laag.setAttribute('aria-modal', 'true');
  laag.innerHTML = `<div class="dl-venster dl-info" style="max-width:820px;width:100%">
    <div class="dl-kop"><span class="dl-icoon" aria-hidden="true">i</span><h3>Toegangsaanvragen</h3></div>
    <div class="dl-tekst" id="toegang-inhoud">Laden…</div>
    <div class="muted" style="font-size:13px;margin:8px 0">Akkoord? Maak het account zelf aan in Supabase: Authentication, Users, Add user, Create new user (met wachtwoord en Auto Confirm User). Geef het wachtwoord zelf door.</div>
    <div class="dl-knoppen"><button type="button" class="btn" id="toegang-sluit">Sluiten</button></div></div>`;
  document.body.appendChild(laag);
  const sluit = () => laag.remove();
  laag.querySelector('#toegang-sluit').onclick = sluit;
  laag.addEventListener('click', e => { if (e.target === laag) sluit(); });
  const toon = async () => {
    const vak = el('toegang-inhoud');
    try {
      const { aanvragen } = await roep({ actie: 'lijst' });
      vak.innerHTML = aanvragenHtml(aanvragen || []);
      vak.querySelectorAll('button[data-id]').forEach(b => {
        b.onclick = async () => {
          b.disabled = true;
          try { await roep({ actie: 'afhandelen', id: b.dataset.id, status: b.dataset.status }); await toon(); }
          catch (e) { vak.insertAdjacentHTML('afterbegin', `<div class="alert alert-error">${esc(e.message)}</div>`); b.disabled = false; }
        };
      });
    } catch (e) {
      vak.innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`;
    }
  };
  await toon();
}

// ─── Bezoekers ───────────────────────────────────────────────────────────────

/** Aantal unieke bezoekers per dag voor de laatste `dagen` dagen, ook de dagen zonder bezoek (0). Zuivere functie. */
export function bezoekReeks(dagen, vandaag, aantal = 30) {
  const perDag = new Map((dagen || []).map(d => [String(d.dag), Number(d.bezoekers) || 0]));
  const [j, m, d] = vandaag.split('-').map(Number);
  const uit = [];
  for (let i = aantal - 1; i >= 0; i--) {
    const t = new Date(Date.UTC(j, m - 1, d - i));
    const dag = t.toISOString().slice(0, 10);
    uit.push({ dag, bezoekers: perDag.get(dag) || 0 });
  }
  return uit;
}

export function bezoekersHtml({ teller_actief, vandaag, dagen }) {
  const reeks = bezoekReeks(dagen, vandaag);
  const som = r => r.reduce((s, x) => s + x.bezoekers, 0);
  const max = Math.max(1, ...reeks.map(x => x.bezoekers));
  const waarschuwing = teller_actief ? '' : '<div class="alert alert-error">De teller staat uit: in Supabase ontbreekt het secret <code>TOEGANG_ZOUT</code>. Zonder dat secret wordt er niets geteld.</div>';
  return `${waarschuwing}
    <div class="kpi-grid" style="margin-bottom:12px">
      <div class="kpi kpi--secondary"><div class="kpi-lbl">Vandaag</div><div class="kpi-val">${reeks[reeks.length - 1].bezoekers}</div></div>
      <div class="kpi kpi--secondary"><div class="kpi-lbl">Laatste 7 dagen</div><div class="kpi-val">${som(reeks.slice(-7))}</div></div>
      <div class="kpi kpi--secondary"><div class="kpi-lbl">Laatste 30 dagen</div><div class="kpi-val">${som(reeks)}</div></div>
    </div>
    <div class="table-wrap"><table class="tbl-compact"><thead><tr><th>Dag</th><th>Bezoekers</th><th style="width:55%"></th></tr></thead><tbody>${[...reeks].reverse().map(x => `
      <tr><td class="muted" style="white-space:nowrap">${esc(x.dag.slice(8, 10) + '-' + x.dag.slice(5, 7))}</td><td>${x.bezoekers}</td>
      <td><div style="height:8px;border-radius:4px;background:var(--accent-primary);width:${Math.round(x.bezoekers / max * 100)}%;min-width:${x.bezoekers ? 3 : 0}px"></div></td></tr>`).join('')}</tbody></table></div>
    <div class="muted" style="font-size:13px;margin-top:8px">Alleen bezoekers van het inlogscherm die nog niet zijn ingelogd, dus je eigen gebruik telt niet mee. Eén bezoeker telt één keer per dag; bots, "Do Not Track" en <code>localhost</code> worden niet geteld. Het zijn dagtotalen: iemand die op twee dagen komt, telt twee keer. Er zijn geen cookies; het IP-adres wordt niet bewaard, alleen een hash die elke dag wisselt en na 2 dagen wordt gewist.</div>`;
}

export async function openBezoekers() {
  document.getElementById('bezoekers-laag')?.remove();
  const laag = document.createElement('div');
  laag.className = 'dl-laag'; laag.id = 'bezoekers-laag';
  laag.setAttribute('role', 'dialog'); laag.setAttribute('aria-modal', 'true');
  laag.innerHTML = `<div class="dl-venster dl-info" style="max-width:720px;width:100%">
    <div class="dl-kop"><span class="dl-icoon" aria-hidden="true">i</span><h3>Bezoekers</h3></div>
    <div class="dl-tekst" id="bezoekers-inhoud">Laden…</div>
    <div class="dl-knoppen"><button type="button" class="btn" id="bezoekers-sluit">Sluiten</button></div></div>`;
  document.body.appendChild(laag);
  const sluit = () => laag.remove();
  laag.querySelector('#bezoekers-sluit').onclick = sluit;
  laag.addEventListener('click', e => { if (e.target === laag) sluit(); });
  try {
    const antwoord = await roep({ actie: 'bezoekers' });
    el('bezoekers-inhoud').innerHTML = bezoekersHtml(antwoord);
  } catch (e) {
    el('bezoekers-inhoud').innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`;
  }
}

window.openToegangsaanvragen = openToegangsaanvragen;
window.openBezoekers = openBezoekers;
