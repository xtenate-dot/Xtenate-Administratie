// herinnering.js — zet voor een te late verkoopfactuur een nette betalingsherinnering klaar.
// Het verstuurt niets zelf: het opent je mailprogramma met de tekst al ingevuld, zodat je hem
// nog kunt aanpassen en zelf verstuurt.

import { fmt } from './helpers.js?v=20261210b';
import { BEDRIJFSGEGEVENS } from './storage.js?v=20261210b';
import { vindRelatie } from './relaties.js?v=20261210b';
import { restBedrag, dagenTeLaat, factuurStatus } from './facturen.js?v=20261210b';

const datumNl = iso => String(iso || '').split('-').reverse().join('-');

/** De herinnering voor één factuur, of null als die niet te laat is of geen verkoopfactuur. */
export function maakHerinnering(f, peildatum) {
  if (!f || f.soort !== 'debiteur') return null;
  if (factuurStatus(f, peildatum) !== 'vervallen') return null;
  const r = f.relatieId ? vindRelatie(f.relatieId) : null;
  const dagen = dagenTeLaat(f, peildatum);
  const nr = f.factuurnummer ? ` ${f.factuurnummer}` : '';
  const afzender = (BEDRIJFSGEGEVENS && BEDRIJFSGEGEVENS.naam) || '';
  const onderwerp = `Betalingsherinnering factuur${nr}`;
  const tekst = [
    `Beste ${(r && r.bedrijfsnaam) || f.relatie || 'klant'},`,
    '',
    `Volgens onze administratie hebben wij voor factuur${nr} van ${datumNl(f.datum)} (vervaldatum ${datumNl(f.vervaldatum || f.datum)}) nog geen betaling ontvangen. De factuur is inmiddels ${dagen} ${dagen === 1 ? 'dag' : 'dagen'} over de vervaldatum.`,
    '',
    `Openstaand bedrag: ${fmt(restBedrag(f))}`,
    '',
    'Wil je dit bedrag zo spoedig mogelijk overmaken? Heb je al betaald, dan kun je dit bericht als niet verzonden beschouwen. Is er iets niet duidelijk, laat het me dan weten.',
    '',
    'Met vriendelijke groet,',
    afzender
  ].join('\n');
  const aan = (r && r.email) || '';
  const mailto = `mailto:${encodeURIComponent(aan).replace(/%40/g, '@')}?subject=${encodeURIComponent(onderwerp)}&body=${encodeURIComponent(tekst)}`;
  return { aan, onderwerp, tekst, mailto };
}
