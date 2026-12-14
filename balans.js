// balans.js — de balans (activa en passiva) per einddatum van het gekozen boekjaar.
//
// Alleen lezen: niets in je boekingen, voorraad of aangifte wordt aangepast.
// Alle bedragen komen uit dezelfde functies als de rest van de app:
//   banksaldo      jaren.js  banksaldoTot()        (hoofdrekening, vanaf 2026)
//   voorraad       belasting.js prijsPerStuk()     (zelfde als "voorraad eind" in de aangifte)
//   bedrijfsmiddel activa.js boekwaardeEindJaar()
//   facturen       facturen.js restBedrag()        (met alleen de betalingen tot de einddatum)
//   btw            btw.js btwRelevant()            (het laatste kwartaal tot de einddatum)
// Het eigen vermogen is de sluitpost: bezittingen min schulden. Het is dus het
// totaal van wat jij in het bedrijf hebt zitten, inclusief privé-opnames en -stortingen.

import { state, BTW_INSTELLINGEN, saveBtwInstellingen } from './storage.js?v=20261211p';
import { esc, fmt, isInkomst, isUitgave } from './helpers.js?v=20261211p';
import { lopendJaar, vandaagIso, isTxJaar, banksaldoTot, txVanJaar } from './jaren.js?v=20261211p';
import { prijsPerStuk, isHandelsvoorraad } from './belasting.js?v=20261211p';
import { bankPrijzenNu } from './voorraadwaarde.js?v=20261211p';
import { activaLijst, boekwaardeEindJaar } from './activa.js?v=20261211p';
import { facturenVan, restBedrag } from './facturen.js?v=20261211p';

const el = id => document.getElementById(id);
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const nl = d => String(d).slice(8, 10) + '-' + String(d).slice(5, 7) + '-' + String(d).slice(0, 4);

/** Het jaar en de peildatum waarvoor de balans geldt. Lopend jaar: vandaag. 'all' valt terug op het lopende jaar. */
export function balansPeil(jaarKeuze = state.huidigJaar) {
  const jaar = !jaarKeuze || jaarKeuze === 'all' ? lopendJaar() : String(jaarKeuze);
  const lopend = jaar === lopendJaar();
  return { jaar, lopend, eind: lopend ? vandaagIso() : `${jaar}-12-31` };
}

/** De handmatig vastgelegde eindvoorraad (in euro) van een afgesloten jaar, of null. */
export function handmatigeEindvoorraad(jaar) {
  const v = BTW_INSTELLINGEN?.balansEindvoorraad?.[String(jaar)];
  return v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
}

/**
 * Waarde van de handelsvoorraad op de peildatum.
 *  huidig     lopend jaar: de voorraad zoals die nu in de app staat
 *  vastgelegd afgesloten jaar met een eindstand per artikel
 *  berekend   afgesloten jaar zonder eindstand: huidige voorraad terugrekenen met inkoop,
 *             verkoop en retour van de latere jaren (een schatting)
 *  handmatig  door jou ingevulde inventarisatiewaarde (wint altijd, voor afgesloten jaren)
 */
export function voorraadOpPeil({ jaar, lopend }) {
  const hand = lopend ? null : handmatigeEindvoorraad(jaar);
  const bank = bankPrijzenNu();
  const artikelen = (state.COVERS || []).filter(isHandelsvoorraad);
  let waarde = 0, berekendAantal = 0, zonderPrijs = 0;
  for (const art of artikelen) {
    let stuks;
    if (lopend) stuks = Number(art.voorraad) || 0;
    else if (art.jaren?.[jaar]?.eind != null) stuks = Number(art.jaren[jaar].eind) || 0;
    else {
      let s = Number(art.voorraad) || 0, gebruikt = false;
      for (const [j, d] of Object.entries(art.jaren || {})) {
        if (!(j > jaar)) continue;
        s -= (Number(d?.inkoop) || 0) - (Number(d?.verkocht) || 0) + (Number(d?.retour) || 0);
        gebruikt = true;
      }
      stuks = Math.max(0, s);
      if (gebruikt && stuks > 0) berekendAantal++;
    }
    if (!(stuks > 0)) continue;
    const prijs = prijsPerStuk(art, bank, jaar);
    if (!(prijs > 0)) { zonderPrijs++; continue; }
    waarde += prijs * stuks;
  }
  const bron = hand != null ? 'handmatig' : lopend ? 'huidig' : berekendAantal > 0 ? 'berekend' : 'vastgelegd';
  return { waarde: r2(hand != null ? hand : waarde), bron, zonderPrijs, uitStand: r2(waarde) };
}

