// hnvi.js — HNVI/Xtenate voorraadbeheer, inclusief AI-factuurimport.

import { blokkeerVergrendeld } from './storage.js?v=20261231b';
import { bedragUit, ddmm, esc, fmt, leegVlak } from './helpers.js?v=20261231b';
import { maakSorteerbaar } from './tables.js?v=20261231b';
import { vraagAi, leesJson, bestandBlok, zorgVoorAi } from './ai.js?v=20261231b';
import { saveHnviData, state } from './storage.js?v=20261231b';

/** Globaal boekjaar vertaald naar het hnvi-filter: 'all' betekent hier ''. */
const hnviJaar = () => (state.huidigJaar === 'all' ? '' : (state.huidigJaar || ''));
import { splitsLoten, lotAantal, lotVerkochtStuks } from './hnvilot.js?v=20261231b';
import { saveHnviToSupabase, deleteFromSupabase, addToPendingQueue } from './supabase-client-v2.js?v=20261231b';
import { downloadModelPdf } from './pdf.js?v=20261231b';
import { renderVeilingVergelijk } from './hnvi-veilingen.js?v=20261231b';

/** De loten zoals ze nu op het scherm staan: status- en jaarfilter meegenomen. */
function zichtbareLoten() {
  const st = document.getElementById('f-hnvi-status')?.value || '';
  const jaar = hnviJaar();
  return state.HNVI_LOTS
    .filter(i => {
      if (st && i.status !== st) return false;
      if (jaar && !String(i.datum || '').startsWith(jaar)) return false;
      return true;
    })
    .sort((a, b) => String(a.datum).localeCompare(String(b.datum)));
}

/** Lotenlijst als pdf, met dezelfde filters als het scherm. */
export function exporteerHnviPdf() {
  const st = document.getElementById('f-hnvi-status')?.value || '';
  const jaar = hnviJaar();
  const loten = zichtbareLoten();

  const kolommen = [
    { kop: 'Ingekocht',  breedte: 56 },
    { kop: 'Omschrijving', breedte: 132 },
    { kop: 'Factuur',    breedte: 52 },
    { kop: 'Inkoop',     breedte: 50, rechts: true },
    { kop: 'Verkocht',   breedte: 56 },
    { kop: 'Verkoop',    breedte: 50, rechts: true },
    { kop: 'Resultaat',  breedte: 55, rechts: true },
    { kop: 'Status',     breedte: 32 }
  ];

  let totInkoop = 0, totVerkoop = 0, aantalVerkocht = 0;
  const rijen = loten.map(l => {
    const inkoop = Number(l.inkoop) || 0;
    const verkoop = Number(l.verkoop) || 0;
    totInkoop += inkoop;
    const heeftVerkoop = l.verkoop != null && verkoop > 0;
    if (heeftVerkoop) { totVerkoop += verkoop; aantalVerkocht++; }
    const resultaat = heeftVerkoop ? verkoop - inkoop : null;
    return [
      l.datum ? ddmm(l.datum) : '\u2014',
      l.omschr || '',
      l.factuur || '',
      fmt(inkoop),
      l.verkoopDatum ? ddmm(l.verkoopDatum) : '',
      heeftVerkoop ? fmt(verkoop) : '\u2014',
      resultaat == null ? '\u2014' : (resultaat >= 0 ? '+' : '\u2013') + fmt(Math.abs(resultaat)),
      l.status === 'verkocht' ? 'verk.' : 'vrd.'
    ];
  });

  const resultaat = totVerkoop - loten
    .filter(l => l.verkoop != null && Number(l.verkoop) > 0)
    .reduce((s, l) => s + (Number(l.inkoop) || 0), 0);

  rijen.push({
    vet: true, streep: true,
    cellen: ['Totaal', `${loten.length} kavels`, '', fmt(totInkoop), '', fmt(totVerkoop),
             (resultaat >= 0 ? '+' : '\u2013') + fmt(Math.abs(resultaat)), '']
  });

  const inVoorraad = loten.filter(l => l.status !== 'verkocht');
  const waardeVoorraad = inVoorraad.reduce((s, l) => s + (Number(l.inkoop) || 0), 0);

  const d = new Date();
  const vandaag = `${String(d.getDate()).padStart(2,'0')}-${String(d.getMonth()+1).padStart(2,'0')}-${d.getFullYear()}`;
  const filters = [jaar ? `boekjaar ${jaar}` : 'alle jaren',
                   st ? (st === 'verkocht' ? 'alleen verkocht' : 'alleen op voorraad') : 'alle statussen'];

  downloadModelPdf({
    titel: 'Veiling: inkopen en verkopen',
    ondertitel: `${filters.join(' \u00b7 ')} \u00b7 opgemaakt op ${vandaag}`,
    blokken: [
      { type: 'tabel', kolommen, rijen },
      { type: 'kop', tekst: 'Samenvatting' },
      { type: 'regel', label: `Inkoopwaarde nog op voorraad (${inVoorraad.length} kavels)`, bedrag: waardeVoorraad },
      { type: 'regel', label: `Opbrengst verkochte kavels (${aantalVerkocht} kavels)`, bedrag: totVerkoop },
      { type: 'regel', label: 'Resultaat op verkochte kavels', bedrag: resultaat, totaal: true },
      { type: 'voet', tekst: 'Het resultaat is de opbrengst min de inkoopprijs van alleen de kavels die verkocht zijn. Kavels die nog op voorraad liggen tellen daar niet in mee; die staan als voorraadwaarde op de balans.' }
    ]
  }, jaar ? `Veiling_${jaar}.pdf` : 'Veiling_alle_jaren.pdf');
}

