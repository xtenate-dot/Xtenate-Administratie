// eigen.js — persoonlijke instellingen die niet in de (openbare) code horen: beginsaldo, vaste artikelprijs,
// Marge-startwaarden, eigen herkenningsregels voor de bank en een paar controlebedragen.

import { state } from './storage.js?v=20261231a';
import { esc, fmt } from './helpers.js?v=20261231a';

/** Kaartje in Beheer: staat alles in je account? */
export function eigenInstellingenBlok() {
  const e = state.EIGEN;
  const rij = (naam, waarde) => `<tr><td>${esc(naam)}</td><td style="text-align:right">${waarde}</td></tr>`;
  const inhoud = !e ? '<p class="muted">Nog geen eigen instellingen in dit account: het beginsaldo staat op nul.</p>'
    : `<table class="tbl-compact"><tbody>
      ${rij('Beginsaldo 1-1-2026', fmt(e.beginsaldo2026))}
      ${rij('Vaste artikelprijs (covers)', fmt(e.prijsCover))}
      ${rij('Marge-startwaarden', `${e.margeStart?.producten?.length || 0} producten`)}
      ${rij('Eigen bankregels', `${e.bankRegels?.length || 0}`)}
      ${rij('Controlebedragen', `${Object.keys(e.controle || {}).length}`)}
    </tbody></table><p class="muted" style="font-size:12px">Opgeslagen op ${esc(e.opgeslagenOp || '')}.</p>`;
  return `<div class="card" id="eigen-instellingen" style="margin-top:var(--spacing-4)"><h3>Eigen instellingen</h3>${inhoud}</div>`;
}
