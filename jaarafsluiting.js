// jaarafsluiting.js — één pagina om het boekjaar af te sluiten: een
// controlelijst, de inkoop die wel en niet meetelt, het resultaat en de
// aangifte. Alleen kijken; er wordt niets aangepast.

import { blokkeerJaar } from './storage.js?v=20270101b';
import { state, saveCoversData, zetJaarVergrendeld } from './storage.js?v=20270101b';
import { maakHerstelpunt } from './herstelpunt.js?v=20270101b';
import { lopendJaar, txVanJaar, vandaagIso } from './jaren.js?v=20270101b';
import { esc, fmt, MND_KORT, isUitgave } from './helpers.js?v=20270101b';
import { aangifteModel, inkoopOverzicht, gemiddeldeVergelijking, RETOUR_VANAF, ibOver, hnviLotenVanJaar, hnviOmzetBuitenBank } from './belasting.js?v=20270101b';
import { totaalUren, URENCRITERIUM } from './uren.js?v=20270101b';
const nlU = n => Number(n).toLocaleString('nl-NL', { maximumFractionDigits: 1 });
import { heeftBonnetje } from './bonnetjes.js?v=20270101b';
import { balansModel } from './balans.js?v=20270101b';
import { korStatus, korExtraRegel, korOpbouw, korKaartPlek } from './kor.js?v=20270101b';
import { draaiControles } from './controle.js?v=20270101b';
import { banksaldoTot } from './jaren.js?v=20270101b';
import { telInbox } from './bankinbox.js?v=20270101b';
import { facturenVan, restBedrag } from './facturen.js?v=20270101b';

const el = id => document.getElementById(id);
const jr = x => String(x || '').slice(0, 4);

function regel(ernst, titel, uitleg = '', ga = '') {
  const icoon = { ok: '✅', waarschuwing: '⚠️', fout: '❌', info: 'ℹ️' }[ernst];
  return `<div class="ctrl-regel ctrl-${ernst === 'info' ? 'ok' : ernst}" style="padding:10px 14px;display:flex;gap:10px;align-items:flex-start">
    <span aria-hidden="true">${icoon}</span>
    <div style="flex:1"><div style="font-weight:600">${esc(titel)}</div>
    ${uitleg ? `<div class="muted" style="font-size:13px;margin-top:2px">${uitleg}</div>` : ''}</div>
    ${ga ? `<button class="btn btn-sm" onclick="nav('${ga}')">Openen →</button>` : ''}</div>`;
}

/** Maanden van het jaar zonder één boeking (voor het lopende jaar tot nu). */
function legeMaanden(jaar, tx) {
  const tot = jaar === lopendJaar() ? Number(vandaagIso().slice(5, 7)) : 12;
  const heeft = new Set(tx.map(t => String(t.datum || '').slice(5, 7)));
  const leeg = [];
  for (let m = 1; m <= tot; m++) if (!heeft.has(String(m).padStart(2, '0'))) leeg.push(MND_KORT[m - 1]);
  return leeg;
}

