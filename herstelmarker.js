// herstelmarker.js — zorgt dat na het terugzetten van een back-up geen enkel apparaat met verouderde lokale kopieën
// doorwerkt. De database zet bij elk herstel een markering in app_data (sleutel herstel_marker). Ziet een apparaat een
// markering die het nog niet kent, dan ruimt het de lokale kopie op van alles wat in de cloud staat en laadt opnieuw.
// Zonder dit zouden oude lokale lijsten (kostenplaatsen, btw verlegd, marge, ...) over de teruggezette gegevens heen gaan.

const MARKER = 'xtenate_herstel_marker';

/** Lokale sleutel → lijst in app_data. null = staat in een eigen tabel in de cloud. */
export const CLOUD_KOPIE = {
  xtenate_tx: null, xtenate_hist_tx_override: null, xtenate_hnvi: null, xtenate_relaties_cache: null,
  xtenate_covers: 'voorraad', xtenate_covers_voor_cloud: 'voorraad',
  xtenate_voorraad_groepen: 'groepen', xtenate_grootboek: 'grootboek', xtenate_rekeningen: 'rekeningen',
  xtenate_facturen: 'facturen', xtenate_nxt_factuur: 'facturen', xtenate_artikelregels: 'artikelregels',
  xtenate_factuur_instellingen: 'factuur_instellingen', xtenate_controle_instellingen: 'controle_instellingen',
  xtenate_btw_instellingen: 'btw_instellingen', xtenate_bedrijfsgegevens: 'bedrijfsgegevens', xtenate_km_instellingen: 'km_instellingen',
  xtenate_ritten: 'ritten', xtenate_nxt_rit: 'ritten', xtenate_uren: 'uren', xtenate_nxt_uur: 'uren',
  xtenate_activa: 'activa', xtenate_nxt_activum: 'activa', xtenate_veiling: 'veiling',
  xtenate_filament: 'filament', xtenate_filament_voor_cloud: 'filament', xtenate_kanalen: 'kanalen', xtenate_pakket: 'pakket', xtenate_eigen: 'eigen', xtenate_bol_koppel: 'bol_koppel',
  xtenate_hnvi_datums: 'hnvi_datums', xtenate_hnvi_extra: 'hnvi_extra', xtenate_relatie_extra: 'relatie_extra',
  xtenate_kostenplaats: 'kostenplaats', xtenate_btw_verlegd: 'btw_verlegd', xtenate_bol_maand: 'bol_maandcijfers',
  xtenate_marge: 'marge', xtenate_veiling_kosten: 'veiling_kosten', xtenate_vergrendeld: 'vergrendeld',
  xtenate_nxtTx: 'tellers', xtenate_nxtCover: 'tellers', xtenate_nxtHnvi: 'tellers'
};

/**
 * Wist de lokale kopie van alles wat in de cloud staat (of stond vlak voor het herstel). Een lijst die nooit in de
 * cloud heeft gestaan, blijft staan: daarvan is dit apparaat de enige bron.
 */
export function wisLokaleKopie(marker) {
  const inCloud = new Set(Array.isArray(marker?.sleutels) ? marker.sleutels : []);
  for (const [k, sleutel] of Object.entries(CLOUD_KOPIE)) if (sleutel === null || inCloud.has(sleutel)) localStorage.removeItem(k);
  localStorage.removeItem('xtenate_pending_queue_v2');
  localStorage.removeItem('xtenate_appdata_vuil');
}

/** Heeft een ander apparaat (of dit) intussen iets teruggezet? true = opgeruimd, de aanroeper moet herladen en stoppen. */
export function verwerkHerstelmarkering(marker) {
  try {
    if (!marker || !marker.id || localStorage.getItem(MARKER) === String(marker.id)) return false;
    localStorage.setItem(MARKER, String(marker.id));
    if (localStorage.getItem(MARKER) !== String(marker.id)) return false;   // opslag geblokkeerd: niet eindeloos herladen
    wisLokaleKopie(marker);
    return true;
  } catch { return false; }
}
