// wisalles.js — "Alles wissen": haalt ALLE gegevens van dit account weg, in de cloud én in deze browser.
// Bedoeld voor een testaccount of om helemaal opnieuw te beginnen.
//
// Volgorde (veilig): eerst de cloud, pas als dat helemaal lukt de browser. Mislukt de cloud, dan blijft
// lokaal alles staan. Een herstelpunt in de browser wordt vooraf gemaakt (blijft ook na het wissen).
//
// Blijft bewust staan: de bankkoppeling zelf (bank_koppelingen), de nachtelijke cloud-back-ups
// (cloud_backups), het logboek, je login en je weergave-instellingen (thema, stijl, menu).

import { getClient, heeftClient } from './supabase.js?v=20261224a';
import { pendingQueue } from './supabase-client-v2.js?v=20261224a';

// Volgorde: kinderen vóór ouders waar dat uitmaakt; app_data en instellingen als laatste.
export const CLOUD_TABELLEN = [
  ['boekingen', 'boekingen'], ['hnvi_loten', 'Veilingkavels'], ['voorraadstanden', 'voorraadstanden'], ['voorraadartikelen', 'voorraadartikelen'],
  ['productgroepen', 'productgroepen'], ['relaties', 'relaties'], ['bonnetjes', 'bonnetjes'], ['bank_inbox', 'bankregels in de inbox'],
  ['controle_negeer', 'genegeerde controlepunten'], ['bol_bestellingen', 'Bol-bestellingen'], ['bol_facturen', 'Bol-facturen'],
  ['bol_retouren', 'Bol-retouren'], ['instellingen', 'instellingen'], ['app_data', 'lijsten en instellingen']
];

const BEHOUD_LOKAAL = new Set([
  'xtenate_eigenaar', 'xtenate_herstelpunten', 'xtenate_logboek', 'xtenate_logboek_wachtrij', 'xtenate_logboek_cloud_uit_tot', 'xtenate_auth',
  'xtenate_thema', 'xtenate_stijl', 'xtenate_menu_ingeklapt', 'xtenate_nav_groepen_dicht', 'xtenate_sync_url', 'xtenate_sync_aan',
  'xtenate_apikey', 'xtenate_laatste_backup', 'xtenate_net_geregistreerd'
]);

const isOnbekend = e => {
  const t = `${e?.message || ''} ${e?.details || ''}`.toLowerCase();
  return e?.code === '42P01' || t.includes('does not exist') || t.includes('schema cache') || t.includes('could not find the table');
};

async function sessie() {
  if (!heeftClient()) return { fout: 'Geen verbinding met Supabase. Er is niets gewist.' };
  const sb = await getClient();
  const s = await sb.auth.getSession();
  const userId = s?.data?.session?.user?.id;
  if (!userId) return { fout: 'Niet ingelogd bij Supabase. Er is niets gewist.' };
  return { sb, userId };
}

/** Telt wat er in de cloud zou verdwijnen (alleen tellen, niets verwijderen). */
export async function telAlles() {
  const s = await sessie();
  if (s.fout) return { ok: false, fout: s.fout };
  const aantallen = [];
  for (const [tabel, naam] of CLOUD_TABELLEN) {
    try {
      const { count, error } = await s.sb.from(tabel).select('*', { count: 'exact', head: true }).eq('user_id', s.userId);
      if (error) {
        if (isOnbekend(error)) continue;
        if (error.code === '42703') { aantallen.push({ tabel, naam, aantal: 0, overgeslagen: true }); continue; }
        return { ok: false, fout: `${naam}: ${error.message}` };
      }
      aantallen.push({ tabel, naam, aantal: count || 0 });
    } catch (e) { return { ok: false, fout: `${naam}: ${e.message}` }; }
  }
  return { ok: true, aantallen };
}

/** Wist alles in de cloud (stopt bij de eerste echte fout) en daarna de gegevens in deze browser. */
export async function wisAlles() {
  const s = await sessie();
  if (s.fout) return { ok: false, fout: s.fout };
  const verwijderd = [];
  for (const [tabel, naam] of CLOUD_TABELLEN) {
    try {
      const { data, error } = await s.sb.from(tabel).delete().eq('user_id', s.userId).select('*');
      if (error) {
        if (isOnbekend(error)) continue;
        if (error.code === '42703') { verwijderd.push({ tabel, naam, aantal: 0, overgeslagen: true }); continue; }
        return { ok: false, fout: `${naam}: ${error.message}`, verwijderd, stap: tabel };
      }
      verwijderd.push({ tabel, naam, aantal: data ? data.length : 0 });
    } catch (e) { return { ok: false, fout: `${naam}: ${e.message}`, verwijderd, stap: tabel }; }
  }

  // Cloud is leeg: nu pas lokaal.
  try { Object.keys(pendingQueue).forEach(k => delete pendingQueue[k]); } catch { /* niet kritiek */ }
  try {
    const sleutels = [];
    for (let i = 0; i < localStorage.length; i++) sleutels.push(localStorage.key(i));
    sleutels.filter(k => k && k.startsWith('xtenate_') && !BEHOUD_LOKAAL.has(k)).forEach(k => localStorage.removeItem(k));
  } catch { /* geblokkeerd */ }
  try { if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase('xtenate_bonnetjes'); } catch { /* geen IndexedDB */ }
  return { ok: true, verwijderd };
}