function checks(jaar, tx, inkoop) {
  const uit = [];

  // 1. Controles van de app
  let ctrl = [];
  try { ctrl = draaiControles(); } catch (e) { console.error(e); }
  const fouten = ctrl.filter(c => c.ernst === 'fout');
  const warn = ctrl.filter(c => c.ernst === 'waarschuwing');
  if (fouten.length) uit.push(regel('fout', `${fouten.length} controle(s) met een fout`, fouten.map(c => esc(c.titel)).join('<br>'), 'controle'));
  else if (warn.length) uit.push(regel('waarschuwing', `${warn.length} controle(s) met een waarschuwing`, warn.map(c => esc(c.titel)).join('<br>'), 'controle'));
  else uit.push(regel('ok', 'Alle controles van de app zijn in orde'));

  // 2. Boekingen compleet
  const leeg = legeMaanden(jaar, tx);
  uit.push(leeg.length
    ? regel('waarschuwing', `Geen boekingen in: ${leeg.join(', ')}`, 'Mogelijk is de bank voor die maand nog niet geïmporteerd.', 'bank')
    : regel('ok', 'Elke maand heeft boekingen'));

  // 3. HNVI-loten
  const loten = state.HNVI_LOTS || [];
  const zonderDatum = loten.filter(l => l.status === 'verkocht' && !l.verkoopDatum && jr(l.datum) <= jaar);
  uit.push(zonderDatum.length
    ? regel('waarschuwing', `${zonderDatum.length} verkochte veilingkavels zonder verkoopdatum`, 'Zonder verkoopdatum telt de kavel in het jaar van inkoop, niet in het jaar van verkoop.', 'hnvi')
    : regel('ok', 'Alle verkochte veilingkavels hebben een verkoopdatum'));
  const omgekeerd = loten.filter(l => l.verkoopDatum && l.datum && l.verkoopDatum < l.datum);
  if (omgekeerd.length) uit.push(regel('fout', `${omgekeerd.length} veilingkavels met verkoopdatum vóór de inkoopdatum`, '', 'hnvi'));
  const metOmzetGeenPrijs = loten.filter(l => l.status === 'verkocht' && !(Number(l.verkoop) > 0));
  if (metOmzetGeenPrijs.length) uit.push(regel('waarschuwing', `${metOmzetGeenPrijs.length} verkochte kavels zonder verkoopprijs`, '', 'hnvi'));

  // HNVI-verkopen die niet in de bank te vinden zijn tellen als extra omzet
  const belTX = txVanJaar(jaar);
  const buiten = hnviOmzetBuitenBank(hnviLotenVanJaar(jaar), belTX).buitenBank || [];
  uit.push(buiten.length
    ? regel('waarschuwing', `${buiten.length} verkochte veilingkavels niet terug te vinden in de bank (${fmt(buiten.reduce((s, l) => s + Number(l.verkoop), 0))})`,
        'Deze verkoopprijzen tellen als extra omzet. Klopt dat niet, bijvoorbeeld omdat het geld onder een ander bedrag is binnengekomen, dan staat de omzet te hoog.<br>' +
        buiten.map(l => esc(l.omschr || l.id) + ': ' + fmt(l.verkoop)).join('<br>'), 'hnvi')
    : regel('ok', 'Alle verkochte veilingkavels zijn in de bank terug te vinden'));

  // 4. Voorraadinkoop verdeeld
  // Vanaf 2026 beide kanten op: begin + ingekocht − kosten − voorraad hoort (ongeveer) nul te zijn.
  const nietVerdeeld = inkoop.rijen.filter(r => r.soort !== 'direct' && r.teVerdelen >= 1);
  const teVeel = jaar >= RETOUR_VANAF ? inkoop.rijen.filter(r => r.soort !== 'direct' && r.teVerdelen <= -1) : [];
  const gem = gemiddeldeVergelijking(jaar);
  const som = r => `${fmt(r.begin)} beginvoorraad + ${fmt(r.ingekocht)} ingekocht − ${fmt(r.aftrekbaar)} kosten − ${fmt(r.voorraad)} voorraad = ${fmt(r.teVerdelen)}`;
  if (teVeel.length) {
    uit.push(regel('waarschuwing', `Kosten en voorraad zijn samen ${fmt(-teVeel.reduce((s, r) => s + r.teVerdelen, 0))} hoger dan wat je had en kocht`,
      teVeel.map(r => `${esc(r.rekening)} ${esc(r.naam)}: ${som(r)}`).join('<br>') +
      (gem.teVeelVerdeeld >= 1 && teVeel.some(r => r.rekening === '7000') ? `<br>Daarvan komt ${fmt(gem.teVeelVerdeeld)} door de prijs van de beginvoorraad, zie hieronder.` : '') +
      '<br>Kijk verder naar: een retour die niet is ingevuld, een voorraad die te hoog staat, een zelf ingevulde inkoopprijs, een inkoop die niet op 7000 of 7010 is geboekt, of kavels zonder bankbetaling.', 'voorraad'));
  }
  if (nietVerdeeld.length) {
    uit.push(regel('waarschuwing', `Nog ${fmt(nietVerdeeld.reduce((s, r) => s + r.teVerdelen, 0))} inkoop niet toegerekend`,
      nietVerdeeld.map(r => `${esc(r.rekening)} ${esc(r.naam)}: ${jaar >= RETOUR_VANAF ? som(r) : fmt(r.teVerdelen)} — ${esc(r.opmerking)}`).join('<br>') + (jaar >= RETOUR_VANAF ? '<br>Mogelijk zijn stuks kwijt, beschadigd of verkocht zonder dat het is ingevuld.' : ''), 'voorraad'));
  } else if (!teVeel.length) uit.push(regel('ok', 'Alle inkoop is toegerekend (verkocht of op voorraad)'));

  if (Math.abs(gem.teVeelVerdeeld) >= 1) {
    const meer = gem.kostenVerschil >= 0;
    uit.push(regel('waarschuwing', `Inkoopprijs: een doorlopend gemiddelde geeft ${fmt(Math.abs(gem.kostenVerschil))} ${meer ? 'minder' : 'meer'} kosten`,
      `De app waardeert voorraad uit ${esc(String(Number(jaar) - 1))} nu tegen de prijs van ${esc(jaar)}. Daardoor is ${fmt(Math.abs(gem.teVeelVerdeeld))} ${gem.teVeelVerdeeld > 0 ? 'meer' : 'minder'} verdeeld over kosten en voorraad dan je hebt betaald.<br>` +
      gem.rijen.slice(0, 5).map(r => `${esc(r.artikel)}: ${r.begin} stuks uit vorig jaar van ${fmt(r.was)}, nu ${fmt(r.nu)}, doorlopend gemiddelde ${fmt(r.gemiddeld)}`).join('<br>') +
      (gem.rijen.length > 5 ? `<br>en nog ${gem.rijen.length - 5} artikelen` : '') +
      '<br><b>Alleen ter informatie:</b> je winst en aangifte rekenen hier niet mee. Bespreek de methode met je boekhouder.'));
  }

  // 5. Eindvoorraad van een afgesloten jaar. De voorraad op de pagina Voorraad is de stand
  // van nu; voor een jaar dat voorbij is moet de eindstand vastliggen, anders rekent de
  // aangifte van dat jaar met een lege voorraad.
  if (jaar !== lopendJaar() && Number(jaar) < Number(lopendJaar())) {
    const zonderEind = (state.COVERS || []).filter(c => (Number(c.voorraad) || 0) > 0 && c.jaren?.[jaar]?.eind == null);
    if (zonderEind.length) {
      uit.push(`<div class="ctrl-regel ctrl-waarschuwing" style="padding:10px 14px;display:flex;gap:10px;align-items:flex-start">
        <span aria-hidden="true">⚠️</span>
        <div style="flex:1"><div style="font-weight:600">${zonderEind.length} artikelen zonder eindvoorraad ${esc(jaar)}</div>
        <div class="muted" style="font-size:13px;margin-top:2px">Zonder eindstand telt de voorraad van ${esc(jaar)} als leeg in de aangifte. Leg de huidige voorraad vast als eindstand, maar alleen als er sinds 31 december niets is in- of verkocht. Pas anders de aantallen per artikel aan.</div></div>
        <button class="btn btn-sm" onclick="legEindvoorraadVast('${esc(jaar)}')">Leg vast</button></div>`);
    } else if ((state.COVERS || []).length) {
      uit.push(regel('ok', `Eindvoorraad ${jaar} is vastgelegd`));
    }
  }

  // 6. Facturen: nog open per jaareinde
  const eind = jaar + '-12-31';
  const alleFact = [...facturenVan('debiteur'), ...facturenVan('crediteur')].filter(f => String(f.datum) <= eind && f.status !== 'oninbaar');
  const openF = alleFact.filter(f => restBedrag(f) > 0.01);
  if (openF.length) {
    const deb = openF.filter(f => f.soort === 'debiteur'), cred = openF.filter(f => f.soort === 'crediteur');
    uit.push(regel('waarschuwing', `${openF.length} facturen nog niet (volledig) betaald`,
      `Te ontvangen ${fmt(deb.reduce((a, f) => a + restBedrag(f), 0))} (${deb.length}) · te betalen ${fmt(cred.reduce((a, f) => a + restBedrag(f), 0))} (${cred.length}). Je werkt kasstelsel: pas als de betaling in de bank staat telt hij mee. Controleer of ze echt nog open staan of dat de koppeling met de bank nog ontbreekt.`, 'inkoopfacturen'));
  } else if (alleFact.length) uit.push(regel('ok', 'Alle facturen zijn betaald of afgerond'));
  const zonderFactBijlage = alleFact.filter(f => jr(f.datum) === jaar && !heeftBonnetje('F-' + f.id));
  if (zonderFactBijlage.length) uit.push(regel('waarschuwing', `${zonderFactBijlage.length} facturen zonder bijgevoegd bestand`, 'Voeg het pdf- of beeldbestand bij de factuur toe; de Belastingdienst kan er bij een controle om vragen.', 'inkoopfacturen'));

  // 7. Uitgaven zonder bonnetje of factuur (ook via een gekoppelde factuur met bijlage)
  const metFactuurBijlage = new Set();
  alleFact.filter(f => heeftBonnetje('F-' + f.id)).forEach(f => (f.txIds || []).forEach(id => metFactuurBijlage.add(String(id))));
  const zonder = tx.filter(t => isUitgave(t) && !heeftBonnetje(t.id) && !metFactuurBijlage.has(String(t.id)))
    .sort((a, b) => Math.abs(b.bedrag) - Math.abs(a.bedrag));
  if (zonder.length) {
    uit.push(regel('waarschuwing', `${zonder.length} uitgaven zonder bonnetje of factuur`,
      'Grootste: <br>' + zonder.slice(0, 8).map(t => `${esc(t.datum)} ${esc(t.naam || '')} ${fmt(Math.abs(t.bedrag))}`).join('<br>'), 'bank'));
  } else if (tx.some(isUitgave)) uit.push(regel('ok', 'Alle uitgaven hebben een bonnetje of factuur'));

  // 8. Banksaldo op 31 december
  try {
    const saldo = banksaldoTot(jaar === lopendJaar() ? null : eind);
    uit.push(regel('info', `Banksaldo ${jaar === lopendJaar() ? 'nu' : 'per 31-12-' + jaar}: ${fmt(saldo)}`, 'Vergelijk dit bedrag met het saldo op je bankafschrift. Wijkt het af, dan mist er een mutatie of staat er een dubbele.'));
  } catch (e) { console.error(e); }

  // Echt afschriftsaldo en eigen vermogen (Balans)
  try {
    const m = balansModel(jaar);
    if (m.controle) {
      uit.push(!m.bank.ingevuld ? regel('info', 'Echt Revolut-saldo nog niet ingevuld', 'Vul het saldo van je afschrift in bij Balans; dan zie je meteen of er een bankboeking mist.', 'balans')
        : m.bank.klopt ? regel('ok', `Banksaldo klopt met Revolut op ${m.bank.datum.split('-').reverse().join('-')}`)
        : regel('waarschuwing', `Banksaldo wijkt ${fmt(Math.abs(m.bank.verschil))} af van Revolut`, m.bank.tips.map(esc).join('<br>'), 'balans'));
      uit.push(m.controle.klopt ? regel('ok', 'Het eigen vermogen sluit aan op winst en privé')
        : regel('waarschuwing', `Eigen vermogen: ${fmt(Math.abs(m.controle.verschil))} onverklaard verschil`, m.controle.oorzaken.map(o => `${esc(o.label)}: ${fmt(o.bedrag)}`).join('<br>'), 'balans'));
    }
  } catch (e) { console.error('Balanscontrole mislukt:', e); }

  // 9. Bank-inbox, wordt na het tekenen aangevuld
  uit.push('<div id="ja-inbox-regel"></div>');

  return uit;
}

