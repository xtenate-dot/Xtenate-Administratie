// aibank.js — AI-voorstellen voor de regels van een bankafschrift (Revolut CSV of bank-inbox).
//
// Haiku krijgt per regel alleen datum, bedrag, richting en omschrijving, plus je grootboekschema, de namen van je
// relaties en (per regel) hooguit drie openstaande facturen die lokaal al op bedrag of naam lijken. Hij stelt
// grootboek, een nette naam/relatie, het btw-type (verlegd 4a/4b voor een buitenlandse dienst) en een factuur voor.
// De app controleert alles zelf: het grootboek moet in je schema staan, een factuur telt alleen als het bedrag
// precies klopt, 4a of 4b volgt uit het land. Bestaande keuzes (vaste regels, eerder zo geboekt, wat jij zelf
// koos) worden nooit overschreven. Niets wordt geboekt; dat blijft jouw klik op Importeer.

import { state } from './storage.js?v=20270101c';
import { vraagAi, leesJson, AiFout } from './ai.js?v=20270101c';
import { schemaTekst, leveranciersHistorie, zelfdeNaam, landRubriek } from './aiscan.js?v=20270101c';

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
export const BATCH = 40;

const SYSTEEM = `Je helpt een Nederlandse eenmanszaak (KOR, geen btw-afdracht) met het verwerken van regels van een bankafschrift.
Je krijgt een lijst bankregels en geeft voor elke regel een voorstel. Antwoord met ALLEEN een JSON-array, zonder uitleg eromheen:
[{"i": nummer van de regel, "grootboek": nummer uit het schema of null, "naam": nette naam van de tegenpartij of null, "relatie": exacte naam uit de lijst relaties of null, "btw_type": "verlegd" | "geen", "land": "tweeletterige landcode van de tegenpartij of null", "factuur": id uit de meegegeven facturen of null, "zekerheid": "hoog" | "midden" | "laag", "toelichting": "korte zin in het Nederlands"}]

Regels:
- Per regel staat "vast": welke velden al vaststaan (bijvoorbeeld het grootboek). Geef voor die velden null terug.
- "grootboek": kies uitsluitend een nummer uit het schema; weet je het niet, geef null. Verzin niets.
- "btw_type": "verlegd" alleen voor een zakelijke DIENST van een buitenlandse partij die geen btw rekent (advertenties zoals Meta/Facebook Ads of Google Ads, software of abonnementen zoals Anthropic/Claude, hosting). Bij kaartbetalingen staan zulke partijen vaak als FACEBK, GOOGLE*ADS, ANTHROPIC, CLAUDE.AI. Goederen, Nederlandse partijen, bankkosten en inkomsten zijn "geen". Geef bij "verlegd" altijd het "land" van de entiteit die factureert (Meta Platforms Ireland = IE, Google Ireland = IE, Anthropic = US tenzij de omschrijving Ierland noemt).
- "factuur": kies alleen een van de meegegeven facturen als bedrag en tegenpartij duidelijk bij de regel passen, anders null.
- "naam": alleen als de huidige naam een onleesbare bankomschrijving is; anders null.
Neem alle regels op in je antwoord, in dezelfde volgorde.`;

/** Bouwt het verzoek voor één groep regels. `rijen` = [{ i, rij, kandidaten:[{id,relatie,nummer,rest}] }]. */
export function bouwBankVraag(items) {
  const relaties = (state.RELATIES || []).map(r => r.naam).filter(Boolean).slice(0, 150);
  const regels = items.map(({ i, rij, kandidaten }) => ({
    i, datum: rij.datum, bedrag: rij.bedrag, richting: rij.type === 'inkomst' || rij.type === 'prive_storting' ? 'bij' : 'af',
    omschrijving: `${rij.naam}${rij.omschr ? ' | ' + rij.omschr : ''}`.slice(0, 120),
    vast: [rij.gb ? 'grootboek' : null, rij.herkomst === 'onbekend' ? null : 'naam'].filter(Boolean),
    ...(kandidaten?.length ? { facturen: kandidaten.map(k => ({ id: k.id, relatie: k.relatie, nummer: k.nummer || '', rest: k.rest })) } : {})
  }));
  return `Grootboekschema:\n${schemaTekst()}\n\nRelaties:\n${relaties.length ? relaties.join('\n') : '(geen)'}\n\nBankregels (JSON):\n${JSON.stringify(regels)}`;
}