export function renderHNVI() {
  const st = document.getElementById('f-hnvi-status').value;
  const jaar = hnviJaar();
  const list = state.HNVI_LOTS.filter(i => {
    if (st && i.status !== st) return false;
    if (jaar && !i.datum.startsWith(jaar)) return false;
    return true;
  }).sort((a,b)=>b.datum.localeCompare(a.datum));

  const delen = splitsLoten(state.HNVI_LOTS);   // gedeeltelijk verkochte loten in verkocht- en voorraaddeel
  const vrd = delen.filter(i=>i.status==='voorraad');

  // Gefilterd op jaar voor inkoop/verkoop totalen
  const gefilterdOpJaar = jaar ? delen.filter(i=>i.datum.startsWith(jaar)) : delen;
  const totInkoop = gefilterdOpJaar.reduce((s,i)=>s+(Number(i.inkoop)||0),0);
  const vktJaar = gefilterdOpJaar.filter(i=>i.status==='verkocht');
  const totVerkoop = vktJaar.reduce((s,i)=>s+(Number(i.verkoop)||0),0);
  const winst = vktJaar.reduce((s,i)=>s+((Number(i.verkoop)||0)-(Number(i.inkoop)||0)),0);

  // Gemiddelde marge over alle verkochte loten (gefilterd)
  // Alleen loten met een echte inkoopprijs tellen mee; delen door nul (of door
  // een vervangende 1) leverde marges van duizenden procenten op.
  const metInkoop = vktJaar.filter(i => Number(i.inkoop) > 0);
  const avg = metInkoop.length
    ? Math.round(metInkoop.reduce((s,i)=>s+((Number(i.verkoop)||0)-Number(i.inkoop))/Number(i.inkoop)*100,0)/metInkoop.length)
    : null;
  const periodeLabel = jaar ? jaar : 'alle jaren';
  document.getElementById('hnvi-metrics').innerHTML = `
    <div class="metric"><div class="lbl">In voorraad</div><div class="val">${vrd.length} ${vrd.length === 1 ? 'kavel' : 'kavels'}</div></div>
    <div class="metric"><div class="lbl">Totaal inkoop</div><div class="val neg">${fmt(totInkoop)}</div><div class="sub">${periodeLabel}</div></div>
    <div class="metric"><div class="lbl">Totaal verkoop</div><div class="val pos">${fmt(totVerkoop)}</div><div class="sub">${vktJaar.length} ${vktJaar.length === 1 ? 'kavel' : 'kavels'} · ${periodeLabel}</div></div>
    <div class="metric"><div class="lbl">Winst / verlies</div><div class="val ${winst>=0?'pos':'neg'}">${winst>=0?'+':''}${fmt(winst)}</div></div>
    <div class="metric"><div class="lbl">Gem. marge</div><div class="val ${avg==null?'muted':avg>=0?'pos':'neg'}">${avg==null?'—':avg+'%'}</div><div class="sub">${metInkoop.length} ${metInkoop.length === 1 ? 'kavel' : 'kavels'} met inkoopprijs</div></div>`;

  // Reset checkboxes
  const deleteBtn = document.getElementById('hnvi-delete-btn');
  if (deleteBtn) deleteBtn.style.display = 'none';
  const checkAll = document.getElementById('hnvi-check-all');
  if (checkAll) { checkAll.checked = false; checkAll.indeterminate = false; }

  document.getElementById('hnvi-body').innerHTML = list.length ? list.map(i => {
    // Bij een lot van meerdere stuks waarvan een deel verkocht is, zet je de opbrengst
    // tegenover de inkoop van alleen het verkochte deel.
    const kost = lotAantal(i) > 1 && lotVerkochtStuks(i) > 0
      ? (Number(i.inkoop) || 0) * lotVerkochtStuks(i) / lotAantal(i)
      : (Number(i.inkoop) || 0);
    const w = i.verkoop!=null ? i.verkoop-kost : null;
    const pct = w!=null&&kost ? Math.round(w/kost*100) : null;
    return `<tr>
      <td style="padding-left:16px"><input type="checkbox" class="hnvi-check" data-key="${esc(i._key||i.id)}" onchange="updateHNVIDeleteBtn()"></td>
      <td class="muted" data-v="${esc(i.datum)}">${ddmm(i.datum)}</td>
      <td class="td-trunc">${esc(i.omschr)}${(() => {
        // Factuurnummer en notitie staan klein onder de naam. Het factuurnummer
        // komt uit het veilingblad en helpt een lot terugvinden op de factuur.
        const regels = [];
        if (lotAantal(i) > 1) regels.push(`${lotAantal(i)} stuks · ${lotVerkochtStuks(i)} verkocht`);
        if (i.opbrengstInBank) regels.push('opbrengst staat al in de bank');
        if (i.factuur) regels.push(`factuur ${esc(i.factuur)}`);
        if (i.noot) regels.push(esc(i.noot));
        return regels.length
          ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px">${regels.join(' \u00b7 ')}</div>`
          : '';
      })()}</td>
      <td style="text-align:right" data-v="${Number(i.inkoop)||0}">${fmt(i.inkoop)}${lotAantal(i) > 1 && lotVerkochtStuks(i) > 0 && lotVerkochtStuks(i) < lotAantal(i) ? `<div style="font-size:11px;color:var(--text-secondary)">verkocht deel ${fmt(kost)}</div>` : ''}</td>
      <td style="text-align:right" data-v="${Number(i.verkoop)||0}">${
        i.verkoop!=null&&i.verkoop>0
          ? `${fmt(i.verkoop)}${i.verkoopDatum?`<div style="font-size:11px;color:var(--text-secondary)">${ddmm(i.verkoopDatum)}</div>`:''}`
          : '—'}</td>
      <td style="text-align:right" data-v="${w||0}">${w!=null&&i.verkoop>0?`<span class="${w>=0?'pos':'neg'}">${w>=0?'+':''}${fmt(w)}</span><div style="font-size:11px;color:var(--text-secondary)">${pct}%</div>`:'—'}</td>
      <td data-v="${esc(i.status)}">${i.status==='verkocht'?(lotVerkochtStuks(i) < lotAantal(i) ? '<span class="badge badge-purple">deels verkocht</span>' : '<span class="badge badge-purple">verkocht</span>'):'<span class="badge badge-gray">op voorraad</span>'}</td>
      <td style="white-space:nowrap">
        <span class="sell-link" onclick="openHNVISell('${esc(i.id)}')">${i.status==='voorraad'?'Verkoop':'Wijzig'}</span>
        ${i.status==='verkocht'?`<span class="sell-link" style="color:var(--text-secondary)" onclick="wisHNVIVerkoop('${esc(i.id)}')">Wis</span>`:''}
        <span class="sell-link" style="color:var(--semantic-danger-bright)" onclick="verwijderHNVIItem('${esc(i._key||i.id)}')">Verwijder</span>
      </td>
    </tr>`;
  }).join('') : `<tr data-geen-sort="1"><td colspan="8">${leegVlak(
      state.HNVI_LOTS.length ? 'Geen kavels binnen deze filters' : 'Nog geen kavels toegevoegd',
      state.HNVI_LOTS.length ? 'Kies een ander jaar of een andere status.' : 'Voeg een kavel toe of lees een HNVI-factuur in.',
      '<button class="btn" onclick="openHNVIModal()">Kavel toevoegen</button>')}</td></tr>`;

  maakSorteerbaar(document.getElementById('tbl-hnvi'));
  renderVeilingVergelijk();
}

export function berekenHNVIInkoop() {
  const bod = bedragUit('hn-bod');
  if (bod > 0) {
    const inkoop = Math.round(bod * 1.17 * 1.21 * 100) / 100;
    document.getElementById('hn-ik').value = inkoop.toFixed(2);
  } else {
    document.getElementById('hn-ik').value = '';
  }
}

export function openHNVIModal() {
  state.hnviSellId = null;
  document.getElementById('hnvi-modal-title').textContent = 'Kavel toevoegen';
  document.getElementById('hn-save-btn').textContent = 'Opslaan';
  document.getElementById('hn-d').value = state.hnviLaatsteDatum;
  document.getElementById('hn-bod').value = '';
  document.getElementById('hn-ik').value = '';
  document.getElementById('hn-o').value = '';
  document.getElementById('hn-noot').value = '';
  document.getElementById('hn-vk').value = '';
  document.getElementById('hn-vd').value = '';
  document.getElementById('hn-aantal').value = '1';
  document.getElementById('hn-vaantal').value = '';
  document.getElementById('hn-inbank').checked = false;
  document.getElementById('modal-hnvi').classList.add('open');
}

export function openHNVISell(id) {
  state.hnviSellId = id;
  const i = state.HNVI_LOTS.find(x=>String(x.id)===String(id));
  document.getElementById('hnvi-modal-title').textContent = i.status==='verkocht' ? 'Verkoop wijzigen' : 'Verkoop registreren';
  document.getElementById('hn-save-btn').textContent = 'Opslaan';
  document.getElementById('hn-d').value = i.datum;
  document.getElementById('hn-bod').value = '';
  document.getElementById('hn-ik').value = i.inkoop;
  document.getElementById('hn-o').value = i.omschr;
  document.getElementById('hn-noot').value = i.noot || '';
  document.getElementById('hn-vk').value = i.verkoop || '';
  document.getElementById('hn-vd').value = i.verkoopDatum || '';
  document.getElementById('hn-aantal').value = String(lotAantal(i));
  document.getElementById('hn-vaantal').value = i.status === 'verkocht' ? String(lotVerkochtStuks(i)) : '';
  document.getElementById('hn-inbank').checked = !!i.opbrengstInBank;
  document.getElementById('modal-hnvi').classList.add('open');
}

export function closeHNVIModal() { document.getElementById('modal-hnvi').classList.remove('open'); }

export async function saveHNVI() {
  let gewijzigdLot = null;
  
  const vk = bedragUit('hn-vk');
  const vd = document.getElementById('hn-vd').value || null;
  // Aantal stuks en hoeveel daarvan verkocht zijn. Alles verkocht (of leeg
  // gelaten) is de gewone situatie en wordt niet apart bewaard.
  const aantal = Math.max(1, Math.floor(Number(document.getElementById('hn-aantal').value) || 1));
  const vRuw = document.getElementById('hn-vaantal').value;
  let vAantal = vRuw === '' ? null : Math.max(0, Math.min(aantal, Math.floor(Number(vRuw) || 0)));
  if (vk > 0 && vAantal === 0) vAantal = null;
  const deels = vk > 0 && vAantal != null && vAantal < aantal;
  const extra = {
    aantal: aantal > 1 ? aantal : null,
    verkochtAantal: deels ? vAantal : null,
    opbrengstInBank: vk > 0 && document.getElementById('hn-inbank').checked ? true : null
  };
  // Vergrendelde periode: kavelgegevens en verkopen van toen blijven staan. Een kavel van toen nu verkopen mag wel.
  {
    const oudLot = state.hnviSellId ? state.HNVI_LOTS.find(i => String(i.id) === String(state.hnviSellId)) : null;
    const d = document.getElementById('hn-d').value;
    const nieuwVk = vk > 0 ? vk : null, nieuwVd = vk > 0 ? vd : null;
    const datums = [];
    if (!oudLot) datums.push(d, nieuwVd);
    else {
      if (oudLot.datum !== d || Number(oudLot.inkoop || 0) !== Number(bedragUit('hn-ik') || 0) || String(oudLot.omschr || '') !== document.getElementById('hn-o').value) datums.push(oudLot.datum, d);
      if (Number(oudLot.verkoop || 0) !== Number(nieuwVk || 0) || String(oudLot.verkoopDatum || '') !== String(nieuwVd || '')) datums.push(oudLot.verkoopDatum, nieuwVd);
    }
    if (blokkeerVergrendeld(datums, oudLot ? 'wijzigen' : 'toevoegen', 'Kavel')) return;
  }
  if (state.hnviSellId) {
    const noot = document.getElementById('hn-noot').value;
    const bestaand = state.HNVI_LOTS.find(i => String(i.id)===String(state.hnviSellId)) || {};
    // Bestaande velden (factuur, _key, ...) blijven staan; alleen wat in het scherm staat verandert.
    gewijzigdLot = {
      ...bestaand,
      id: state.hnviSellId,
      datum: document.getElementById('hn-d').value,
      omschr: document.getElementById('hn-o').value,
      inkoop: bedragUit('hn-ik'),
      verkoop: vk > 0 ? vk : null,
      verkoopDatum: vk > 0 ? vd : null,
      status: vk > 0 ? 'verkocht' : 'voorraad',
      noot,
      ...extra
    };
    state.HNVI_LOTS = state.HNVI_LOTS.map(i => String(i.id)===String(state.hnviSellId) ? gewijzigdLot : i);
  } else {
    const newId = state.nxtHnvi++;
    state.hnviLaatsteDatum = document.getElementById('hn-d').value;
    gewijzigdLot = {
      id: newId,
      _key: String(newId),
      datum: state.hnviLaatsteDatum,
      omschr: document.getElementById('hn-o').value,
      inkoop: bedragUit('hn-ik'),
      verkoop: vk > 0 ? vk : null,
      verkoopDatum: vk > 0 ? vd : null,
      status: vk > 0 ? 'verkocht' : 'voorraad',
      noot: document.getElementById('hn-noot').value,
      ...extra
    };
    state.HNVI_LOTS.push(gewijzigdLot);
  }
  
  saveHnviData();
  
  // Naar Supabase sturen (of wachtrij als offline)
  try {
    const ok = await saveHnviToSupabase(gewijzigdLot);
    if (!ok) addToPendingQueue(gewijzigdLot, 'hnvi', false);
  } catch (err) {
    console.warn('Supabase niet bereikbaar, in wachtrij gezet:', err);
    addToPendingQueue(gewijzigdLot, 'hnvi', false);
  }
  
  closeHNVIModal();
  renderHNVI();
}

export async function wisHNVIVerkoop(id) {
  if (!window.confirm('Verkoopbedrag verwijderen en kavel terug op voorraad zetten?')) return;
  const gewijzigd = state.HNVI_LOTS.find(i => String(i.id)===String(id));
  if (!gewijzigd) return;
  if (blokkeerVergrendeld(gewijzigd.verkoopDatum || gewijzigd.datum, 'wijzigen', 'Kavel')) return;
  
  const bijgewerkt = {...gewijzigd, verkoop:null, verkoopDatum:null, status:'voorraad', verkochtAantal:null, opbrengstInBank:null};
  state.HNVI_LOTS = state.HNVI_LOTS.map(i => String(i.id)===String(id) ? bijgewerkt : i);
  saveHnviData();
  
  try {
    const ok = await saveHnviToSupabase(bijgewerkt);
    if (!ok) addToPendingQueue(bijgewerkt, 'hnvi', false);
  } catch (err) {
    console.warn('Supabase niet bereikbaar, in wachtrij gezet:', err);
    addToPendingQueue(bijgewerkt, 'hnvi', false);
  }
  
  renderHNVI();
}

export async function verwijderHNVIItem(key) {
  console.log(`🗑️  verwijderHNVIItem called: key=${key}`);
  
  if (!window.confirm('Deze kavel verwijderen?')) {
    console.log('Verwijdering geannuleerd');
    return;
  }
  
  const teVerwijderen = state.HNVI_LOTS.find(i => String(i._key||i.id) === String(key));
  console.log(`Found lot to delete:`, teVerwijderen);
  
  if (!teVerwijderen) {
    console.warn('Lot niet gevonden!');
    return;
  }
  if (blokkeerVergrendeld([teVerwijderen.datum, teVerwijderen.verkoopDatum], 'verwijderen', 'Kavel')) return;
  
  state.HNVI_LOTS = state.HNVI_LOTS.filter(i => String(i._key||i.id) !== String(key));
  saveHnviData();
  console.log(`Removed from state, calling deleteFromSupabase...`);
  
  try {
    const ok = await deleteFromSupabase(teVerwijderen.id, 'hnvi');
    console.log(`deleteFromSupabase returned:`, ok);
    if (!ok) {
      console.log(`Delete failed, adding to pending queue`);
      addToPendingQueue(teVerwijderen, 'delete', false, 'hnvi');
    }
  } catch (err) {
    console.error('Exception in verwijderHNVIItem:', err);
    addToPendingQueue(teVerwijderen, 'delete', false, 'hnvi');
  }
  
  renderHNVI();
}

export function toggleAllHNVI(cb) {
  document.querySelectorAll('.hnvi-check').forEach(c => c.checked = cb.checked);
  updateHNVIDeleteBtn();
}

export function updateHNVIDeleteBtn() {
  const aantal = document.querySelectorAll('.hnvi-check:checked').length;
  const btn = document.getElementById('hnvi-delete-btn');
  if (btn) {
    btn.style.display = aantal > 0 ? '' : 'none';
    btn.textContent = `🗑 Verwijder (${aantal})`;
  }
  const allCb = document.getElementById('hnvi-check-all');
  if (allCb) {
    const all = document.querySelectorAll('.hnvi-check');
    allCb.indeterminate = aantal > 0 && aantal < all.length;
    allCb.checked = aantal === all.length && all.length > 0;
  }
}

export async function verwijderGeselecteerdeHNVI() {
  console.log('🗑️  verwijderGeselecteerdeHNVI called');
  
  const checked = [...document.querySelectorAll('.hnvi-check:checked')];
  if (checked.length === 0) {
    console.log('Geen items geselecteerd');
    return;
  }
  
  if (!window.confirm(`Weet je zeker dat je ${checked.length} item(s) wilt verwijderen?`)) {
    console.log('Verwijdering geannuleerd');
    return;
  }
  
  const teVerwijderen = new Set(checked.map(c => c.dataset.key));
  const lotsToDel = state.HNVI_LOTS.filter(i => teVerwijderen.has(String(i._key||i.id)));
  if (blokkeerVergrendeld(lotsToDel.flatMap(l => [l.datum, l.verkoopDatum]), 'verwijderen', 'Kavel')) return;
  
  console.log(`Verwijdert ${lotsToDel.length} loten:`, lotsToDel.map(l => l.id));
  
  // Verwijder uit state
  state.HNVI_LOTS = state.HNVI_LOTS.filter(i => !teVerwijderen.has(String(i._key||i.id)));
  saveHnviData();
  
  // Stuur ELKE deletion naar Supabase
  for (const lot of lotsToDel) {
    try {
      console.log(`Deleting lot ${lot.id} from Supabase...`);
      const ok = await deleteFromSupabase(lot.id, 'hnvi');
      if (!ok) {
        console.warn(`Delete van lot ${lot.id} faalde, in wachtrij`);
        addToPendingQueue(lot, 'delete', false, 'hnvi');
      }
    } catch (err) {
      console.error(`Exception deleting lot ${lot.id}:`, err);
      addToPendingQueue(lot, 'delete', false, 'hnvi');
    }
  }
  
  renderHNVI();
}

/** Controleert wat AI teruggeeft; één onbruikbare regel keurt de hele factuur af, zodat er niets stil wegvalt. */
function leesHnviItems(uit) {
  if (!Array.isArray(uit) || !uit.length) throw new Error('geen items gevonden op deze factuur');
  return uit.map(i => {
    const omschrijving = String(i?.omschrijving || '').trim();
    const datum = String(i?.datum || '');
    const inkoop = Number(i?.inkoop);
    if (!omschrijving || !/^\d{4}-\d{2}-\d{2}$/.test(datum) || !Number.isFinite(inkoop) || inkoop <= 0) {
      throw new Error('AI gaf een onvolledige regel (omschrijving, datum of bedrag ontbreekt)');
    }
    const factuur = String(i?.factuurnummer ?? '').trim();
    return { omschrijving, datum, inkoop, factuur: /^(null|onbekend|-)$/i.test(factuur) ? '' : factuur };
  });
}

// ─── Dubbele facturen ──────────────────────────────────────────────────────
let importGroepen = [];   // per factuur in de huidige selectie: { bestand, factuur, reden, toch }

const nrSleutel = v => String(v ?? '').trim().replace(/\.0+$/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const tekstSleutel = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Hoeveel van deze regels staan al als lot in de lijst (elk lot telt hooguit één keer)? */
function aantalBekend(regels, loten) {
  const gebruikt = new Set();
  return regels.filter(r => {
    const i = loten.findIndex((l, n) => !gebruikt.has(n) && l.datum === r.datum
      && tekstSleutel(l.omschr) === tekstSleutel(r.omschrijving) && Math.abs(Number(l.inkoop) - r.inkoop) <= 0.02);
    if (i < 0) return false;
    gebruikt.add(i);
    return true;
  }).length;
}

/**
 * Verdeelt de ingelezen regels in facturen en merkt de facturen die er al lijken te zijn: hetzelfde
 * factuurnummer, of dezelfde regels (datum, omschrijving, bedrag). Zo'n factuur gaat niet mee
 * tenzij je "toch importeren" aanvinkt.
 */
function beoordeelFacturen(items, bestaand) {
  const bekend = [...bestaand];
  const groepen = [], index = new Map();
  items.forEach(it => {
    const sleutel = `${it.bestandNr}|${nrSleutel(it.factuur)}`;
    if (!index.has(sleutel)) {
      index.set(sleutel, groepen.length);
      groepen.push({ bestand: it.bestand, factuur: it.factuur, reden: '', toch: false, regels: [] });
    }
    it.groep = index.get(sleutel);
    groepen[it.groep].regels.push(it);
  });
  for (const g of groepen) {
    const nr = nrSleutel(g.factuur);
    const zonderNummer = bekend.filter(l => !nrSleutel(l.factuur));
    const alle = aantalBekend(g.regels, bekend);
    const los = aantalBekend(g.regels, nr ? zonderNummer : bekend);
    if (nr && bekend.some(l => nrSleutel(l.factuur) === nr)) g.reden = `factuurnummer ${g.factuur} staat al bij je kavels`;
    else if (alle === g.regels.length) g.reden = 'alle regels staan al bij je kavels (zelfde datum, omschrijving en bedrag)';
    else if (los) g.reden = `${los} van ${g.regels.length} regels lijken al bij je kavels te staan`;
    if (!g.reden) bekend.push(...g.regels.map(r => ({ datum: r.datum, omschr: r.omschrijving, inkoop: r.inkoop, factuur: r.factuur })));
  }
  return groepen;
}

const gaatMee = it => { const g = importGroepen[it.groep]; return !g || !g.reden || g.toch; };

export function hnviTochImporteren(nr, aan) {
  if (importGroepen[nr]) importGroepen[nr].toch = !!aan;
  tekenImportVoorbeeld();
}

function tekenImportVoorbeeld() {
  const fmt2 = n => '€ ' + Number(n).toLocaleString('nl-NL', {minimumFractionDigits:2, maximumFractionDigits:2});
  const mee = state.hnviImportItems.filter(gaatMee);
  const waarschuwingen = importGroepen.map((g, n) => !g.reden ? '' : `
    <div class="alert alert-warn" style="margin-bottom:8px;font-size:13px">
      <div><b>Dubbel? ${esc(g.bestand)}</b>: ${esc(g.reden)}. Deze factuur (${g.regels.length} ${g.regels.length === 1 ? 'regel' : 'regels'}) ${g.toch ? 'wordt toch geïmporteerd' : 'wordt niet geïmporteerd'}.
      <label style="display:block;margin-top:6px"><input type="checkbox" ${g.toch ? 'checked' : ''} onchange="hnviTochImporteren(${n}, this.checked)"> Toch importeren</label></div>
    </div>`).join('');
  const cel = 'padding:7px 8px;border-bottom:1px solid var(--border-default)';
  document.getElementById('hnvi-factuur-preview').innerHTML = `${waarschuwingen}
    <table style="width:100%;font-size:13px;border-collapse:collapse">
      <thead><tr>
        <th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border-default);color:var(--text-secondary);font-weight:500">Omschrijving</th>
        <th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border-default);color:var(--text-secondary);font-weight:500">Datum</th>
        <th style="text-align:right;padding:6px 8px;border-bottom:1px solid var(--border-default);color:var(--text-secondary);font-weight:500">Inkoop incl.</th>
      </tr></thead>
      <tbody>${state.hnviImportItems.map(i => `<tr style="${gaatMee(i) ? '' : 'opacity:.45;text-decoration:line-through'}">
        <td style="${cel}">${esc(i.omschrijving)}${i.factuur ? `<div class="muted" style="font-size:11px">factuur ${esc(i.factuur)}</div>` : ''}</td>
        <td style="${cel};color:var(--text-secondary);white-space:nowrap">${i.datum.slice(8,10)}-${i.datum.slice(5,7)}</td>
        <td style="${cel};text-align:right;font-weight:500;white-space:nowrap">${fmt2(i.inkoop)}</td>
      </tr>`).join('')}</tbody>
      <tfoot><tr>
        <td colspan="2" style="padding:8px 8px 0;font-weight:600">Totaal ${mee.length} items</td>
        <td style="padding:8px 8px 0;text-align:right;font-weight:600">${fmt2(mee.reduce((s,i)=>s+(Number(i.inkoop)||0),0))}</td>
      </tr></tfoot>
    </table>`;
  const knop = document.getElementById('hnvi-factuur-btn');
  knop.style.display = '';
  knop.disabled = !mee.length;
  knop.textContent = `Importeer ${mee.length} items`;
}

export async function importHNVIFactuur(input) {
  const files = [...input.files];
  if (!files.length) return;
  input.value = '';
  // Zelfde weg als de bonnenscanner: AI aan, en via claude-proxy (of de lokale sleutel als terugval).
  if (!(await zorgVoorAi('lezen'))) return;

  state.hnviImportItems = [];
  const fouten = [];
  document.getElementById('hnvi-factuur-status').textContent = `0 / ${files.length} facturen uitgelezen...`;
  document.getElementById('hnvi-factuur-preview').innerHTML = '';
  document.getElementById('hnvi-factuur-btn').style.display = 'none';
  document.getElementById('modal-hnvi-factuur').classList.add('open');

  const prompt = `Dit is een HNVI veilingfactuur. Lees alle gekochte items uit en bereken de inkoopprijs per item inclusief veilinggeld en BTW naar rato.