/** Zet de huidige voorraad als eindstand van een afgesloten jaar, voor artikelen waar die ontbreekt. */
export function legEindvoorraadVast(jaar) {
  const doen = (state.COVERS || []).filter(c => (Number(c.voorraad) || 0) > 0 && c.jaren?.[jaar]?.eind == null);
  if (!doen.length) return;
  if (blokkeerJaar(jaar, 'vastleggen')) return;
  if (!window.confirm(`De huidige voorraad van ${doen.length} artikelen vastleggen als eindstand van ${jaar}?\n\nDoe dit alleen als er sinds 31 december ${jaar} niets is in- of verkocht.`)) return;
  maakHerstelpunt(`vóór vastleggen eindvoorraad ${jaar}`);
  for (const c of doen) c.jaren = { ...(c.jaren || {}), [jaar]: { ...(c.jaren?.[jaar] || {}), eind: Number(c.voorraad) || 0 } };
  saveCoversData();
  renderJaarafsluiting();
}

function inkoopTabel(inkoop) {
  const jaar = String(inkoop.jaar);
  const r = inkoop.rijen.map(x => `<tr><td>${esc(x.rekening)} ${esc(x.naam)}</td>
    <td style="text-align:right">${fmt(x.begin)}</td><td style="text-align:right">${fmt(x.ingekocht)}</td><td style="text-align:right"><strong>${fmt(x.aftrekbaar)}</strong></td>
    <td style="text-align:right">${fmt(x.voorraad)}</td><td style="text-align:right">${fmt(x.teVerdelen)}</td></tr>`).join('');
  const t = inkoop.totaal;
  return `<div class="card card-flush"><div class="table-wrap"><table class="tbl-compact">
    <thead><tr><th>Inkoop</th><th style="text-align:right">Beginvoorraad</th><th style="text-align:right">Betaald</th><th style="text-align:right">Wel aftrekbaar</th>
    <th style="text-align:right">Nog op voorraad</th><th style="text-align:right">Niet toegerekend</th></tr></thead>
    <tbody>${r}<tr style="font-weight:600;background:var(--accent-softer)"><td>Totaal</td><td style="text-align:right">${fmt(t.begin)}</td>
    <td style="text-align:right">${fmt(t.ingekocht)}</td><td style="text-align:right">${fmt(t.aftrekbaar)}</td>
    <td style="text-align:right">${fmt(t.voorraad)}</td><td style="text-align:right">${fmt(t.teVerdelen)}</td></tr></tbody></table></div></div>
    <p class="muted" style="font-size:13px;margin-top:6px">${jaar >= RETOUR_VANAF ? 'Beginvoorraad + betaald − aftrekbaar − voorraad hoort op ongeveer nul uit te komen; de rest staat bij “Niet toegerekend”. Retouren die weer op de plank liggen zijn van de kosten afgetrokken.' : 'Een negatief bedrag bij “Niet toegerekend” betekent dat je dit jaar inkoop aftrekt die je in een eerder jaar hebt betaald (kavels uit vorig jaar die nu zijn verkocht).'} “Wel aftrekbaar” is de inkoop van wat dit jaar is verkocht. “Nog op voorraad” telt pas mee in het jaar van verkoop.</p>`;
}

