// merk.js — zet de bedrijfsnaam in de kop, het inlogscherm en de tabbladtitel.
import { bedrijfsNaam } from './storage.js?v=20261224a';

export function toonMerk() {
  const naam = bedrijfsNaam();
  const tekst = naam || 'Administratie';
  document.querySelectorAll('.brand-name, .auth-naam, .bankpas-merk').forEach(e => { e.textContent = tekst; });
  document.querySelectorAll('.brand-mark').forEach(e => { e.textContent = tekst.charAt(0).toUpperCase(); });
  document.title = naam ? `${naam} · Administratie` : 'Administratie';
}

window.toonMerk = toonMerk;
toonMerk();