Bereken zo:
- Totaal biedingen = som van alle biedprijzen
- Extra kosten = veilinggeld + BTW over veilinggeld + BTW over biedingen (alles wat bovenop de biedingen komt)
- Per item: inkoopprijs incl = biedprijs + (biedprijs / totaal biedingen) * extra kosten
- Rond af op 2 decimalen

Geef een JSON array terug, ALLEEN JSON, geen uitleg:
[{"omschrijving":"A001 Voorbeeldartikel","datum":"2026-01-01","inkoop":12.34,"factuurnummer":"2026-00000"},...]

Factuurnummer en datum staan bovenaan. Zet bij elk item het factuurnummer precies zoals het op de factuur staat (of null als je het niet ziet) en gebruik de factuurdatum als datum (formaat YYYY-MM-DD).
Als er meerdere identieke items zijn (bijv 4x iPhone SE) maak dan voor elk een aparte regel.`;

  for (let f = 0; f < files.length; f++) {
    const file = files[f];
    document.getElementById('hnvi-factuur-status').textContent = `${f + 1} / ${files.length} — ${file.name} uitgelezen...`;
    try {
      const antwoord = await vraagAi({
        taak: 'lezen',
        inhoud: [await bestandBlok(file), { type: 'text', text: prompt }],
        maxTokens: 6000
      });
      state.hnviImportItems.push(...leesHnviItems(leesJson(antwoord)).map(i => ({ ...i, bestand: file.name, bestandNr: f })));
    } catch (err) {
      fouten.push(`${file.name}: ${err.message}`);
    }
  }

  // Sorteer op datum
  state.hnviImportItems.sort((a,b) => a.datum.localeCompare(b.datum));

  // Een mislukte factuur blijft zichtbaar, zodat je niet denkt dat alles is ingelezen.
  const gelukt = files.length - fouten.length;
  const fouttekst = fouten.length ? ` Niet gelukt: ${fouten.join(' | ')}` : '';
  if (!state.hnviImportItems.length) {
    document.getElementById('hnvi-factuur-status').textContent = `Niets ingelezen.${fouttekst}`;
    return;
  }
  document.getElementById('hnvi-factuur-status').textContent = `${state.hnviImportItems.length} items gevonden uit ${gelukt} van ${files.length} facturen — controleer en importeer:${fouttekst}`;
  importGroepen = beoordeelFacturen(state.hnviImportItems, state.HNVI_LOTS || []);
  tekenImportVoorbeeld();
}

export async function bevestigHNVIImport() {
  if (blokkeerVergrendeld(state.hnviImportItems.filter(gaatMee).map(i => i.datum), 'importeren', 'Kavel')) return;
  // Meteen leegmaken, zodat een dubbele klik niet twee keer importeert.
  const items = state.hnviImportItems.filter(gaatMee);
  state.hnviImportItems = [];
  if (!items.length) return;
  const nieuw = items.map(item => {
    const impId = state.nxtHnvi++;
    return {
      id: impId,
      _key: String(impId),
      datum: item.datum,
      omschr: item.omschrijving,
      inkoop: item.inkoop,
      verkoop: null,
      status: 'voorraad',
      factuur: item.factuur || ''
    };
  });
  state.HNVI_LOTS.push(...nieuw);
  saveHnviData();
  document.getElementById('modal-hnvi-factuur').classList.remove('open');
  renderHNVI();

  // Ook naar Supabase (of in de wachtrij), net als bij "+ Lot toevoegen"; anders zijn ze na herladen weg.
  for (const lot of nieuw) {
    try {
      const ok = await saveHnviToSupabase(lot);
      if (!ok) addToPendingQueue(lot, 'hnvi', false);
    } catch (err) {
      console.warn('Supabase niet bereikbaar, in wachtrij gezet:', err);
      addToPendingQueue(lot, 'hnvi', false);
    }
  }
}