function bonnetjesInfo(tx) {
  const uitgaven = tx.filter(isUitgave);
  const met = uitgaven.filter(t => heeftBonnetje(t.id)).length;
  return `Bonnetjes: ${met} van ${uitgaven.length} uitgaven hebben een bonnetje of factuur in de app. Je moet ze 7 jaar bewaren; bank-afschriften alleen zijn bij een controle meestal niet genoeg voor inkopen.`;
}

export function renderJaarafsluiting() {
  const doel = el('jaarafsluiting-inhoud');
  if (!doel) return;
  const jaar = state.huidigJaar || lopendJaar();
  if (jaar === 'all') {
    doel.innerHTML = '<div class="card"><p>Kies rechtsboven één boekjaar om dat jaar af te sluiten.</p></div>';
    return;
  }
  try {
    const tx = txVanJaar(jaar);
    const inkoop = inkoopOverzicht(jaar);
    const m = aangifteModel(jaar);
    const { omzet, winst } = m.resultaat;
    const ib = ibOver(winst, jaar);
    doel.innerHTML = `
      <div class="section-head"><div class="section-titel">Controlelijst ${esc(jaar)}</div></div>
      <div class="card" style="padding:0">${checks(jaar, tx, inkoop).join('')}</div>
      <div class="section-head"><div class="section-titel">Inkoop: wel en niet meegeteld</div></div>
      ${inkoopTabel(inkoop)}
      <p class="muted" style="font-size:13px;margin:8px 0">${bonnetjesInfo(tx)}</p>
      <p class="muted" style="font-size:13px;margin:8px 0">Uren ${esc(jaar)}: ${nlU(totaalUren(jaar))} van ${URENCRITERIUM.toLocaleString('nl-NL')} (urencriterium, ter info).</p>
      <div class="section-head"><div class="section-titel">Resultaat</div></div>
      <div class="kpi-grid">
        <div class="kpi kpi--secondary"><div class="kpi-lbl">Omzet</div><div class="kpi-val">${fmt(omzet)}</div></div>
        <div class="kpi kpi--secondary"><div class="kpi-lbl">Fiscale winst</div><div class="kpi-val">${fmt(winst)}</div></div>
        <div class="kpi kpi--secondary"><div class="kpi-lbl">Geschatte inkomstenbelasting</div><div class="kpi-val">${fmt(ib)}</div></div>
      </div>
      ${korKaartPlek('jaarafsluiting', jaar, korKaart)}
      <div class="section-head"><div class="section-titel">Vergrendelen</div></div>
      <div class="card" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
        <div>${(state.VERGRENDELD || []).includes(jaar)
          ? `<strong>🔒 ${esc(jaar)} is vergrendeld.</strong><div class="muted" style="font-size:13px">Boekingen uit dit jaar kun je niet meer wijzigen, verwijderen of toevoegen. Correcties boek je als nieuwe boeking in de huidige periode. Kwartalen vergrendel je bij BTW.</div>`
          : `<strong>${esc(jaar)} is niet vergrendeld.</strong><div class="muted" style="font-size:13px">Vergrendel het jaar zodra de aangifte is ingediend. Dan kun je boekingen uit dat jaar niet meer wijzigen of verwijderen.</div>`}</div>
        <button class="btn" onclick="wisselVergrendeling('${esc(jaar)}')">${(state.VERGRENDELD || []).includes(jaar) ? 'Ontgrendelen' : 'Jaar vergrendelen'}</button>
      </div>
      <div class="section-head"><div class="section-titel">Aangifte</div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary" onclick="downloadAangiftePdf()">Download aangifte als pdf</button>
        <button class="btn" onclick="kopieerAangifte()">Kopieer aangiftegegevens</button>
        <button class="btn" onclick="downloadPeriodeExcel()">Per periode als Excel</button>
      </div>
      <div class="section-head"><div class="section-titel">Voor je boekhouder</div></div>
      <div class="card" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
        <div style="flex:1;min-width:260px"><strong>Boekhouder-pakket ${esc(jaar)}</strong>
          <div class="muted" style="font-size:13px">Eén zip met het Excel-bestand (met Balans en Grootboek), een samenvatting van de BTW per kwartaal en de jaarafsluiting, en alle bonnetjes en facturen van ${esc(jaar)} onder een duidelijke naam.</div>
          <div id="boekhouderpakket-status" class="muted" style="font-size:13px;margin-top:6px"></div></div>
        <button class="btn btn-primary" id="boekhouderpakket-knop" onclick="downloadBoekhouderPakket()">Download Boekhouder-pakket (.zip)</button>
      </div>`;
    telInbox().then(n => {
      const h = document.getElementById('ja-inbox-regel');
      if (!h) return;
      h.innerHTML = n == null ? regel('info', 'Bank-inbox kon niet worden gecontroleerd', 'Probeer de pagina opnieuw te openen.')
        : n > 0 ? regel('waarschuwing', `${n} nieuwe bankregels in de inbox nog niet verwerkt`, 'Verwerk of negeer ze eerst, anders ontbreken ze in de cijfers.', 'bank')
        : regel('ok', 'Bank-inbox is leeg');
    });
  } catch (e) {
    console.error('Jaarafsluiting mislukt:', e);
    doel.innerHTML = '<div class="card"><p>De jaarafsluiting kon niet worden berekend.</p></div>';
  }
}

