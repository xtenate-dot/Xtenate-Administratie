// dialoog.js — nette bevestigings- en meldingsvensters in plaats van de grijze browserpop-ups
// (window.confirm / window.alert). Geeft een Promise terug, zodat de aanroeper gewoon kan wachten.

const sluiters = [];

function bouw({ titel, tekst, knoppen, soort }) {
  return new Promise(resolve => {
    const laag = document.createElement('div');
    laag.className = 'dl-laag';
    laag.setAttribute('role', 'dialog');
    laag.setAttribute('aria-modal', 'true');
    laag.innerHTML = `<div class="dl-venster dl-${soort || 'info'}">
      <div class="dl-kop"><span class="dl-icoon" aria-hidden="true">${soort === 'gevaar' ? '!' : soort === 'ok' ? '✓' : 'i'}</span><h3></h3></div>
      <div class="dl-tekst"></div>
      <div class="dl-extra"></div>
      <div class="dl-knoppen"></div></div>`;
    laag.querySelector('h3').textContent = titel;
    laag.querySelector('.dl-tekst').innerHTML = tekst || '';
    const rij = laag.querySelector('.dl-knoppen');
    const klaar = waarde => { document.removeEventListener('keydown', toets, true); laag.remove(); resolve(waarde); };
    const toets = e => { if (e.key === 'Escape') { e.stopPropagation(); klaar(false); } };
    const knopEls = knoppen.map(k => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn ' + (k.klasse || ''); b.textContent = k.tekst;
      b.onclick = () => klaar(k.waarde);
      rij.appendChild(b);
      return b;
    });
    document.addEventListener('keydown', toets, true);
    document.body.appendChild(laag);
    laag._knoppen = knopEls; laag._klaar = klaar;
    (bouw.laatste = laag);
  });
}

/**
 * Vraagt bevestiging. Met `typ` moet de gebruiker dat woord intypen voordat de knop werkt
 * (voor onomkeerbare acties). Geeft true (bevestigd) of false (geannuleerd).
 */
export function bevestig({ titel, tekst, knop = 'Bevestigen', annuleer = 'Annuleren', gevaar = false, typ = null }) {
  const p = bouw({
    titel, tekst, soort: gevaar ? 'gevaar' : 'info',
    knoppen: [{ tekst: annuleer, waarde: false }, { tekst: knop, waarde: true, klasse: gevaar ? 'dl-gevaarknop' : 'btn-primary' }]
  });
  const laag = bouw.laatste;
  const ok = laag._knoppen[1];
  laag._knoppen[0].focus();
  if (typ) {
    ok.disabled = true;
    const extra = laag.querySelector('.dl-extra');
    extra.innerHTML = `<label class="dl-typ">Typ <b></b> om te bevestigen<input type="text" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>`;
    extra.querySelector('b').textContent = typ;
    const inp = extra.querySelector('input');
    inp.addEventListener('input', () => { ok.disabled = inp.value.trim().toUpperCase() !== typ.toUpperCase(); });
    setTimeout(() => inp.focus(), 30);
  }
  return p;
}

/** Een melding met één knop. */
export function meld({ titel, tekst, soort = 'info', knop = 'Sluiten' }) {
  const p = bouw({ titel, tekst, soort, knoppen: [{ tekst: knop, waarde: true, klasse: 'btn-primary' }] });
  bouw.laatste._knoppen[0].focus();
  return p;
}