/**
 * Controleert het antwoord van AI en vertaalt het naar wijzigingen per regel.
 * `items` zijn dezelfde als bij bouwBankVraag. Geeft { i: voorstel } terug; een voorstel bevat alleen wat de app
 * echt mag toepassen, plus `notities` voor in het overzicht.
 */
export function normaliseerBankVoorstellen(ruw, items, { grootboek = state.GROOTBOEK, relaties = state.RELATIES, historie = leveranciersHistorie() } = {}) {
  const uit = {};
  if (!Array.isArray(ruw)) return uit;
  const bekend = new Set((grootboek || []).filter(g => !g.gearchiveerd).map(g => String(g.nummer)));
  for (const a of ruw) {
    const item = items.find(x => x.i === Number(a?.i));
    if (!item) continue;
    const { rij, kandidaten = [] } = item;
    const v = { notities: [], zekerheid: ['hoog', 'midden', 'laag'].includes(a.zekerheid) ? a.zekerheid : 'midden', toelichting: String(a.toelichting || '').slice(0, 140) };

    // grootboek: alleen als de regel er nog geen heeft; eerdere boekingen bij dezelfde partij gaan voor
    if (!rij.gb) {
      const gb = a.grootboek && bekend.has(String(a.grootboek)) && !['600', '601'].includes(String(a.grootboek)) ? String(a.grootboek) : '';
      const h = historie.find(x => x.gb && zelfdeNaam(x.naam, rij.naam));
      const keuze = h && bekend.has(h.gb) ? h.gb : gb;
      if (keuze) v.gb = keuze;
      else if (a.grootboek) v.notities.push(`grootboek ${a.grootboek} staat niet in je schema`);
    }
    // naam: alleen bij een onleesbare bankomschrijving
    if (rij.herkomst === 'onbekend' && a.naam && String(a.naam).trim().length >= 2) v.naam = String(a.naam).trim().slice(0, 60);
    // relatie: alleen een bestaande
    if (a.relatie) {
      const r = (relaties || []).find(x => zelfdeNaam(x.naam, a.relatie));
      if (r) v.relatieId = r.id;
    }
    // btw verlegd: alleen bij een uitgave; 4a/4b volgt uit het land
    if (a.btw_type === 'verlegd' && rij.type === 'uitgave') {
      const rub = landRubriek(a.land);
      if (rub) { v.verlegd = rub; v.land = String(a.land).toUpperCase(); }
      else v.notities.push(a.land && String(a.land).toUpperCase() === 'NL' ? 'Nederlandse partij: geen verlegde btw' : 'buitenlandse dienst herkend, maar het land is onbekend: kies zelf 4a of 4b');
    }
    // factuur: alleen uit de kandidaten en alleen bij exact hetzelfde bedrag
    if (a.factuur) {
      const f = kandidaten.find(k => String(k.id) === String(a.factuur));
      if (!f) v.notities.push('voorgestelde factuur hoort niet bij deze regel');
      else if (Math.abs(f.rest - rij.bedrag) < 0.005) { v.factuurId = f.id; v.notities.push(`factuur ${f.nummer || f.relatie}: bedrag klopt`); }
      else v.notities.push(`factuur ${f.nummer || f.relatie} lijkt te passen, maar het bedrag wijkt af (rest ${f.rest.toFixed(2).replace('.', ',')} tegen ${rij.bedrag.toFixed(2).replace('.', ',')}); niet gekoppeld`);
    }
    uit[item.i] = v;
  }
  return uit;
}

/**
 * Vraagt Haiku om voorstellen voor een lijst regels, in groepen van BATCH. `voortgang(tekst)` krijgt statusregels.
 * Geeft { voorstellen: {i: voorstel}, aantalGelezen }. Gooit AiFout bij een mislukte aanroep.
 */
export async function genereerBankVoorstellen(items, voortgang = () => {}) {
  const alle = {};
  let gelezen = 0;
  const historie = leveranciersHistorie();
  for (let s = 0; s < items.length; s += BATCH) {
    const groep = items.slice(s, s + BATCH);
    voortgang(`✨ AI kijkt naar regel ${s + 1} t/m ${s + groep.length} van ${items.length}…`);
    const tekst = await vraagAi({ taak: 'snel', maxTokens: 6000, system: SYSTEEM, inhoud: bouwBankVraag(groep) });
    Object.assign(alle, normaliseerBankVoorstellen(leesJson(tekst), groep, { historie }));
    gelezen += groep.length;
  }
  return { voorstellen: alle, aantalGelezen: gelezen };
}

export { AiFout };
