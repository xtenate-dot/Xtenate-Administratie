// invoer.js — bediening van de invoervensters en menu's: 'Meer acties', '+ Geavanceerde opties'
// en 'Opslaan & nieuwe'. Alleen bediening; opslaan gebeurt door de bestaande functies.

import { state } from './storage.js?v=20261231a';

const el = id => document.getElementById(id);

const VENSTERS = {
  tx: { venster: 'modal-tx', bewerkt: () => state.editTxId, opslaan: 'saveTx', open: 'openTxModal', datum: 'tx-d', na: 'syncTxBtw' },
  cover: { venster: 'modal-cover', bewerkt: () => state.editCoverId, opslaan: 'saveCover', open: 'openCoverModal' },
  factuur: { venster: 'modal-factuur', bewerkt: () => state.editFactuurId, opslaan: 'saveFactuur', open: 'openFactuurModal', datum: 'fact-d', na: 'syncFactuurVervaldatum' },
  rit: { venster: 'modal-rit', bewerkt: () => state.editRitId, opslaan: 'saveRit', open: 'openRitModal', datum: 'rit-datum' }
};

const waarde = id => String(el(id)?.value ?? '').trim();

/** Staat er in de geavanceerde velden iets ingevuld dat je niet mag missen? Dan klapt het blok open. */
const GEAVANCEERD_GEBRUIKT = {
  'adv-tx': () => !!(waarde('tx-verlegd') || waarde('tx-o') || waarde('tx-kp')),
  'adv-cover': () => waarde('cv-handelsvoorraad') === 'nee' || !['', '7000'].includes(waarde('cv-inkoop-gb'))
    || !['', '1'].includes(waarde('cv-factor')) || Number(waarde('cv-retour')) > 0 || !!waarde('cv-zoek')
};

function zetGeavanceerd(id, open) {
  const blok = el(id), knop = document.querySelector(`[data-adv="${id}"]`);
  if (!blok || !knop) return;
  blok.hidden = !open;
  knop.setAttribute('aria-expanded', String(open));
  knop.textContent = open ? '− Geavanceerde opties' : '+ Geavanceerde opties';
}

async function opslaanEnNieuw(soort, knop) {
  const v = VENSTERS[soort];
  const venster = el(v.venster);
  const datum = v.datum ? waarde(v.datum) : '';
  knop.disabled = true;   // geen dubbele boeking door een dubbelklik
  try {
    await window[v.opslaan]();
    if (venster.classList.contains('open')) return;   // niet opgeslagen: de melding staat in het venster
    window[v.open]();
    if (datum && el(v.datum)) { el(v.datum).value = datum; if (v.na) window[v.na](); }
    const klaar = venster.querySelector('.opgeslagen');
    // Pas na bijOpenen() tonen, want die wist een oude bevestiging.
    if (klaar) setTimeout(() => {
      klaar.hidden = false;
      clearTimeout(klaar.wekker);
      klaar.wekker = setTimeout(() => { klaar.hidden = true; }, 2500);
    }, 0);
  } finally {
    knop.disabled = false;
  }
}

function bijOpenen(venster) {
  venster.querySelectorAll('.opgeslagen').forEach(o => { o.hidden = true; });
  for (const [soort, v] of Object.entries(VENSTERS)) {
    if (v.venster !== venster.id) continue;
    const knop = venster.querySelector(`[data-nieuw="${soort}"]`);
    if (knop) knop.hidden = v.bewerkt() != null;   // alleen bij een nieuwe invoer
  }
  venster.querySelectorAll('.adv').forEach(a => zetGeavanceerd(a.id, !!GEAVANCEERD_GEBRUIKT[a.id]?.()));
}

export function initInvoer() {
  document.addEventListener('click', e => {
    const adv = e.target.closest?.('[data-adv]');
    if (adv) zetGeavanceerd(adv.dataset.adv, el(adv.dataset.adv).hidden);
    const nieuw = e.target.closest?.('[data-nieuw]');
    if (nieuw) opslaanEnNieuw(nieuw.dataset.nieuw, nieuw);
    // 'Meer acties' sluit na een keuze of een klik ernaast.
    document.querySelectorAll('details.meer[open]').forEach(d => {
      if (!d.contains(e.target) || e.target.closest('.meer-menu button')) d.open = false;
    });
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') document.querySelectorAll('details.meer[open]').forEach(d => { d.open = false; });
  });
  const kijker = new MutationObserver(lijst => lijst.forEach(m => {
    if (m.target.classList.contains('open') && !String(m.oldValue || '').split(' ').includes('open')) bijOpenen(m.target);
  }));
  for (const v of Object.values(VENSTERS)) {
    const venster = el(v.venster);
    if (venster) kijker.observe(venster, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  }
}