/** Rest van een factuur op de peildatum: alleen betalingen tot en met die dag tellen mee. */
function restOp(f, eind) {
  const datums = new Map([...state.HIST_TX, ...state.TX].map(t => [String(t.id), t.datum]));
  const tot = (f.txIds || []).filter(id => (datums.get(String(id)) || '') <= eind);
  return restBedrag({ ...f, txIds: tot });
}

function openFacturen(soort, eind) {
  const lijst = facturenVan(soort).filter(f => String(f.datum || '') <= eind && f.status !== 'oninbaar');
  const open = lijst.map(f => ({ f, rest: restOp(f, eind) })).filter(x => x.rest > 0.01);
  return { bedrag: r2(open.reduce((s, x) => s + x.rest, 0)), aantal: open.length };
}

/** Het kwartaal waarin de peildatum valt, als [start, eind]. */
function kwartaalGrenzen(eind) {
  const j = Number(eind.slice(0, 4)), q = Math.ceil(Number(eind.slice(5, 7)) / 3);
  const m1 = (q - 1) * 3 + 1, pad = n => String(n).padStart(2, '0');
  return { q, start: `${j}-${pad(m1)}-01`, eind: `${j}-${pad(m1 + 2)}-${pad(new Date(j, m1 + 2, 0).getDate())}` };
}

/** Btw over het laatste kwartaal tot de peildatum: positief = te betalen, negatief = te vorderen. Zonder btw-plicht: 0. */
export function btwSaldoOpPeil(eind) {
  const vanaf = BTW_INSTELLINGEN?.btwPlichtigVanaf;
  if (!vanaf) return { saldo: 0, plichtig: false, kwartaal: null };
  const k = kwartaalGrenzen(eind);
  const tx = [...state.HIST_TX, ...state.TX]
    .filter(t => t.datum >= k.start && t.datum <= (k.eind < eind ? k.eind : eind) && t.datum >= vanaf);
  const af = tx.filter(isInkomst).reduce((s, t) => s + (Number(t.btw_bedrag) || 0), 0);
  const voor = tx.filter(isUitgave).reduce((s, t) => s + (Number(t.btw_bedrag) || 0), 0);
  return { saldo: r2(af - voor), plichtig: true, kwartaal: `Q${k.q} ${eind.slice(0, 4)}` };
}

