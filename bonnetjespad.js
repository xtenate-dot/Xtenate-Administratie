// bonnetjespad.js — paden van bijlagen in Supabase Storage (bucket "bonnetjes").
//
// Nieuw:  <uid>/<jjjj>/<mm>/<bid>-<bestandsnaam>   (jaar en maand van de boeking of factuur, anders van de uploaddatum)
// Oud:    <uid>/<bid>                              (blijft werken als terugval)
// De eerste map is altijd de gebruiker: daar controleren de rechten van de bucket op.

/** Alleen tekens die Supabase Storage in een pad accepteert; lengte begrensd, extensie blijft. */
export function veiligeNaam(naam) {
  const s = String(naam || 'bijlage').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const punt = s.lastIndexOf('.');
  const basis = (punt > 0 ? s.slice(0, punt) : s).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'bijlage';
  const ext = punt > 0 ? s.slice(punt + 1).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase() : '';
  return ext ? `${basis}.${ext}` : basis;
}

/** Jaar en maand uit een datum (jjjj-mm-dd of een tijdstempel); null als dat niet lukt. */
export function jaarMaand(datum) {
  const m = /^(\d{4})-(\d{2})/.exec(String(datum || ''));
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  return { jaar: m[1], maand: m[2] };
}

/** Het nieuwe pad. `datum` = boekings- of factuurdatum, `terugval` = uploaddatum. */
export function nieuwPad(uid, bid, naam, datum, terugval) {
  const jm = jaarMaand(datum) || jaarMaand(terugval) || jaarMaand(new Date().toISOString());
  return `${uid}/${jm.jaar}/${jm.maand}/${bid}-${veiligeNaam(naam)}`;
}

export const oudPad = (uid, bid) => `${uid}/${bid}`;

/** In deze volgorde proberen: het opgeslagen pad, dan het oude pad. */
export function padKandidaten(uid, m) {
  return [...new Set([m?.pad, oudPad(uid, m?.bid)].filter(Boolean))];
}

export const isNieuwPad = (uid, pad) => !!pad && pad !== oudPad(uid, pad.split('/').pop());