export function wisselVergrendeling(jaar) {
  const aan = !(state.VERGRENDELD || []).includes(jaar);
  if (!aan && !window.confirm(`${jaar} ontgrendelen?\n\nAls de aangifte over ${jaar} al is ingediend, veranderen de cijfers als je boekingen wijzigt. Een correctie in de huidige periode is veiliger. Ontgrendel alleen als het echt moet.`)) return;
  zetJaarVergrendeld(jaar, aan);
  renderJaarafsluiting();
}

function korKaart(jaar) {
  const k = korStatus(jaar);
  const eur = n => fmt(Math.round(n));
  const kleur = k.niveau === 'over' ? 'var(--semantic-danger-bright)' : k.niveau === 'let-op' ? 'var(--semantic-warning-bright, #d98a00)' : 'var(--semantic-success-bright)';
  return `<div class="section-head"><div class="section-titel">KOR-omzetgrens</div></div>
    <div class="card"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><strong>${eur(k.omzet)} van ${eur(k.grens)}</strong><span style="color:${kleur};font-weight:600">${Math.round(k.pct * 100)}%</span></div>
    <div style="height:10px;border-radius:5px;background:var(--accent-softer);margin:8px 0;overflow:hidden"><div style="height:100%;width:${Math.min(100, k.pct * 100)}%;background:${kleur}"></div></div>
    <div class="muted" style="font-size:13px">${k.niveau === 'over' ? `Je zit ${eur(-k.ruimte)} boven de grens.` : `Nog ${eur(k.ruimte)} ruimte.`}
    ${k.prognose !== null ? ` Op dit tempo kom je dit jaar uit op ongeveer ${eur(k.prognose)}.` : ''}
    Dit is wat klanten betaalden (Bol bruto), dus hoger dan de omzet in je aangifte. Welke omzet precies meetelt, stem je af met je boekhouder of de Belastingdienst.</div>
    ${korExtraRegel(k)}${korOpbouw(k)}</div>`;
}