export function balansModel(jaarKeuze = state.huidigJaar) {
  const peil = balansPeil(jaarKeuze);
  const { jaar, eind } = peil;

  const bankBekend = isTxJaar(jaar);
  const bank = bankBekend ? r2(banksaldoTot(eind)) : null;
  const voorraad = voorraadOpPeil(peil);
  const bedrijfsmiddelen = r2(activaLijst()
    .filter(a => String(a.aanschafdatum || '') <= eind)
    .reduce((s, a) => s + boekwaardeEindJaar(a, Number(jaar)), 0));
  const deb = openFacturen('debiteur', eind);
  const cred = openFacturen('crediteur', eind);
  const btw = btwSaldoOpPeil(eind);

  const btwTeVorderen = btw.saldo < 0 ? -btw.saldo : 0;
  const btwTeBetalen = btw.saldo > 0 ? btw.saldo : 0;

  const activa = [
    { sleutel: 'bank', label: 'Banksaldo', bedrag: bank ?? 0, onbekend: !bankBekend },
    { sleutel: 'voorraad', label: 'Handelsvoorraad', bedrag: voorraad.waarde },
    { sleutel: 'bedrijfsmiddelen', label: 'Bedrijfsmiddelen (boekwaarde)', bedrag: bedrijfsmiddelen },
    { sleutel: 'debiteuren', label: 'Openstaande verkoopfacturen (debiteuren)', bedrag: deb.bedrag, aantal: deb.aantal }
  ];
  if (btwTeVorderen > 0) activa.push({ sleutel: 'btwvorderen', label: 'Te vorderen btw', bedrag: r2(btwTeVorderen) });
  const schulden = [
    { sleutel: 'crediteuren', label: 'Openstaande inkoopfacturen (crediteuren)', bedrag: cred.bedrag, aantal: cred.aantal },
    { sleutel: 'btw', label: 'Af te dragen btw', bedrag: r2(btwTeBetalen) }
  ];
  const totaalActiva = r2(activa.reduce((s, x) => s + x.bedrag, 0));
  const totaalSchulden = r2(schulden.reduce((s, x) => s + x.bedrag, 0));
  const eigenVermogen = r2(totaalActiva - totaalSchulden);
  const passiva = [...schulden, { sleutel: 'ev', label: 'Eigen vermogen (sluitpost)', bedrag: eigenVermogen }];
  const totaalPassiva = r2(passiva.reduce((s, x) => s + x.bedrag, 0));

  return { ...peil, activa, passiva, totaalActiva, totaalPassiva, eigenVermogen, voorraad, btw, bankBekend,
    inEvenwicht: Math.abs(totaalActiva - totaalPassiva) < 0.005 };
}

/** Rijen voor een extra blad "Balans" in de Excel-export. */
export function balansRijen(jaarKeuze) {
  const m = balansModel(jaarKeuze);
  const rij = x => [x.label, x.onbekend ? 'onbekend' : x.bedrag];
  return [
    [`Balans per ${nl(m.eind)}`],
    [],
    ['Activa', 'Bedrag'], ...m.activa.map(rij), ['Totaal activa', m.totaalActiva],
    [],
    ['Passiva', 'Bedrag'], ...m.passiva.map(rij), ['Totaal passiva', m.totaalPassiva],
    [],
    ['Voorraad op basis van', m.voorraad.bron]
  ];
}

const BRON_TEKST = {
  huidig: 'de huidige voorraad in de app',
  vastgelegd: 'de eindstand per artikel die je voor dit jaar hebt vastgelegd',
  berekend: 'teruggerekend vanaf de huidige voorraad met inkoop, verkoop en retour van latere jaren (een schatting)',
  handmatig: 'jouw handmatig vastgelegde inventarisatiewaarde'
};

function tabelKant(titel, rijen, totaal, totaalLabel) {
  const r = rijen.map(x => `<tr${x.sleutel === 'ev' ? ' style="font-weight:600"' : ''}>
    <td>${esc(x.label)}${x.aantal ? ` <span class="muted">(${x.aantal})</span>` : ''}</td>
    <td style="text-align:right">${x.onbekend ? '<span class="muted">niet beschikbaar</span>' : fmt(x.bedrag)}</td></tr>`).join('');
  return `<div class="card card-flush"><div class="card-title" style="padding:12px 14px 0">${titel}</div>
    <div class="table-wrap"><table class="tbl-compact"><tbody>${r}
    <tr style="font-weight:700;background:var(--accent-softer)"><td>${totaalLabel}</td><td style="text-align:right">${fmt(totaal)}</td></tr>
    </tbody></table></div></div>`;
}

export function renderBalans() {
  const doel = el('balans-inhoud');
  if (!doel) return;
  try {
    const m = balansModel();
    const noten = [];
    if (!m.bankBekend) noten.push('Het banksaldo is pas bekend vanaf 2026 (beginsaldo 1 januari 2026). Daarom staat het hier op € 0 en is het eigen vermogen niet bruikbaar.');
    noten.push(`Voorraad: ${BRON_TEKST[m.voorraad.bron]}, gewaardeerd tegen inkoopprijs${m.voorraad.zonderPrijs ? ` (${m.voorraad.zonderPrijs} artikel${m.voorraad.zonderPrijs === 1 ? '' : 'en'} zonder inkoopprijs tellen niet mee)` : ''}.`);
    noten.push(m.btw.plichtig
      ? `Btw: saldo over ${m.btw.kwartaal}, het laatste kwartaal tot de peildatum.`
      : 'Btw: je bent niet btw-plichtig (KOR), dus er is geen af te dragen of te vorderen btw.');
    noten.push('Facturen: alleen betalingen tot en met de peildatum tellen mee. Het eigen vermogen is de sluitpost en bevat dus ook privé-opnames en -stortingen. Je boekt op kasstelsel: de balans is een overzicht, geen aangifte.');

    let handmatig = '';
    if (!m.lopend) {
      const h = handmatigeEindvoorraad(m.jaar);
      handmatig = `<div class="card" style="margin-top:12px">
        <div class="card-title">Eindvoorraad ${esc(m.jaar)} handmatig vastleggen</div>
        <p class="muted" style="font-size:13px;margin:0 0 8px">Weet je de exacte waarde van je inventarisatie op 31 december? Vul die hier in. Dit geldt alleen voor deze balans; je aangifte en voorraadpagina veranderen niet. Berekend uit de app: ${fmt(m.voorraad.uitStand)}.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input id="balans-voorraad" type="text" inputmode="decimal" placeholder="${esc(String(m.voorraad.uitStand).replace('.', ','))}" value="${h != null ? esc(String(h).replace('.', ',')) : ''}" aria-label="Eindvoorraad in euro" style="width:130px">
          <button class="btn btn-sm" type="button" onclick="balansZetVoorraad('${esc(m.jaar)}')">Opslaan</button>
          ${h != null ? `<button class="btn btn-sm" type="button" onclick="balansWisVoorraad('${esc(m.jaar)}')">Terug naar berekend</button>` : ''}
        </div></div>`;
    }

    doel.innerHTML = `
      <div class="alert alert-warn" style="margin-bottom:12px">⚠ Indicatieve balans op basis van je ingevoerde gegevens, geen jaarrekening. Overleg met een boekhouder voordat je haar gebruikt voor een bank, verzekeraar of de Belastingdienst.</div>
      <div class="section-head"><div class="section-titel">Balans per ${nl(m.eind)}${m.lopend ? ' (vandaag)' : ''}</div></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;align-items:start">
        ${tabelKant('Activa', m.activa, m.totaalActiva, 'Totaal activa')}
        ${tabelKant('Passiva', m.passiva, m.totaalPassiva, 'Totaal passiva')}
      </div>
      <p style="margin:8px 0;font-size:13px">${m.inEvenwicht ? '✅ De balans is in evenwicht.' : '❌ De balans is niet in evenwicht.'}</p>
      ${noten.map(n => `<p class="muted" style="font-size:13px;margin:4px 0">${esc(n)}</p>`).join('')}
      ${handmatig}`;
  } catch (e) {
    console.error('Balans mislukt:', e);
    doel.innerHTML = '<div class="card"><p>De balans kon niet worden berekend.</p></div>';
  }
}

export function balansZetVoorraad(jaar) {
  const tekst = String(el('balans-voorraad')?.value || '').trim().replace(/\./g, '').replace(',', '.');
  const n = Number(tekst);
  if (tekst === '' || !Number.isFinite(n) || n < 0) { window.alert('Vul een bedrag in euro in, bijvoorbeeld 1250,50.'); return; }
  saveBtwInstellingen({ balansEindvoorraad: { ...(BTW_INSTELLINGEN.balansEindvoorraad || {}), [String(jaar)]: r2(n) } });
  renderBalans();
}

export function balansWisVoorraad(jaar) {
  const kopie = { ...(BTW_INSTELLINGEN.balansEindvoorraad || {}) };
  delete kopie[String(jaar)];
  saveBtwInstellingen({ balansEindvoorraad: kopie });
  renderBalans();
}
