# Openstaande wensen en afspraken (bijgewerkt 11-12-2026)

## Gedaan 11-12-2026 (v20261211k, Opus): voorraad volgt ingekocht/verkocht
- Aanleiding: belasting toonde bij covers EUR 210 inkoopkosten (verkocht) EN EUR 210 "nog op de plank". Oorzaak: kosten = prijs x jaren[jaar].verkocht, plank = prijs x Huidige voorraad (art.voorraad); twee losse velden. Bij "Verkocht in 2026" invullen bleef Huidige voorraad staan (en het vinkje "Ook bij de voorraad optellen" verhoogde die wel). De winst klopte; alleen de plankwaarde was te hoog.
- Artikelvenster (lopend jaar): Huidige voorraad beweegt live mee met wijzigingen in "Ingekocht in" (+) en "Verkocht in" (-); alleen het verschil wordt verrekend, handmatig overschrijven blijft kan. Reden in voorraadlog wordt Inkoop/Verkoop. Onder Huidige voorraad een melding als begin + ingekocht - verkocht (+ retour) afwijkt van het ingevulde aantal.
- Belasting: let-op als bij artikelen (lopend jaar) de voorraad niet klopt met begin + ingekocht - verkocht. Berekening zelf niet gewijzigd.
- Bestaande artikelen die al scheef staan worden NIET automatisch gecorrigeerd (geen datawijziging zonder ja): gebruiker past Huidige voorraad zelf aan; de melding noemt het verwachte aantal. Controle-pagina had dezelfde check al ("voorraadtelling klopt niet").
- Getest met jsdom (voorraad-test: 4 ingekocht, 3 verkocht -> voorraad 1; 3x15 + 1x15 = 60 ingekocht).

## Gedaan 11-12-2026 (v20261211e, Opus): boeking splitsen
- Nieuw splitsen.js: knop "Splitsen..." in het boekingsvenster (alleen bij bewerken) en "Splits en koppel" in het factuur-koppelvenster als de betaling groter is dan wat de factuur nog nodig heeft. Delen krijgen elk een eigen grootboek (type volgt: 601 = prive_opname, 600 = prive_storting; bij geld eruit is 600 niet kiesbaar, bij geld erin 601 niet). Laatste deel is altijd de rest, dus totaal = bankbedrag.
- Deel 1 behoudt het oorspronkelijke id (bonnetjes, factuurkoppelingen, artikelen/inkoopregels blijven eraan hangen); overige delen krijgen een nieuw id uit state.nxtTx, bron 'handmatig', dezelfde datum/naam/rek/relatie/kostenplaats. Historische boeking: delen blijven in HIST_TX.
- Geweigerd: deel 1 kleiner dan het aan facturen toegewezen bedrag; bij gekoppelde artikelen: deel 1 niet op 7000 of kleiner dan het artikelbedrag. Vergrendeld jaar: extra bevestiging.
- Sync: deel 1 'update', rest 'create' via de bestaande wachtrij (zelfde route als saveTx). Bankimport herkent de gesplitste betaling (zoekSplitsing).
- Geen tussenrekening 2000 gebouwd (gebruiker akkoord): "nog niet weten" = bestaande vraagpost. Rekeningen onder 4000 tellen niet mee als kosten/omzet.
- Getest met jsdom (split-test, split2-test); nog niet in de live app. Niet gebouwd: factuurregels met meerdere grootboeken op de factuur zelf.

## Gedaan 11-12-2026 (v20261211d, Opus): koppelen verschuift andere jaren niet meer
- Fout: een artikel met eigen inkoopregels ging in ALLE jaren uit de bankverdeling (inkoopprijzenUitBank). Koppelen van een 2026-betaling verdubbelde zo in een test de inkoopkosten van 2025 (100 -> 200). Nu alleen uit de verdeling in de jaren waarin het zelf regels heeft (jarenMetInkoopRegels). Getest: 2025 blijft 100; 2026 juist.
- Advies aan gebruiker: per artikel per jaar alle inkopen koppelen of geen; eerst 2026; oudere jaren alleen als inzicht en kosten voor/na vergelijken (2025 is ingediend).

## Gedaan 11-12-2026 (v20261211c, Opus): inkoop koppelen en verkochte stuks in de belasting
- Oorzaak melding "Geen bankprijs: 0 ingekochte stuks": de belasting telt kosten = prijs per stuk x jaren[jaar].verkocht. Zonder gekoppelde inkoop, handmatige prijs of jaren[jaar].inkoop is de prijs 0, dus verkochte stuks gaven geen inkoopkosten. "Ingekocht totaal" (c.inkoop) deed bij een bestaand artikel niets voor de prijs of de eindstand.
- Artikelvenster: nieuw veld "Ingekocht in {jaar}" = jaren[jaar].inkoop (alleen bewaard als je het wijzigt; leegmaken wist het). Eindvoorraad rekent live mee. Leeg maken van Verkocht+Eind wist niet meer de hele jaarregel (inkoop/retour blijven). Melding telt gekoppelde inkoop mee en rekent met de waarde in het venster.
- Inkoop verwerken: vinkje "Ook bij de voorraad optellen" (alleen lopend jaar): telt de stuks bij jaren[jaar].inkoop, eind (als vastgelegd) en voorraad; regels krijgen opVoorraad; wijzigen/weghalen zet het verschil terug; voorraadlog bron 'inkoop verwerken'.
- Bank: knop "Inkoop" bij uitgaven op 7000 in de banklijst en blok "Artikelen" in het detailpaneel (zelfde venster als Dagboeken).
- Belasting: waarschuwing bovenaan voor artikelen met verkochte stuks zonder inkoopprijs. Berekening zelf ongewijzigd.
- Getest met jsdom-scenario (60 euro op 7000, 3 verkocht: 0 -> 36/45/30/60 afhankelijk van aantallen; terugdraaien; nieuw artikel). Bestaande tests: zelfde uitkomst als voor de wijziging. Nog niet in de live app getest.
- Let op: bankprijs zonder koppeling = alle 7000-bedragen van het jaar gedeeld door alle ingekochte stuks van artikelen zonder koppeling (gemiddelde). Koppelen per betaling is nauwkeuriger.
- Nog open: Bol-commissie en PostNL per artikel in Winst per artikel (alleen inzicht, niet belasting); gebruiker heeft hier nog niet over beslist.

## Gedaan 11-12-2026 (v20261211b): factuur-pdf in Facturen
- Pdf-knop bij verkoopfacturen uit de factuurmaker opent nu de originele afdrukversie (factuurmaker.js: opgeslagenFactuurHtml / printOpgeslagenFactuur). Bij bewaren wordt `maker` (adres, notitie, betaaltekst, btw, indeling zonder logo) mee opgeslagen. Oudere facturen: adres uit relatie, KOR/21% afgeleid uit bedrag, huidige instellingen. Facturen zonder regels houden het oude overzichts-pdf.
- beveiliging_controle.sql is gedraaid (10-12): alle 28 tabellen RLS aan, alle policies "eigen rijen", bucket bonnetjes privé; anon-grants zijn Supabase-standaard (RLS blokkeert). Nog te controleren: definities van koppel_bankrekening en zet_stamgegevens_klaar (staan niet in repo; select pg_get_functiondef(...)).
- Nog door gebruiker te doen: registratie uitzetten (Auth > Email), secret EIGENAAR_EMAIL + bol-koppeling en weekoverzicht opnieuw uitrollen, xtenate02 leegmaken, logboek.sql (optioneel), 2026-108 openen in factuurmaker en opnieuw opslaan.

## Gedaan 10-12-2026 (Opus): beveiliging en synchronisatie (v20261210b)
- Beveiliging: SQL-functies en edge functions in de repo nagelopen: in orde (inlogcontrole, cron-geheim, CORS, bank per gebruiker).
- Opgelost: HNVI-factuurimport toonde omschrijving onbeschermd (XSS), herstelpunt-reden idem.
- logboek.sql: triggerfuncties geen uitvoerrecht meer voor anderen.
- Nieuw: beveiliging_controle.sql (alleen lezen) — gebruiker moet dit in Supabase draaien voor de tabellen die NIET in de repo staan (boekingen, hnvi_loten, voorraadartikelen, relaties, app_data, bank_inbox, bank_koppelingen, ...). Uitkomst nog bespreken.
- Sync opgelost: (1) nieuwere wijziging werd uit de wachtrij gewist als de oude net verstuurd werd; (2) twee verzendrondes tegelijk; (3) "nog niet verstuurd"-lijst van app_data stond alleen in geheugen -> na herladen overschreef de cloud lokale wijzigingen (facturen, voorraad, uren, ...); (4) wachtrij wordt nu over geladen cloudgegevens gelegd.
- Nog open (sync): saveToSupabase doet delete+insert (niet atomair; wachtrij vangt het op). Twee apparaten tegelijk = laatste wint, geen conflictmelding. Anthropic-sleutel staat in de browser (xtenate_apikey).

## Gedaan 10-12-2026: factuurmaker eigen betaaltekst (bol.com-voorbeeld); nieuw voorraadartikel legt inkoop per jaar vast en kan aan een inkoopboeking worden gekoppeld.

## Gedaan 27-11 t/m 03-12-2026 (live, v20261203a)
- Nieuwe onderdelen gecontroleerd: Marge per artikel (staffels), veilingvergelijking (HNVI), winst en verlies per jaar, logboek. Zie sessie-overzicht; alles getest met testdata, NIET met echte data.
- Logboek: lokaal + cloud (logboek.sql). **Cloud-deel staat uit tot de gebruiker logboek.sql in Supabase uitvoert.**
- Data wissen: nette vensters (dialoog.js), nieuwe optie "Alles wissen" (wisalles.js; cloud eerst, dan browser; typwoord WISSEN).
- Accountwissel: gebruikerswissel.js wist lokale gegevens als een ander account inlogt (voorheen bleef voorraad/HNVI/Marge staan).
- Bol/weekoverzicht afschermen: edge functions kijken naar secret EIGENAAR_EMAIL. **Gebruiker moet het secret zetten en beide functies opnieuw deployen.**
- Saldoverschil 02-12 opgelost: 1 cent op 06-02-2026 (HNVI-betalingen) + dubbele PostNL in augustus; app klopt weer met bank.
- BTW-pagina: kaart "Moet ik btw afdragen?" (KOR-verdict met omzet, ruimte, prognose; btw.js).
- Jaarwissel naar 2027 doorgetest met testboekingen (lopend jaar, saldo's, belastingmodel, jaarvergelijking): geen problemen.

## Nog te doen door de gebruiker
- logboek.sql uitvoeren; EIGENAAR_EMAIL zetten + bol-koppeling/weekoverzicht deployen; Supabase sign-ups uitzetten; testaccount leegmaken (Alles wissen).
- Bankkoppeling verloopt 2027-01-21 (de app waarschuwt op Home vanaf 14 dagen ervoor).

## Open, wacht op gegevens van de gebruiker
- Bol-uitbetalingen juni/juli vs bank en Bol-facturen 2025 ("Adverteren via bol"): export van de Bol-pagina nodig.
- Veilingverkopen in de wachtrij vs HNVI-loten: verse export nodig.
- Marge-aannames bevestigen: btw over Bol-commissie, verzendtarief website (nu leeg, marge website te hoog), printkosten.
- Beslissing over database-regel boekingen_bedrag_check (>0) voor EUR 0-boekingen.

Dit bestand is het geheugen tussen sessies. Werk het bij na elke wijziging.

## Gedaan op 9/10-11-2026 (live, v20261110a)
- Visuele herinrichting (alleen uiterlijk, geen berekeningen): schuivende menupil + paginaintro, Home met KPI-tegels/jaarvergelijking, kleuren/contrast, lettergrootte, systeem.css, samenvattingsbalken, sticky tabelkoppen, modals in secties, Beheer "Geavanceerd" inklapbaar.
- "Winst per artikel" uit het menu (pagina blijft bereikbaar via knop op Voorraad); "Artikelvoorraad" heet nu "Veilingvoorraad".
- Knop "Exporteer naar Excel" op Bank (huidige maand/filters) en Dagboeken (huidig dagboek + periode) via lijst-export.js. Volledige jaarexport blijft onder Beheer > Exporteer Excel en Per periode.

## Opgelost 10-11-2026: banksaldo-verschil (29-08: PostNL 3 i.p.v. 4 regels + Gamma 12,57; gebruiker heeft opnieuw geimporteerd en het klopt)
## (oud) bankSaldo-verschil EUR 9,36
App en Excel/bank wijken constant EUR 9,36 af vanaf eind oktober 2026. Zoek de oorzaak in oktober of eerder (ontbrekende/dubbele/verkeerd getekende boeking; let op 2 okt PostNL annulering +9,50). Pas niets aan zonder ja van de gebruiker. Aanpak: Bank-export per maand vergelijken met de Excel.

## Gedaan op 23-10-2026 (nog door de gebruiker te testen)
- HNVI: aantal per lot + verkochte stuks + "opbrengst staat al in de bank" (hnvilot.js, HNVI_EXTRA in app_data).
- Voorraadpagina zonder verkoopwaarde en marge.
- Kilometers (ritten × tarief) in Per periode (samenvatting + grootboekmatrix onder Reiskosten 4640).
- Bankimport: verwijderknop per regel in het voorstel.

## Gedaan op 23-10-2026 (avond)
- Lotsplitsing getest in de live app (Vier Hitster: 4 stuks, 1 verkocht → winst +27). Zes Hitster: aantal nog invullen door de gebruiker.
- Voorraad: kolom Verkoopprijs weg. Testregel 9999 weg. Boekingen 820/822 (Hitster-verkoop) van prive_storting naar inkomst 8000.
- Mailen: knop deelt pdf als bijlage (telefoon/Mac/Windows) of downloadt pdf + opent mailto met tekst; echt automatisch versturen vereist een backend (Supabase Edge Function + mailservice), nog niet gedaan.
- Factuur maken (factuurmaker.js, nav 'Factuur maken'): klant, regels uit voorraad of eigen regel, KOR of 21% BTW, live voorbeeld, afdrukken/PDF, bewaren in Facturen (veld `regels`). Indeling: titel, kleur, logo, kolommen aan/uit. Instellingen staan alleen in de browser (localStorage). Voorraad wordt niet afgeboekt.

- Logo staat nu ook in de pdf van Mailen (pdf.js ondersteunt een jpeg-logo bovenaan pagina 1).
- Bonnetjes bij boekingen (bonnetjes.js): bijlage toevoegen in boekingsvenster, paperclip in banklijst + detailpaneel, back-up/terugzetten in Beheer. Alleen in IndexedDB van de browser (keuze gebruiker); koppeling via boeking-id.

- GEDAAN 24-10: cloud-sync van voorraad (app_data 'voorraad', eenmalig geseed vanaf dit apparaat; afwijkende lokale kopie blijft in xtenate_covers_voor_cloud), factuurmaker-indeling (app_data 'factuurmaker'; concept blijft lokaal) en bonnetjes (Supabase Storage bucket 'bonnetjes' + tabel bonnetjes, zie bonnetjes_cloud.sql). Nog lokaal: voorraad-mutatielog (voorraadlog.js), factuurmaker-concept.

## Jaarwisseling 2027: GEDAAN op 23-10-2026 (v20261023t), getest met nagemaakte 2027-boekingen
- jaren.js is de enige plek voor jaarlogica: `txVanJaar(jaar)` (op datum, uit TX en HIST_TX), `lopendJaar()`, `isTxJaar`, `banksaldoTot`, `berekendMaandSaldo`. TX = alle boekingen vanaf 2026 (in de cloud archief_jaar NULL), HIST_TX = eerdere jaren.
- Omgezet: bank, belasting, controle, dashboard, grootboek, partijen, export, excel-ui, jaarafsluiting, bankimport (alle jaren vanaf 2026, vergrendeld-vraag), Excel-import (vervangt alleen de jaren uit het bestand, ids botsen niet), voorraad (lopendJaar), kor.
- Saldo's: zonder afschrift-saldo (Excel) wordt het saldo berekend uit beginsaldo 1-1-2026 + boekingen (bank, dashboard, export).
- Wissen van 2026 wordt geweigerd zolang er boekingen van latere jaren zijn.
- Jaarafsluiting: controle "eindvoorraad {jaar} vastgelegd" met knop "Leg vast" (zet de huidige voorraad als eindstand van een afgesloten jaar). In januari 2027 doen vóór de voorraad verandert.
- Tarieven per jaar (tarieven.js): 2024-2026 volgens KVK, 2027 voorstel Belastingplan; bewerkbaar via knop "Tarieven {jaar}" op Belasting; zelfstandigenaftrek optioneel (standaard uit). Nog niet gedaan: heffingskortingen; herstel.js/migratie.js/opslagdiagnose zijn diagnosetools met 2026-aannames; voorraad-"Omzet {jaar}" gebruikt nog het veld omzet2026 (legacy naam).
- Draaiboek begin januari 2027: back-up maken; 2026 afsluiten via Jaarafsluiting (eindvoorraad vastleggen, controle doorlopen, aangifte, vergrendelen); daarna boeken in 2027.

## Gedaan 10-11-2026 (v20261110b): factuurmaker
- Logo groter (100 px hoog), kop/voet van de browser weg (@page-marge 0), 'Nummer' heet 'Factuurnummer', tekst onder Totaal lager, bij KOR een regel 'BTW 0%', pdf-bestandsnaam = 'Factuur <nummer>', 'Indeling en gegevens' blijft open tot je hem sluit. Indeling wordt opgeslagen (localStorage + cloud app_data). Niet getest in de live app.

## Gedaan 10-11-2026 (v20261110d): relatiegegevens, nummers, kostenplaats
- Klanten/Leveranciers: knop 'Nummers toekennen' (debiteur vanaf 10000, crediteur vanaf 20000; maakt zo nodig een relatie aan) + in Details een blok 'Gegevens' met zoeksleutel, bedrijfsnaam, KVK, BTW-nummer, btw-plichtig, adres, e-mail, telefoon, IBAN, betaaltermijn, notitie. KVK/BTW/adres staan in tabel relaties, de rest in app_data 'relatie_extra' (geen SQL nodig). Zoeken op zoeksleutel/bedrijfsnaam werkt in zoekRelaties.
- Kostenplaats/kostendrager: vrij label per boeking in het boekingsvenster (app_data 'kostenplaats', sleutel = boeking-id; boekingen-tabel en sync ongewijzigd), badge in de banklijst, kolom in Excel-export. Nog niet: filter of overzicht per kostenplaats.
- Niet getest in de live app.

## Gedaan 10-11-2026 (v20261110e): partijen samenvoegen en vindbaarheid
- Klanten/Leveranciers groeperen nu op één naam per partij: via gekoppelde relatie, alias of hoofdletterongevoelig. Knop 'Gegevens' per rij en 'Gegevens invullen of wijzigen' in Details. Blok 'Samenvoegen': andere schrijfwijze (bijv. BOLCOM BV bij Bol.com) wordt alias van de relatie; boekingen zelf blijven ongewijzigd. Niet getest in de live app.

## Bol-historie via facturen (10-11-2026) - STAP 1 EN 2 GEBOUWD (v20261110g); 102 facturen/1258 regels opgehaald 2024-01 t/m 2026-11. Stap 2: bol-facturen.js + tabel 'Per maand volgens Bol-facturen' (omzet/commissie/overig/netto/uitbetaald/bank). Nog niet gecontroleerd door gebruiker; nog te doen: per artikel (EAN) en koppeling met bestelnummers. Opmerking: issueDate komt als epoch-ms; kolom uitgegeven in bol_facturen is daardoor leeg (niet gebruikt).
## (oorspronkelijk plan stap 1)
- Bol geeft bestellingen ~91 dagen terug, facturen+specificatie tot 2 jaar. Gebouwd: tabel bol_facturen (bol_facturen.sql, ruw bewaard), actie 'facturen' in Edge Function bol-koppeling (GET /retailer/invoices?period-start&period-end en /invoices/{id}/specification?page=n; veldnamen NIET geverifieerd), kaart 'Oudere periode ophalen via Bol-facturen' op de Bol-pagina (toont de vorm van factuur en specificatie).
- Gebruiker moet: bol_facturen.sql draaien en bol-koppeling opnieuw uitrollen; daarna 'Facturen ophalen' 1-1-2026 t/m 24-7-2026 en de getoonde vorm doorsturen. STAP 2: specificatie verwerken (TURNOVER/COMMISSION per bestelnummer, EAN) tot omzet/commissie per maand en per artikel op de Bol-pagina.
- Het bestand 'artikelen per dag' uit het partnerplatform is een bezoekrapport en niet bruikbaar.

## Gedaan 10-11-2026 (v20261110k): bank verwerken
- Gesplitste betalingen (bijv. Makro: inkoop + kosten + privé, samen = bankbedrag) worden herkend ('staat al, gesplitst in N boekingen') en niet dubbel voorgesteld; ze staan ook niet meer onder 'staat in de administratie, niet in het bestand'. Die lijst heeft per regel 'Openen' (wijzigen/verwijderen met de gewone beveiligingen).
- Voorstel: keuze 'Alle regels' / 'Alleen openstaande', 'Alles/Niets selecteren' en 'Verwijder N geselecteerde uit voorstel' (haalt uit voorstel, boekt niets; inboxregels krijgen status genegeerd). Importeren van meerdere tegelijk bestond al. Niet getest in de live app.
- Bol-facturen: periode-parameter is `period=jjjj-mm-dd/jjjj-mm-dd` (eerdere `period-start/-end` werd genegeerd: 34 x dezelfde 3 facturen). Uitbetaling uit legalMonetaryTotal.payableAmount. Gebruiker moet nieuwe index.ts uitrollen en opnieuw ophalen.

## Wensen van de gebruiker (nog te doen)
0a. **Bank-inbox: meerdere regels tegelijk verwijderen (10-11-2026).** Regels in de bank-inbox aan kunnen vinken (met 'alles selecteren') en in één keer verwijderen. Doel: de inbox snel op 0 krijgen.
0b. **Bank-inbox: filter 'alleen openstaande'.** Een filter dat alleen de nog niet verwerkte/openstaande bedragen toont, zodat je bij correcties niet lang hoeft te scrollen.
1. **Bankimport: verwijderen.** Bij het importeren van de bank geen verwijderknop. Gewenst: regels (dubbel, storno) uit het voorstel kunnen halen, én een al geïmporteerde boeking makkelijk kunnen verwijderen. (Een vinkje om een regel over te slaan bestaat al.)
2. **HNVI: deel van een lot verkocht.** Voorbeeld: "Vier Hitster spellen", één verkocht, drie nog niet. Nu telt de hele inkoop mee zodra het lot als verkocht staat, dus ontstaat een schijnverlies. Voorstel: aantal stuks per lot, inkoop per stuk, verkochte stuks; kosten = inkoop per stuk × verkochte stuks. Daarnaast optie om een lot te splitsen. Keuze met de gebruiker bespreken (aantal-veld versus splitsen in Excel).
3. **Facturen maken en versturen.** (EERSTE VERSIE GEBOUWD 23-10; nog te doen: vrije indeling Canva-stijl, voorraad afboeken) Een lege "sheet" die je zelf indeelt (Canva-idee), artikelen uit de voorraad kiezen met aantallen, en eigen regels (bijv. extern werk). Niet urgent. Er bestaat al een facturenonderdeel (facturen.js, facturen-ui.js) — eerst kijken wat daar is.
4. **Kilometers in "Per periode".** De kilometertab werkt, maar de kilometers komen niet in Per periode (en dus niet in de Excel-export). Gewenst: per maand zichtbaar, zodat de Excel-export klopt met de huidige Excel. Onderzoeken wat er gebeurt (km.js, periode.js).
5. **Voorraadpagina.** Verkoopwaarde en marge weglaten. Alleen voorraad (aantal) en inkoopwaarde tonen. Inkoopwaarde uit de bankinkopen halen waar dat past; niet voor elk artikel (gamemuizen komen van de Makro, Funko-popstandaards worden zelf geprint).
6. **Bankkoppeling automatisch.** Als het lukt: dagelijks bijgewerkt zonder upload. Anders blijft de CSV-import. Eerst uitzoeken of Revolut Business bij Enable Banking werkt en wat het kost (info@enablebanking.com).

## Besloten op 23-10-2026
- HNVI: **aantal per lot** (inkoop per stuk, verkochte stuks); het andere bestand (gesplitst) blijft ernaast zichtbaar.
- Kilometers in Per periode en verwijderen bij de bankimport: eerst onderzoeken, dan doen (vanavond/als de gebruiker thuis is).
- Bank importeren en koppelen aan grootboek doet de gebruiker later, eerst moet de rest werken.
- NIEUW: bij een verkocht HNVI-lot een keuze "opbrengst staat al in de bank (meerdere betalingen)", zodat de verkoopprijs niet nog eens als extra omzet telt. Aanleiding: Cartridges (€ 334,70) wordt niet als één bankbedrag teruggevonden, waarschijnlijk omdat het in meerdere Marktplaats-betalingen is binnengekomen. Nog niet geverifieerd in de data.

## Nog te beantwoorden / door de gebruiker te doen
- Voorraad importeren ("Voorraad & Mutaties" via Import op de Voorraadpagina), zodat de AliExpress/Alibaba-inkoop wordt toegerekend.
- Staat Revolut vanaf april op 1009 of op 1010? In de app staat alles in 2026 op 1010 en niets op 1009. Beslissen; dan boekingen verplaatsen en de import op 1009 zetten.
- Twee mogelijk dubbele boekingen (592/594 en 775/776), twaalf mogelijk verkeerd getypte boekingen, vier HNVI-verschillen met de Excel (Iphone 6s, Vier/Zes Hitster, RTM-lot).
- 7 verkochte HNVI-loten niet terug te vinden in de bank (€ 1.044,70) controleren.
- Jaar 2025 vergrendelen op de Jaarafsluiting-pagina (aangifte is ingediend).
- Testversie: heeft een tweede (gratis) Supabase-project nodig. Vraag openstaand.
- "Testregel 9999" uit het grootboek halen (staat in de data, niet in de code).

## Besluiten
- Inkoopkosten tellen alleen mee als het artikel verkocht is, in het jaar van verkoop (HNVI: per lot; AliExpress: via het gemiddelde inkoopbedrag per stuk).
- Bol.com en Helmetcoverstore halen hun voorraad uit AliExpress/Alibaba (7000); MijnMagie (7020) is directe kosten.
- Aangifte 2025 is ingediend zonder de inkoop van de loten die in 2026 zijn verkocht; die tellen dus in 2026.

## Urenregistratie (23-10) — GEDAAN
- Pagina "Uren" (uren.js, uren-ui.js): uren invoeren (1,5 of 1:30), soort, omschrijving, timer (kwartieren, alleen in deze browser), voortgang t.o.v. 1.225 uur, tempo/prognose, per maand en per soort.
- Opslag: localStorage `xtenate_uren` + cloud app_data-sleutel `uren` (zelfde patroon als km). Raakt boekingen/belasting niet.
- Jaarafsluiting toont een inforegel "Uren {jaar}: X van 1.225".

## Facturen-aandachtspunten op het overzicht (23-10) — GEDAAN
- Overzicht toont "X facturen te laat betaald" (debiteuren) en "te betalen facturen" (crediteuren, verlopen of binnenkort), uit factuurSamenvatting().

## Bonnetjes-info in Jaarafsluiting (23-10) — GEDAAN
- Inforegel: hoeveel uitgaven een bonnetje hebben (bewaarplicht 7 jaar). Alleen informatief.

## Bankkoppeling Revolut Business (24-10) — IN UITVOERING
- Enable Banking: productie-app "Xtenate Administratie" (restricted, gratis), Revolut Business gekoppeld door de gebruiker. Supabase-secrets APP_ID/PRIVATE_KEY zijn door de gebruiker vervangen (app-id digest geverifieerd). Edge Function bank-koppeling geüpdatet en uitgerold (NL, Revolut, business, 89 dagen, redirect Xtenate-Administratie).
- Gebouwd: knop "Bankrekening koppelen" in Beheer + opvang van ?code&state (bankkoppelen.js).
- Nog te doen: de koppeling zelf doorlopen (door de gebruiker, in Revolut), dan: transacties ophalen (4b-4, dedup op entry_reference), knop "Nu ophalen", inbox (4c). Functie kiest nu alleen het eerste account uit de sessie.

## Bankkoppeling: ophalen (24-10; bankimport zit nu als blok "Bank verwerken" op de Bank-pagina) — GEDAAN, getest live
- Revolut Business gekoppeld (1 koppeling). Edge Function bank-koppeling heeft acties: (start), /sessies, /ophalen (laatste 45 dagen, BOOK). Verify JWT staat UIT (functie controleert zelf). CORS alleen voor xtenate-dot.github.io.
- Database: SQL-functie bank_sessie_voor_ophalen (security definer, alleen eigen rijen) — zie bank_sessie_voor_ophalen.sql.
- App: Bank importeren > "Ophalen bij de bank" -> zelfde voorstel als CSV (dubbelen herkend, grootboek geleerd van eerdere boekingen). Test 24-10: 73 regels (9 sep-23 okt), 46 staan al, 27 nieuw, 10 zonder rekening.
- GEDAAN: automatische dagelijkse ronde (pg_cron 06:00 UTC = 07:00 winter / 08:00 zomer → Edge Function /dagelijks → bank_inbox), laatste_sync/laatste_fout in Beheer, inbox-knop in Bank verwerken, dashboard-melding bij bijna verlopen koppeling of mislukte ronde. Geheim staat in tabel bank_cron_geheim (zie bank_dagronde.sql).
- Nog te doen: verlenging van de toestemming (na ~89 dagen opnieuw koppelen in Beheer), eventueel e-mail bij mislukte ronde.

## WENS (later uitvoeren, nog NIET gebouwd): bank ophalen per periode
- Bij "Ophalen bij de bank" een periode kunnen kiezen: week, maand, kwartaal of jaar (of eigen van/tot), bijvoorbeeld voor een controle van een bepaalde periode tegen de administratie.
- Let op: de bank geeft niet oneindig ver terug (Revolut ongeveer 90 dagen; functie nu maximaal 89). Oudere perioden dus alleen via CSV/Excel; de knop moet dat duidelijk zeggen.
- Technisch: /ophalen accepteert nu `dagen`; uitbreiden met `van`/`tot` en een periodekiezer op Bank importeren. Controle-weergave: staan alle bankregels in de administratie, en andersom.

## Bank ophalen per periode (24-10) — GEDAAN (de wens hierboven)
- Periodekeuze naast "Ophalen bij de bank": laatste 45 dagen, week, maand, kwartaal, jaar (deze/vorige) of eigen periode. Bank geeft max. ~90 dagen terug; de functie kapt af op 89 dagen en de app meldt dat. "Staat in administratie, niet bij de bank" wordt over de gekozen periode berekend.


## Automatische cloud-back-up (24-10) — GEDAAN
- Tabel cloud_backups + functies maak_cloud_backup / maak_nachtelijke_backups (cloud_backup.sql), pg_cron 01:30 UTC, alleen bij wijziging, 30 nachtelijke + 10 handmatige bewaard. Beheer: blok "Back-ups in de cloud" (lijst, nu maken, downloaden). Dashboard-aandachtspunt "Nog geen back-up" verdwijnt als de cloud-back-up ≤ 3 dagen oud is.
- Nog niet: terugzetten vanuit een cloud-back-up met één klik (nu: download en laat Claude terugzetten).
- Ideeën nog open: bonnetje fotograferen + automatisch koppelen aan bankregel; Bol.com-API; meer bankrekeningen koppelen; weekoverzicht per e-mail.

## Bol.com-bestellingen (24-10) — GEBOUWD, wacht op sleutels
- Edge Function bol-koppeling (Retailer API v10, alleen lezen), tabel bol_bestellingen (bol_bestellingen.sql), pagina Bol.com (bol.js, bol-ui.js): omzet, commissie, per artikel, vergelijking met bankuitbetalingen (gb 8010 / naam bol).
- Gebruiker moet BOL_CLIENT_ID en BOL_CLIENT_SECRET als Supabase-secret zetten. Daarna echte test: kloppen veldnamen (unitPrice, commission = per regel of per stuk?) tegen een Bol-factuur.
- Nog niet: dagelijks automatisch ophalen (zoals bank), voorraad automatisch afboeken (voorraadartikelen hebben geen EAN).
- Bol: meerdere accounts (tot 4). Account 1 = BOL_CLIENT_ID/BOL_CLIENT_SECRET/BOL_NAAM, account 2 = ..._2, enz. Kolom account in bol_bestellingen; pagina heeft account-filter en ophaal-keuze.

## Bol.com status (25-10)
- Koppeling werkt voor 2 accounts (53 bestellingen sinds 25-07; Bol geeft ~90 dagen terug). Commissie ~18-20% van klantprijs; alle regels 1 stuk, dus per stuk/per regel nog niet te onderscheiden. Prijzen zijn incl. btw.
- Nachtelijke ophaalronde: pg_cron `bol-nachtronde` (03:15 UTC, bol_nachtronde.sql) -> /bol-koppeling/dagelijks (laatste 7 dagen, getest: 7 orders).
- Bankvergelijking telt alleen stortingen vanaf de eerste opgehaalde bestelling. Periodes: maand, kwartaal, jaar, alles.
- RETOUREN gebouwd (25-10): tabel bol_retouren (bol_retouren.sql), opgehaald bij elke ophaalronde (ook nachtelijk). Terugbetaald = geaccepteerde stuks x verkoopprijs van de bijbehorende bestelling; teruggekregen commissie naar verhouding (AANNAME, nog niet met Bol-afrekening vergeleken). Retouren van bestellingen van vóór 25-07: bedrag onbekend. CANCELLED_BY_CUSTOMER/EXPIRED tellen niet als terugbetaling.
- Nog te doen: export uit partnerplatform voor oudere periodes; BOL_NAAM/BOL_NAAM_2 secrets zijn optioneel.

## Bonnetje scannen (25-10) — gebouwd, nog te testen door gebruiker op telefoon
- bonnetscan.js: knop "📷 Bonnetje scannen" op de Bank-pagina. Foto -> OCR in de browser (Tesseract.js via jsdelivr, nld+eng) -> bedragen/datum/winkelnaam -> voorstellen uit uitgaven zonder bijlage (bedrag gelijk, datum -1..+10 dagen, naam) -> koppelen via voegBonnetjeToe() in bonnetjes.js. Bedrag en datum zijn handmatig te corrigeren; pdf's: bedrag typen. Staat de bankregel nog in de bank-inbox, dan zegt het venster dat.
- Parser getest op voorbeeldtekst; echte foto/camera nog niet getest. Later: automatisch ook inbox-regels koppelen, meerdere bonnen achter elkaar.
- Weekoverzicht per e-mail: adres xtenate@gmail.com (opgegeven 25-10), dag en inhoud nog te bepalen; "later".

## Cloud-back-up terugzetten (25-10) — gebouwd en getest (rollback-test)
- SQL cloud_herstel.sql: functie herstel_cloud_backup(id): veiligheidskopie (handmatig), vervangt boekingen/loten/voorraadartikelen/relaties/app_data, controleert aantallen, alles-of-niets. Bonnetjes blijven staan. Knop "Terugzetten…" per back-up in Beheer, met typ-bevestiging en herladen.
- Bevinding: 24 HNVI-wachtrij-items (van 22-10, ids als "299.6", "Prijs p/s", datum leeg) staan vast in de localStorage-wachtrij van de browser ("24 niet opgeslagen"); fout: invalid input syntax for type date "". Staan niet in state.HNVI_LOTS (28 loten = cloud). Waarschijnlijk rommelrijen uit een import; nog niet opgeruimd (wacht op akkoord gebruiker).

## Pagina Bonnetjes (25-10)
- bonnetjesoverzicht.js + nav-item "Bonnetjes": twee koppen, Inkoopfacturen en bonnetjes (bijlagen bij uitgaven) en Verkoopfacturen (bijlagen bij inkomsten), plus Overig; jaarfilter; "uitgaven nog zonder bijlage" uitklapbaar; scanner-knop. Indeling volgt het type boeking (geen aparte instelling).

## Inkoop- en verkoopfacturen (25-10) — GEBOUWD en live getest (v20261025b)
- Relatienummers: debiteuren vanaf 10000, crediteuren vanaf 20000 (SQL relatienummers.sql uitgevoerd); toegekend bij eerste factuur of met knop "Nummers toekennen".
- Menu: Inkoopfacturen en Verkoopfacturen vervangen Bonnetjes (bonnetjesoverzicht.js staat nog in de repo, niet in het menu).
- Bijlage per factuur (sleutel F-<factuurid>), factuur uploaden met voorbeeld links en velden rechts, automatisch lezen (pdf.js / Tesseract), meerdere tegelijk uploaden.
- Bank verwerken: kolom Factuur met voorstel op bedrag/naam/nummer; bij Importeren wordt de factuur als betaald gekoppeld.
- Klanten/Leveranciers: relatienummer, open facturen en factuuroverzicht per partij.
- Nog te testen door gebruiker met echte facturen en een echte bankregel. Bekend: een factuur telt direct als geheel betaald (geen deelbetalingen).
- Nog niet gedaan: weekoverzicht per e-mail (mailservice nodig), terugkerende boekingen, voorraad bijwerken uit Bol (EAN nodig), 24 vastgelopen HNVI-wachtrij-items opruimen (toestemming nodig).

## Dagboeken (gebouwd 5-11, fase 1)
Gebouwd: elke rekening is een dagboek (Bank = hoofdrekening, Memoriaal, eigen dagboeken), pagina Dagboeken met bulk-wijzigen van grootboek/dagboek, vraagposten (gb 9999 of onbekend grootboek) en memoriaalboekingen. Banksaldo telt alleen het dagboek Bank. Nog open: dagboek-specifieke nummering/boekstukken, memoriaal met debet en credit tegelijk, Excel-export per dagboek (memoriaal komt nu in het bank-blad).

Oorspronkelijke wens:
Wens van de gebruiker: een eigen blok "Dagboeken" waarin hij zelf dagboeken kan aanmaken.
- Vanuit een dagboek boekingen kunnen wijzigen, iets op een tussenrekening/vraagpost zetten, makkelijker corrigeren en memoriaal boeken.
- Er moet een vast dagboek **Bank** zijn waar alle bankmutaties binnenkomen (bank-inbox, Revolut-koppeling en import). Andere dagboeken (bijv. Memoriaal, Kas/Privé, Bol, Veiling) staan daar los van, maar alles komt in dezelfde boekingen-tabel.
- Ontwerpkeuzes om te bevestigen: boekingen krijgen een veld `dagboek`; kolom in Supabase + migratie (bestaande boekingen = Bank); memoriaal-boeking met debet/credit; vraagposten (tussenrekening) als aparte lijst "nog uit te zoeken".

## Voorraad: inkoopprijs per stuk met meerdere inkopen (gevraagd 5-11)
- Overzicht van Voorraad & Mutaties in de Excel is te onoverzichtelijk. Wens: per artikel de inkoopprijs per stuk zien.
- Moet kunnen met meerdere inkopen op verschillende data en bedragen (inkoopregels per artikel: datum, aantal, totaalbedrag, optioneel factuur/bankboeking). Gemiddelde kostprijs per stuk uit alle inkopen, gewogen op aantal.
- In de app bouwen; in afwachting van de gebruiker (hij kan pas vanavond of morgen wijzigingen doorvoeren).

## Nog open vragen aan de gebruiker (5-11)
- Gele Hond: nieuwe Excel zegt eindvoorraad 2025 = 1, de app heeft 0. Voorstel: 2025 op 1 zetten.
- Fujifilm X-S10 (HNVI) staat in Excel als verkocht 18-09-2026 voor € 385, in de app nog op voorraad.
- 2 privé-stortingen (€ 7,50 en € 5,00) horen inkomst op grootboek 8000 te zijn.
- Nieuwe Excel heeft verkopen sinds laatste controle: Mini Toothless 6 (voorraad 1), M4 RGB roze 7 (voorraad 9), M42 RGB wit 3 (voorraad 1).

## Uiterlijk: glass-stijl en bankpas (gevraagd 11-11, voor later)
- Wens: de admin-app in "glass"-stijl (doorzichtige, vervaagde kaarten op een rustige gekleurde achtergrond, zachte randen en gloed) zoals de voorbeeld-dashboards "Glassy Dashboard" en het groene "Verdelo"-dashboard.
- Inclusief een bankpas-kaart (kaartvisual met rekeninghouder en saldo, in glass-stijl) op Home/Bank.
- Alleen uiterlijk (CSS: backdrop-filter, transparante kaarten, kleurverloop); geen wijziging aan berekeningen of data. Eerst een voorbeeld laten zien op Home en daarna pas overal doorvoeren. Donker en licht thema allebei bekijken.
- Mobiel app-gevoel (11-11): manifest + standalone-meta + geen overscroll toegevoegd; de gebruiker moet de app wel op het beginscherm zetten.

## Stijlen en Home-blokken (26-11, v20261126a)
- Paletknop in de bovenbalk wisselt tussen Glass (standaard), Lavendel (zwevend donker zijmenu, lila achtergrond, witte kaarten, lime accent) en Rood (rood verloop, glazen blokken, navigatiebalk bovenin; zijmenu via "Meer"). Keuze lokaal: xtenate_stijl. Bestanden: stijlen.css, stijlen.js.
- Home: aandachtsbalk (punten + knop), bankpas naast de cijfertegels, KOR-meter en Bol per maand (pilbalken: omzet en uitbetaald). Alleen-lezen; geen wijziging aan berekeningen.
- Visueel getest met een mock-pagina (desktop en telefoonbreedte), nog niet in de echte app bekeken.

## Afwerking (27-11, v20261127a)
- polish.css: duidelijkere regelscheiding in tabellen (lijnen per stijl, zachte zebra, hover), strakkere koppen, dunne scrollbalken, zichtbare focus, rustige knoppen. Getest op een mock-tabel in Glass/Lavendel/Rood; nog niet op de echte pagina's bekeken.
- Nog te doen: vaste paginakop en knopindeling per pagina nalopen, laad- en lege standen (skeletons), kleine animaties, alle pagina's in Lavendel en Rood controleren.

## Bank verwerken: scroll en €0-regels (27-11, v20261127b)
- De pagina springt niet meer omhoog als je een grootboek/soort/factuur kiest (scrollpositie en focus worden bewaard bij hertekenen).
- €0-regels: de database eist bedrag > 0 (boekingen_bedrag_check), dus een boeking van €0 kan niet worden opgeslagen en werd bij het synchroniseren stilletjes overgeslagen. Ze staan nu in het voorstel als "bedrag €0,00: er valt niets te boeken" en tellen als afgehandeld (ook voor de inbox). Wil je ze toch vastleggen, dan moet de database-eis worden aangepast (structuurwijziging; alleen op jouw verzoek).


## v20261211k — Bestellingen importeren (AliExpress/Alibaba)
- Nieuw `bestellingen.js`; knop "Bestellingen importeren…" in Inkoop verwerken (lijst). Je plakt per regel `datum; bestelnr; product; aantal; totaal`.
- De app zoekt per bestelling een vrije betaling op GB 7000 (zelfde bedrag, -3 tot +14 dagen) en stelt een artikel voor (onthouden product→artikel staat alleen in localStorage `xtenate_bestel_artikel`, of woordovereenkomst met artikelnaam/zoekterm).
- Voorbeeld eerst; pas na "Verwerk" ontstaan inkoopregels (txId, bedrag uit de bank, omschr = bestelnr · product). Bestelnummer dat al in een inkoopregel staat telt als al verwerkt.
- "Binnen" per bestelling: alleen dan stuks bij voorraad (alleen lopend jaar), zoals "Ook bij de voorraad optellen". USD-bestellingen: betaling zelf kiezen, bedrag volgt de bank.
- Bestellingen uit Gmail 2026 (gelezen, niets opgeslagen): 6x AliExpress 16-11 t/m 10-12 (totaal 243,08, 18 stuks) en 1x Alibaba 18-09 (USD 16,90, 150 haakbeschermers). Gebruiker leest bestellingen uit de AliExpress-site, niet uit Gmail.
- Nog open: artikel Haakbeschermers aanmaken; autovleugels waarschijnlijk privé (GB 601 via Splitsen).

## v20261211k — importvenster: varianten uit elkaar, zelfde product = zelfde artikel
- Onthoudsleutel (product→artikel) bevat nu de variant (eerder werd bij 30 tekens afgekapt, waardoor varianten door elkaar liepen).
- Kies je bij één regel een artikel, dan krijgen andere regels met dezelfde titel én variant zonder artikel hetzelfde artikel. Volledige productnaam met variant zichtbaar.
- Open: automatisch artikel voorstellen werkt alleen op woordovereenkomst met artikelnaam/zoekterm. Wacht op de artikellijst van de gebruiker voor een betere koppeling (Engelse variantnamen vs Nederlandse artikelnamen).

## v20261211k — importvenster: optionele zesde kolom "artikel"
- Importregel mag eindigen op de exacte artikelnaam uit de app (bron "uit je lijst"). Onthouden keuze van de gebruiker gaat voor. Onbekende naam: melding, bestelling wel gelezen.
- Artikelnamen komen uit Administratie_2026_7.xlsx (tabblad Voorraad & Mutaties). Veel AliExpress-varianten zijn codes (LQW, WYZ, HM, E, …) en kunnen niet automatisch; die kiest de gebruiker 1x in het venster (zelfde product krijgt zelfde artikel).

## v20261211k — importvenster: samen afgerekende bestellingen en kleine afwijkingen
- Tweede matchronde: één betaling voor 2-4 bestellingen (exact), daarna 1-2 bestellingen met max 0,30 afwijking (koers/kosten). Voorbeeld uit 2026: 08-07 € 102,43 = 4 bestellingen; 13-07 € 79,84 = 4 bestellingen; 18-01 € 26,57 = 2 bestellingen.
- Controle 2026 tegen Administratie_2026_7.xlsx: 73 bestellingen, 56 betalingen. Betaald via CreditkaartPrive op 7000: 22-04 (9,09), 24-07 (60,48), 02-08 (36,30). Geen betaling: 31-03 (26,92, motoronderdeel, waarschijnlijk privé) en 5/10 dec (bank in Excel t/m 2 dec). Alibaba: 18-09 € 15,32 (= USD 16,90 haakbeschermers) en 02-10 € 686,93 (waarschijnlijk de Alibaba-bestelling van oktober, nog niet ontvangen; nog niet aan artikelen gekoppeld).

## v20261211k — Marge: productiekosten uitgesplitst en meer invoer per artikel
- Per artikel (3D-print): prijs per rol (leeg = Vaste kosten), afval en misprints (%), eigen tijd per stuk en per bestelling (minuten), extra filament (andere kleur/rol met eigen rolprijs), overig materiaal per stuk. Uurtarief eigen tijd staat bij Vaste kosten → "Rit, retouren en 3D-print" (print.uurloon).
- "Wat verdien je waar" → opbouw toont Filament, Printtijd, Materiaal en Eigen tijd apart (alleen als de kosten uit de print komen). Placeholder van "Inkoop / productie" toont het berekende bedrag; een eigen bedrag blijft winnen.
- Nieuwe velden zijn optioneel (marge-app_data JSON, geen schemawijziging). Zonder invulling komt precies dezelfde uitkomst als voorheen (getest op de startwaarden en staffels).
- Marge-test staat in /home/claude/test/marge-test.mjs (heeft tijdelijk marge_old.js uit `git show <vorige commit>:marge.js` nodig).

## v20261211l — Stap 1 van 3: Balans (Overzichten → Balans)
- Nieuw: balans.js (alleen lezen). Per einddatum van het gekozen boekjaar (lopend jaar = vandaag, 'alle jaren' = lopend jaar). Activa: banksaldo (alleen vanaf 2026), handelsvoorraad, boekwaarde bedrijfsmiddelen, debiteuren (+ te vorderen btw). Passiva: crediteuren, af te dragen btw, eigen vermogen als sluitpost.
- Voorraad: lopend jaar = huidige stand; afgesloten jaar = eindstand per artikel (`jaren[jaar].eind`), anders teruggerekend met inkoop/verkoop/retour van latere jaren (schatting); of handmatig vastgelegd bedrag (`BTW_INSTELLINGEN.balansEindvoorraad[jaar]`, geldt alleen voor de balans, niet voor de aangifte).
- Facturen tellen alleen betalingen tot en met de peildatum. Btw = saldo van het laatste kwartaal tot de peildatum, alleen als `btwPlichtigVanaf` is ingesteld (anders 0).
- Excel-export: extra blad "Balans" achteraan; bestaande bladen ongewijzigd.
- Test: /home/claude/test/balans-test.mjs.
- Voor stap 2 en 3 (met Opus): vergrendelen bestaat al per JAAR (`state.VERGRENDELD`, `jaarIsVergrendeld(datum)`, Jaarafsluiting-pagina; vraagt nu alleen een extra bevestiging). Uitbreiden naar kwartaal en harde blokkade met melding. KOR-instelling `korActief` en 4a/4b-velden komen in stap 3 (5b blijft € 0 zolang KOR aan staat).

## v20261211m — Stap 2 van 3: periodes (jaar én kwartaal) op slot
- `state.VERGRENDELD` bevat nu sleutels "2025" (jaar) en "2026-Q1" (kwartaal); dezelfde opslagsleutel/sync als voorheen, bestaande vergrendelde jaren blijven gelden.
- storage.js: `vergrendeldePeriode(datum)`, `jaarIsVergrendeld`, `blokkeerVergrendeld(datums, wat)` (harde blokkade met melding: correctie via nieuwe boeking in de huidige periode), `zetPeriodeVergrendeld`, `periodeLabel`.
- Geblokkeerd (voorheen alleen een "toch doorgaan"-vraag): bewerken/verwijderen/toevoegen in Bank (bank.js), bewerken/verwijderen via Klanten/Leveranciers (partijen.js), bulk wijzigen en memoriaalboeking (dagboeken.js), splitsen, bankimport/Revolut-import, Excel-import en wissen van jaren (modals.js).
- Niet geblokkeerd, bewust: relatie koppelen (relatieId, geen cijfers), factuur aan betaling koppelen, voorraad/inkoopregels (die beïnvloeden wel de kostprijs van een ingediend jaar), cloud-sync, "Alles wissen" in wisalles.js.
- UI: BTW-pagina kaart "Periode op slot zetten" (kwartaal en jaar, ontgrendelen vraagt typen van ONTGRENDEL); Jaarafsluiting-knop blijft, met nieuwe teksten.
- Test: /home/claude/test/slot-test.mjs.

## v20261211n — Stap 3 van 3: buitenland-btw (4a/4b), KOR-instelling, invoerrechten
- Boekformulier (uitgaven): keuze "BTW verlegd / buitenland": 4a (buiten de EU) of 4b (binnen de EU) + percentage. Bedrag = factuurbedrag zonder btw; verlegde btw = bedrag x percentage. Gewone btw en verlegde btw sluiten elkaar uit.
- Opslag: `state.BTW_VERLEGD` {boekingId: {rubriek, pct, bedrag} of null} in app_data 'btw_verlegd' (zoals kostenplaats). De boeking zelf en de database veranderen niet; geen SQL nodig.
- KOR: `korActief()` (BTW_INSTELLINGEN.korActief; zonder instelling = actief zolang er geen btwPlichtigVanaf is). KOR actief -> rubriek 5b = € 0,00; verlegde btw staat wel per kwartaal in 4a/4b. Aan/uit via vinkje op de BTW-pagina.
- BTW-pagina: kaart "Buitenland" per kwartaal (ook zonder btw-plicht), pdf-blok alleen als er verlegde btw is.
- Grootboek 4295 "Invoerrechten en inklaringskosten": standaard voor nieuwe gebruikers; voor bestaande gebruikers een knop op de BTW-pagina (eerste vrije nummer 4295-4299), niets automatisch gewijzigd. Valt in de aangifte onder "Overige kosten".
- Verlegde btw telt niet mee in winst of aangifte inkomstenbelasting; alleen op het btw-overzicht. Inkoopfacturen hebben geen eigen btw-veld: de markering zit op de bankboeking.
- Test: /home/claude/test/buitenland-test.mjs.

## v20261211o — AI stap 1: basis en bonnen-/facturenscanner
- ai.js: enige plek die met Anthropic praat (`verstuur()` = later te vervangen door een edge function). AI staat standaard UIT (`xtenate_ai_aan`, per apparaat), sleutel = bestaande `xtenate_apikey`. Modellen: lezen/controle = claude-sonnet-5-5, snel (bank) = claude-haiku-5-5; aan te passen via localStorage `xtenate_ai_modellen`. Foutmeldingen in gewone taal, tokengebruik in Beheer. Beheer → blok "AI (Claude)" met schakelaar en uitleg wat er verstuurd wordt.
- aiscan.js: bon/factuur uitlezen (foto verkleind tot 1800 px, pdf als document). Prompt bevat het grootboekschema (zonder 600/601) en de ~60 vaste leveranciers met meest gebruikte grootboek. De app controleert het antwoord: grootboek moet in het schema staan, eerdere boekingen bij dezelfde leverancier gaan voor, 4a/4b volgt uit het LAND (EU = 4b), vreemde valuta wordt geen eurobedrag, inkomst of NL-leverancier wordt nooit verlegd, mogelijk-dubbel-melding.
- Bonnetje scannen: knop "Lees met AI" (of automatisch als AI aan staat; terugval op de lokale OCR), daarna "Nieuwe boeking invullen" of "Gekozen boeking aanvullen" -> boekingsformulier met gemarkeerde velden en banner; niets wordt opgeslagen voor jouw Opslaan; vergrendelde periode geeft waarschuwing en blijft geblokkeerd. Bestaande boeking: bank blijft leidend, AI vult alleen lege velden (grootboek, verlegd, omschrijving).
- Factuur toevoegen: "Lees met AI" / automatisch bij upload als AI aan staat; vult datum, bedrag, relatie (bestaand of nieuw), nr, grootboek, omschrijving. Facturen hebben geen btw-veld: hint verwijst naar BTW verlegd bij de bankboeking.
- Test: /home/claude/test/ai-test.mjs (fetch gemockt). NIET getest tegen de echte API: eerste echte scan is de proef.

## v20261211p — AI stap 2: slimme bank-matching (Haiku)
- Nieuw `aibank.js`: `genereerBankVoorstellen` (groepen van 40 regels, taak `snel` = Haiku), `bouwBankVraag`, `normaliseerBankVoorstellen` (alle controles lokaal).
- `bankimport.js`: knop "✨ AI-voorstellen genereren" (werkt ook voor bank-koppeling/inbox-voorstellen), kolom "Btw" (— / Verlegd 4a / Verlegd 4b), AI-toelichting onder de naam, `bankAiVoorstellen`, `pasAiVoorstellenToe`, `bankVoorstelRijen`.
- Naar Anthropic: alleen datum, bedrag, richting, omschrijving, grootboekschema, relatienamen en max. 3 kandidaat-facturen per regel. Vaste regels (Revolut-kosten e.d.) gaan niet mee.
- AI vult alleen lege velden (grootboek, naam bij onleesbare omschrijving, relatie, verlegd, factuur); eigen keuzes, vaste regels en "eerder zo geboekt" worden nooit overschreven. Grootboek moet in schema staan; eerdere boekingen bij dezelfde partij gaan voor AI.
- Verlegd: AI geeft alleen "verlegd" + land; 4a (buiten EU) / 4b (EU) bepaalt de app (`landRubriek` in aiscan.js). Alleen bij uitgaven. Ook zonder AI: regel die eerder als verlegd is geboekt krijgt dezelfde markering.
- Factuur alleen gekoppeld bij exact gelijk bedrag; anders waarschuwing. Niets wordt geboekt vóór "Importeer"; bij import `zetBtwVerlegd(tx.id, {rubriek, pct:21}, bedrag)` en `relatieId`.
- Test: `aibank-test.mjs` (gemockte fetch). Volgende: stap 3 (Vraag AI om controle).

## v20261211q — AI stap 3: "Vraag AI om controle" (Sonnet)
- Nieuw `aicontrole.js`; kaart `#controle-ai` op de pagina Controle (index.html), getekend vanuit `renderControle`.
- Zoekt: dubbele boekingen (zelfde datum+bedrag+soort), privé op zakelijke kosten, buitenlandse dienst zonder verlegd 4a/4b, kosten ≥ € 450 excl. btw op kostenrekening (4000–6999) die misschien Activa zijn.
- Naar Anthropic: per boeking id, datum, bedrag, soort, grootboek, naam, omschrijving (IBAN/e-mail/lange nummers eruit), verlegd-markering + grootboekschema. Geen privé 600/601, geen bijlagen. Batches van 250, max 1500 per controle (kies één jaar).
- Validatie lokaal: id bestaat; dubbel = echt zelfde datum/bedrag/soort; verlegd alleen uitgave zonder markering, niet NL; activa alleen kosten ≥ grens, niet 7000/omzet; app voegt zelf exacte dubbelen toe ("gevonden door de app").
- Regels openen de boeking (zelfde `data-ga="tx:id"`); "Klaar" verbergt alleen in het scherm. Niets wordt gewijzigd of opgeslagen.
- Test: `aicontrole-test.mjs`. AI-uitbreiding (stap 1–3) compleet.

## v20261211r — Deel 1: claude-proxy (Supabase edge function) + ai.js
- Nieuw `supabase/functions/claude-proxy/index.ts` (+ `CLAUDE-PROXY-INSTALLEREN.md`): secrets ANTHROPIC_API_KEY (+ optioneel EIGENAAR_EMAIL), modellen = die in ai.js, begrensde velden/tokens, proef-aanroep zonder Anthropic. **Gebruiker doet zelf: secret zetten + `supabase functions deploy claude-proxy --no-verify-jwt`.**
- `ai.js`: `verstuur()` kiest proxy (auto) of lokale sleutel; terugval als proxy niet bestaat/secret ontbreekt/niet ingelogd; echte Anthropic-fouten via proxy gewoon getoond. Nieuw: `aiKlaar()`, `proxyWerkt()`, `aiWeg()/zetAiWeg()`, `controleerProxy()`, Beheer: keuze weg + knop "Supabase-verbinding testen". bonnetscan/factuurupload gebruiken `aiKlaar()`.
- Tests: `aiproxy-test.mjs`, `proxy-fn-test.mjs` (node --experimental-strip-types). 
- Deel 2 (volgend): bonnetjes naar pad `<uid>/jjjj/mm/<bid>-<naam>` + signed URLs + kolom `pad` (bonnetjes_pad.sql, door gebruiker uit te voeren) + Beheer-knop eenmalig overzetten.

## v20261211s — Deel 2: bonnetjes in Storage met pad per jaar/maand + signed URLs
- Bevinding: bonnen stonden al in IndexedDB + privé-bucket `bonnetjes` (bonnetjes_cloud.sql); er stond geen Base64 in de database of localStorage (alleen in het back-upbestand).
- Nieuw `bonnetjespad.js` (paden), `bonnetjes_pad.sql` (kolom `pad` + check eigen map; **gebruiker voert uit in Supabase**).
- Nieuw pad `<uid>/jjjj/mm/<bid>-<naam>` (boekings-/factuurdatum, anders uploaddatum); oud pad `<uid>/<bid>` blijft werken (terugval op alle leesplekken: download, signed URL, verwijderen). Zonder de SQL-kolom blijven uploads op het oude pad (niets breekt).
- Openen: lokaal bestand als dat er is, anders signed URL (5 min) in een alvast geopend tabblad; "Downloaden"-knop met signed URL + bestandsnaam. Verwijderwachtrij bewaart nu bid+pad.
- Beheer-tegel "Bonnetjes: overzetten naar Storage": toont aantallen en vraagt bevestiging; uploadt alleen-lokale bijlagen en verplaatst oud-pad bijlagen (kopie → rij bijwerken → pas dan oud bestand weg).
- Test: `bonpad-test.mjs` (fake-indexeddb in /home/claude/test/node_modules, niet in de repo).

## v20261211t — Rustiger Stap 1: Beheer opgeschoond
- Beheer bovenaan alleen dagelijkse tegels (Controle, Import/Export Excel, back-up, bonnetjes-back-up) + instellingen. Alles technisch in het bestaande inklapbare blok "Geavanceerd / Ontwikkelaar" (standaard dicht; klapt open als er vastgelopen sync-wijzigingen zijn).
- Daarin: Cloud sync (Apps Script), Alles naar cloud, Bonnetjes overzetten, Synchronisatie, nieuwe groep "Diagnose en herstel" (Opslagdiagnose, Supabase testen, Gegevenscontrole, Herstel uitvoeren — die schermen hadden geen knop meer), herstelpunten, logboek, cloud-back-up, controle-instellingen, Data wissen.
- Test: `beheer-test.mjs`. Volgende: Stap 2 (menu + hulpteksten + Snelle start op Home), Stap 3 (Boekhouder-pakket .zip met HTML-samenvatting).

## v20261211u — Rustiger Stap 2: menu, hulpteksten, Snelle start
- Menu: groep "Beheer" heet nu "Controle en beheer"; tussenkopjes "Specialistisch" (Veilingvoorraad, HNVI) en "Aanvullend" (Kilometers, Uren, Activa). Geen item verwijderd of verplaatst naar een andere groep.
- Hulpteksten (één zin onder de paginatitel) voor Veilingvoorraad, HNVI, Activa, Marge; Inkoopverdeling-venster heeft bovenaan een uitleg-zin.
- Home: wegklikbare kaart "Snelle start" (home.js `snelleStartKaart`): Bank importeren → Bonnen scannen → BTW en Controle; vinkjes automatisch (boekingen/bijlagen aanwezig, BTW/Controle bezocht); verbergen onthouden per apparaat (`xtenate_snelle_start_weg`), link "Snelle start weer tonen".
- Test: `home-test.mjs`. Volgende: Stap 3 (Boekhouder-pakket .zip, HTML-samenvatting, JSZip lazy laden).

## v20261211v — Rustiger Stap 3: Boekhouder-pakket (.zip)
- Nieuw `boekhouderpakket.js`; knop "Download Boekhouder-pakket (.zip)" op de Jaarafsluiting (sectie "Voor je boekhouder").
- Zip bevat: `Administratie_<jaar>.xlsx` (bouwWerkboek, incl. Balans/Grootboekschema), `Samenvatting_<jaar>.html` (resultaat/aangifte, inkoop, BTW Q1–Q4, jaarafsluiting; printbaar als pdf), `Bonnetjes_en_Facturen/` (bijlagen van boekingen en facturen van dat jaar, `Datum_Naam_Bedrag.ext`, dubbele krijgen -2), `LEESMIJ.txt` (met lijst van bijlagen die niet konden worden opgehaald).
- Staat rechtsboven "Alle jaren": melding om eerst één boekjaar te kiezen. JSZip wordt pas bij de klik geladen (cdnjs). Alleen lezen, geen data gewijzigd; geen nieuwe berekeningen (hergebruik btwModel/aangifteModel/inkoopOverzicht).
- Met dit onderdeel is het "rustiger"-project (Stap 1–3) af.

## v20261211w — Fix: "Jaar vergrendelen" deed niets
- Oorzaak: `jaarafsluiting.js` gebruikte `zetJaarVergrendeld` zonder die te importeren (stille ReferenceError). Import toegevoegd; regressietest in pakket-test.mjs. Scan op andere ontbrekende imports: geen gevonden.

## v20261211x — Home Stap 2: voorraadwaarschuwing
- Home: tegel "Handel en voorraad" toont "x onder minimum" + "y bijna op · z uitverkocht"; aandachtspunt in de banner; de tegel opent meteen de lijst "Onder minimum" (nieuwe filteroptie `onder` = uitverkocht + lage voorraad op Voorraad; `toonVoorraadStatus()` zet ook de actuele voorraad, geen zoekterm/tab).
- `voorraadTelling()` (home.js, zuiver) gebruikt exact dezelfde regels als de statusbalk op Voorraad (null = niet vastgelegd; ≤0 = op; ≤ eigen minimum of standaard = bijna op). Eerder telde Home een niet-vastgelegde voorraad (null) als "op"; dat is rechtgezet.
- Volgorde van de rest: (1) back-upherinnering (alleen lokale Excel-export/Boekhouder-pakket tellen), (3) Terugkerend: "Overnemen" opent het vooraf ingevulde boekingsvenster (grootboek/rekening van de laatste boeking), (4) inlogscherm: "Toegang aanvragen" via bestaande Edge Function naar EIGENAAR_EMAIL + privacyvriendelijke bezoekersteller (voorstel eerst).

## v20261211y — Home Stap 1: back-upherinnering
- Nieuw `backupstatus.js`: onthoudt (localStorage, alleen dit apparaat) de datum van de laatste lokale download. Telt alleen mee: `exporteerNaarExcel` (Beheer en Home) en het Boekhouder-pakket. De cloud-back-up telt bewust niet mee.
- Home: rustige kaart "Reservekopie maken?" boven Snelle start als er langer dan 14 dagen (of nog nooit) is gedownload; knop "Reservekopie downloaden" (Excel van het gekozen jaar, bij "Alle jaren" het lopende jaar) en "Later ✕" (komt na 14 dagen terug; een nieuwe download wist dat ook).
- Nog te doen: Stap 3 Terugkerend "Overnemen" (vooraf ingevuld boekingsvenster), Stap 4 inlogscherm "Toegang aanvragen" + bezoekersteller (eerst voorstel).

## v20261211z — Terugkerend Stap 3: "Overnemen"
- Terugkerende posten met status "Wordt verwacht" of "Nog niet binnen" hebben een knop "Overnemen": opent het boekingsvenster (nieuwe boeking, titel "Terugkerende post overnemen") met datum van vandaag, het herkende bedrag, naam, soort, rekening, grootboek en omschrijving van de nieuwste boeking van die post (plus kostenplaats en verlegde btw 4a/4b als die er waren). Niets wordt opgeslagen tot jij op Opslaan klikt; vergrendeling en bedragcontrole gelden gewoon.
- Geen knop bij "binnen" (voorkomt dubbel boeken), "gestopt" of verborgen posten. Na Opslaan ververst de lijst zelf (event `tx-opgeslagen`).
- Er is bewust géén "concept"-status gemaakt (geen nieuwe opslag of databasestructuur). `vindTerugkerend()` geeft er alleen extra velden bij (txId, rek, gb, omschr).
- Nog te doen: Stap 4 inlogscherm "Toegang aanvragen" (EIGENAAR_EMAIL via Edge Function) + privacyvriendelijke bezoekersteller; eerst voorstel.

## v20261212a — Stap 4a: Toegang aanvragen (inlogscherm) + startgegevens nieuwe accounts
- Inlogscherm: "Registreren" vervangen door het formulier "Toegang aanvragen" (naam, e-mail, reden, verborgen spamveld). `signUp`/`toonRegistreren` en de registratie-HTML zijn verwijderd.
- Nieuwe Edge Function `supabase/functions/toegang/index.ts` (publiek, `--no-verify-jwt`): bewaart de aanvraag in tabel `toegang_aanvragen` (SQL: `toegang_aanvragen.sql`, RLS aan zonder policies) en mailt EIGENAAR_EMAIL via Resend (per adres een eigen verzoek; reply_to = aanvrager; de aanvrager krijgt zelf geen mail). Limieten per 24 uur: 2 per e-mail (stil "ok"), 3 per IP-hash, 20 totaal (429). Alleen een hash van het IP wordt bewaard. Acties `lijst` en `afhandelen` alleen voor EIGENAAR_EMAIL (leeg secret = niemand).
- Beheer → Geavanceerd → Toegang → "Toegangsaanvragen" (`toegangbeheer.js`): lijst, afhandelen/afwijzen/heropenen; ⚠️ bij een niet-gemailde aanvraag.
- Startgegevens: bij de eerste login van een account jonger dan 14 dagen wordt `zet_stamgegevens_klaar` aangeroepen (idempotent), per account onthouden in `xtenate_startset_<uid>`; de oude vlag `xtenate_net_geregistreerd` blijft werken.
- `TOEGANG-INSTALLEREN.md` beschrijft SQL, secrets, uitrollen, testen en het handmatig aanmaken van een account (Auth → Users → Add user, Auto Confirm).
- **Gebruiker doet zelf:** `toegang_aanvragen.sql` uitvoeren, `supabase functions deploy toegang --no-verify-jwt`, controleren dat het Resend-adres in EIGENAAR_EMAIL staat (antwoord op die vraag was nog niet gegeven).
- Nog te doen: Stap 4b (eigen bezoekersteller in dezelfde functie, eigen tabel `bezoeken`, dagelijks wisselende hash, alleen niet-ingelogde bezoeken).

## v20261212b — Fix: CORS-preflight van `toegang` gaf 500
- Oorzaak: in de Deno-opstart werd de database-client (met SUPABASE_SERVICE_ROLE_KEY) aangemaakt vóórdat `behandel()` het OPTIONS-verzoek kon beantwoorden; faalde dat, dan gaf de catch-all een 500 en blokkeerde de browser de echte aanvraag ("does not have HTTP ok status").
- Nu: `dien(req, bouw)` beantwoordt OPTIONS als eerste (204 + CORS-headers) zonder iets op te bouwen; clients worden lazy gemaakt. Tests voor preflight, kapotte opbouw en CORS-headers bij fouten. `TOEGANG-INSTALLEREN.md` heeft een curl-controle.
- **Gebruiker:** `toegang` opnieuw uitrollen (`supabase functions deploy toegang --no-verify-jwt`).

## v20261212c — Stap 4b: eigen bezoekersteller
- Functie `toegang`: acties `bezoek` (publiek) en `bezoekers` (alleen eigenaar). Telt alleen niet-ingelogde bezoeken van het inlogscherm, één per dag per hash (SHA-256 van Nederlandse dag + IP + browsertype + geheim zout `TOEGANG_ZOUT`). Zonder `TOEGANG_ZOUT` staat de teller uit. Bots/linkvoorbeelden/lege browsertypes worden genegeerd; maximaal 5000 per dag.
- `bezoekers.sql`: tabellen `bezoeken_dag` (blijvende dagtotalen) en `bezoeken` (alleen dedup-hashes, ouder dan 2 dagen automatisch gewist), RPC `registreer_bezoek` (security definer, alleen service_role), RLS aan zonder policies.
- Browser (`auth.js`): `meldBezoek()` één keer per paginalading vanaf het inlogscherm, `credentials: 'omit'`, niet bij Do Not Track / Global Privacy Control / localhost; nooit een fout naar buiten; niets in localStorage of sessionStorage. Tekst op het inlogscherm over anoniem tellen.
- Beheer → Geavanceerd → Toegang → Bezoekers (`openBezoekers`): vandaag, 7 en 30 dagen, staafjes per dag, waarschuwing als `TOEGANG_ZOUT` ontbreekt.
- **Gebruiker doet zelf:** `bezoekers.sql` uitvoeren, secret `TOEGANG_ZOUT` zetten, `toegang` opnieuw uitrollen (`--no-verify-jwt`).
- Met dit onderdeel is Stap 4 (Toegang aanvragen + bezoekersteller) af.

## v20261212d — SQL getest op Postgres 16 + expliciete service_role-rechten
- `toegang_aanvragen.sql` en `bezoekers.sql` zijn in een wegwerpdatabase (Postgres 16, met nagemaakte rollen anon/authenticated/service_role) uitgevoerd en gedrag-getest: ontdubbelen per dag, bovengrens, wissen van hashes ouder dan 2 dagen met behoud van de dagtotalen, anon/authenticated geweigerd, service_role mag de hash-tabel niet rechtstreeks lezen, statuscontrole. Beide bestanden zijn opnieuw uitvoerbaar.
- Toegevoegd: `grant ... to service_role` (aanvragen: select/insert/update; bezoeken_dag: select), zodat de functie niet afhangt van Supabase-standaardrechten. **Als `bezoekers.sql` al is uitgevoerd: opnieuw uitvoeren mag; het geeft de extra rechten.** Idem `toegang_aanvragen.sql`.

## v20261212e — Dagboeken: zoeken op bedrag (Stap 1 van 4, nieuwe wensen 17-12)
- `dagboekZoekMatch` in `dagboeken.js`: zoekt in naam/omschrijving/grootboek én op bedrag in elke schrijfwijze (20,59 · 20.59 · € 20,59 · 1.234,56). Alleen weergave.
- Afgesproken plan: Stap 2 = privé-creditcard (dagboek Creditcard 1910, uitgave op 7000) + retouren negatief koppelbaar + bestaande privé-stortingen op 7000 koppelbaar (Opus). Stap 3 = vinkje handelsvoorraad "Nee" repareren: inkoop telt dan echt meteen als kosten in het jaar van aankoop (nu verdwijnt die uit de aangifte; Opus). Stap 4 = overzicht "Niet te koppelen betalingen" met reden (Sonnet).
- Facturen: niets extra's bouwen (besloten).

## v20261212f — Stap 2 van 4: creditcard, privé betaalde inkoop en retouren koppelbaar (Opus)
- `helpers.js`: `isInkoopBetaling` (7000 + uitgave óf privé betaalde kost), `isInkoopRetour` (7000 + inkomst), `isKoppelbareInkoop`, `isRetourRegel`, `retourTeltMee`, `inkoopTotalen`.
- Knop "Inkoop"/"Retour" in Bank, Dagboeken en detailpaneel; inkooplijst toont retouren (badge). Bestellingen-import ziet nu ook privé betaalde inkoop op 7000.
- "Retour verwerken": aantal teruggestuurd (0 = alleen geld terug), regel opgeslagen met aantal −n en bedrag −x (`retour: true`); optioneel voorraad omlaag.
- Kostprijs (belasting `regelPrijs`, `gemKostprijs`, uitleg in Voorraad) telt een retour alleen mee als het artikel een gekoppelde inkoop op/vóór de retourdatum heeft; anders blijft het geld in de algemene bankpot (`inkoopprijzenUitBank` slaat die retour dan over). Getest: totaal toegewezen = netto uitgegeven.
- Export bewust NIET aangepast: 1910-boekingen staan op de bankbladen mét kolom Rekening, en de import zet ze terug in 1910 (naar "Creditkaart Prive" verplaatsen zou ze bij herimport privé-storting op 1030 maken).
- Bestaande cijfers veranderen pas als je een retour koppelt (oude handmatige inkoopregels hebben altijd aantal > 0).
- Test: `/home/claude/test/stap2-test.mjs`.

## v20261212g — Stap 3 van 4: "Handelsvoorraad: Nee" telt echt als directe kosten (Opus)
- Bug: inkoop op 7000 van een artikel op "Nee" telde nergens (alleen verkochte handelsvoorraad maakte kosten). Staan alle artikelen op Nee, dan verdween het hele 7000-bedrag uit de aangifte.
- `belasting.js` `directeVoorraadInkoop(alleTX, covers)` + `directeInkoopVan(direct, jaar, gb)`: (1) gekoppelde inkoop/retour van een Nee-artikel = directe kosten in het jaar van betalen; (2) staan álle artikelen van 7000 op Nee, dan is al het netto geld op 7000 directe kosten. Ongekoppelde inkoop bij een mix Ja/Nee blijft in de prijs van de handelsvoorraad (niet te bepalen wat bij Nee hoort) — uitleg in Voorraad zegt dit en raadt 7100 aan voor verpakking e.d.
- Gebruikt in: pot van `inkoopprijzenUitBank` (eruit), `aangifteModel` (inkoopwaarde + regel "Inkoop direct als kosten"), `aangifteVelden` (veld Inkoop), Belasting-pagina (rij + aandachtspunt), `inkoopOverzicht` (aftrekbaar). Daardoor ook Periode, Jaarafsluiting, Boekhouder-pakket, Dashboard.
- `inkoopOverzicht`: voorraadrij rekent nu met netto ingekocht (min terugbetalingen op 7000); voorheen bleef een retour altijd als "nog te verdelen" staan.
- Alles op Ja: cijfers ongewijzigd (getest). Test: `/home/claude/test/stap3-test.mjs`.

## v20261212h — Stap 4 van 4: overzicht "Niet te koppelen betalingen" (Sonnet)
- Voorraad → Rendement → knop "Niet te koppelen betalingen" (`openKoppelControle`, `koppelProblemen(jaar)` in `artikelregels.js`). Alleen lezen, per jaar, met reden en knop (Inkoop/Retour/Wijzig/Bewerk/Artikel).
- Redenen: nog niet gekoppeld (7000 uitgave of retour) · gedeeltelijk/te veel gekoppeld (som regels ≠ bedrag) · AliExpress/Alibaba-boeking die niet op 7000 staat (ook privé-600) · privé-opname op 7000 · koppeling naar verwijderd artikel · koppeling naar verdwenen betaling.
- Test: `/home/claude/test/stap4-test.mjs`. Nieuwe-wensen-reeks van 17-12 (stap 1–4) is hiermee klaar.
- Nog bij jou: de resterende bankregels doorlopen met dit overzicht; Bol-bestellingen afmaken (verkocht-aantallen), Alibaba €686,93, 25 orders zonder productregel, belastingcontrole in januari (Opus).

## v20261212i — Reeks 18-12 Stap 1 van 4: Home-melding nieuwe Bol-verkopen (Sonnet)
- Plan van de gebruiker (akkoord 17-12): 1 Home-melding Bol · 2 Responsive CSS (menu 721–1080 px smal, tabellen in vensters scrollbaar, knoppen omvouwen) · 3 Bol-koppeling in bulk (betere woordmatch + AI-voorstel Haiku met vinkjes) · 4 Filament: rekening 7030 als grondstofrekening koppelbaar (Opus; gebruiker maakt 7030 zelf aan in Beheer → Grootboek).
- "25 orders zonder productregel" waren oude AliExpress-bestellingen en zijn door de gebruiker al verwerkt; voor Bol gaat het alleen om EAN's/titels matchen.
- Stap 1: `home.js` `bolWachtTelling`, melding "N nieuwe Bol-verkopen (M artikelen) wachten op je voorraad" in "Nog te doen" + banner, via `nogTeVerwerken` (alleen gekoppelde EAN's, alleen wat erbij komt). Bestellingen 5 min gecachet; `window.wisBolHomeCache` na ophalen in bol-ui. Test: `/home/claude/test/bolhome-test.mjs`.

## v20261212j — Reeks 18-12 Stap 2 van 4: half scherm en telefoon (Sonnet)
- Gemeten in echte Chrome (Playwright, lokaal, zonder inloggen: auth-scherm weg + body zonder `niet-ingelogd`) op 1080/960/720/390 px, alle 28 pagina's, standaard en rode stijl. Nulmeting: Rendement liep op 960 px zijwaarts uit (bovenbalkknoppen vielen buiten beeld door lange paginatitel), Belasting op 390 px (vaste 2-kolomsgrid). Na de wijziging 0 problemen; ook de vensters (inkoop-lijst, koppelcontrole, inkoop verwerken, artikelregels, nieuw dagboek, artikel/boeking bewerken).
- `responsive.css` (alleen onder 1080/860/720 px, groot scherm ongewijzigd): bovenbalk (titel krimpt met …), werkbalken met inline `display:flex` vouwen om, velden max 100%, tabellen zonder wrapper schuiven zelf, 2-koloms inline grids (`grid-template-columns:1fr 1fr;`) worden 1 kolom onder 860 px, vensters en cellen kleiner op telefoon, Rendement-artikelkolom min 170 px.
- `theme.js` `pasMenuStandToe`: menu klapt automatisch in tussen 721 en 1080 px zolang de gebruiker nooit zelf gekozen heeft (`xtenate_menu_ingeklapt` leeg); zelf gekozen stand wint altijd.
- Meetscripts: `/home/claude/test/responsive/` (meet3.py alle pagina's, meet5.py gevulde tabellen, menu.py). Pagina's zijn zonder login leeg ("Gegevens worden geladen"); tabellen daarom met expliciete render gemeten. Niet te meten: overlap/uiterlijk met echte data; gebruiker beoordeelt op eigen half scherm en telefoon.
- Volgende: Stap 3 (Bol-koppeling in bulk, AI Haiku) en Stap 4 (Filament). Aanpassing van de gebruiker voor Stap 4: filament-voorraad volledig LOS van de gewone artikelen (geen productgroep in de artikelenlijst) maar een eigen losse lijst/pagina zoals Veilingvoorraad, gekoppeld aan rekening 7030 (directe kosten). 7030 is door de gebruiker al aangemaakt.

## v20261212k — Bol-koppeling in bulk (Stap 3 van reeks 18-12)
- bolartikelen.js: betere woordmatch (`voorstelUitWoorden`: genormaliseerde woorden, enkelvoud/meervoud, zoekterm telt mee, bij gelijke kandidaten geen voorstel). Vinkjes per voorstel (alleen 'hoog' staat alvast aan), knop "Koppel geselecteerde (n)" met bevestiging + lijst; `koppelBolEanMeer` zet dezelfde beginstand als losse koppeling (`koppelKern`).
- Knop "AI-voorstel voor de overige n" (Haiku, taak `snel`, batches van 40, alleen titels/EAN + artikelnamen/zoektermen; antwoord gevalideerd; AI koppelt nooit zelf). `AI_UITLEG.bol` in ai.js.
- Regel "N orderregels zonder EAN" (kunnen niet gekoppeld worden).
- Test: bolkoppel-test.mjs. Volgende: Stap 4 Filament (Opus): eigen lijst los van gewone artikelen, rekening 7030 directe kosten; eerst plan voorleggen.

## v20261212l — Filament-voorraad op 7030 (Stap 4 van reeks 18-12)
- Nieuwe pagina "Filament" (menu: Specialistisch). filament.js: soorten (naam, materiaal, kleur, gewicht, minimum, notitie), rollen op voorraad (zetten of "Rol op"), logboek per soort, betalingen op 7030 per jaar.
- "Filament verdelen" bij 7030-regels in Bank, Dagboeken en het detailpaneel: rollen per soort, bedrag leeg = naar rato; retour negatief; optioneel bij voorraad optellen/afhalen (alleen het verschil, nooit dubbel). Bankregels zelf veranderen niet.
- Opslag: app_data-sleutel `filament` (geen nieuwe tabel/SQL); cloud leidend, niet-verstuurde lokale wijzigingen gaan voor; cloud-back-up neemt app_data mee.
- Belasting: berekeningen ongewijzigd (7030 = kosten in jaar van betalen, geen voorraadrekening). Alleen AANGIFTE_VELD['7030'] = 'Inkoop' (was fallback Overige kosten), op verzoek van de gebruiker; totaal gelijk.
- Overzicht "Niet te koppelen betalingen": 7030-regels nog niet/deels verdeeld; 7030 van AliExpress niet meer als "staat niet op 7000". Home: taak "N filament bijna op".
- Oudere Bol-verkopen begin 2026: gebruiker werkt ze handmatig bij op Voorraad (geen import gebouwd).
- Test: filament-test.mjs; home-test menuvolgorde bijgewerkt.

## v20261212m — Verkocht corrigeren (klein extraatje na reeks 18-12)
- verkochtcorrectie.js: knop "Verkocht corrigeren" op Voorraad (en op Bol bij "Bol versus je voorraadadministratie"). Compact lijstje met Nu / Bol (3 mnd) / Nieuw totaal / Verschil, zoeken, bevestiging met lijst. Alleen lopende jaar; alleen ingevulde artikelen veranderen.
- Verandert: verkocht van het jaar (+ veld verkoop/omzet2026), eindstand van dat jaar schuift mee als die was vastgelegd. Huidige voorraad alleen met het vinkje (dan via logboek, reden Correctie). Bij Bol-gekoppelde artikelen gelden Bol-stuks als verwerkt tot het nieuwe aantal, zodat "Nieuwe Bol-verkopen" niet dubbel telt.
- Geen logboekregel voor alleen een verkocht-wijziging (het logboek kent alleen voorraadstanden); de bevestiging toont de lijst.
- Test: verkocht-test.mjs. Nog open: Filament in Marge (alleen schatting, NIET in Winst per artikel) of laten liggen tot januari.

## v20261212n — Filament als schatting in Marge + Verkocht-venster aangepast
- Marge per artikel: bij 3D-print een keuze "Filamentsoort" (en bij Extra filament een kolom "Soort (Filament)"). Gekozen soort met bekende gemiddelde rolprijs (Filament-pagina: betaald / rollen, gedeeld door gewicht per rol) gaat voor de eigen rolprijs en de prijs uit Vaste kosten. Zonder prijs of bij verwijderd filament: oude rekenwijze. `filamentPrijsPerGram` in filament.js (alleen lezen).
- Alleen een schatting in Marge: productieDelen wordt nergens anders gebruikt (niet in Winst per artikel, belasting of boekhouding). Nieuw veld `filamentId` in de Marge-gegevens (app_data 'marge'); geen databasewijziging.
- Verkocht corrigeren: Bol-kolom weg; in plaats daarvan één regel met aantal opgeslagen Bol-orders van het jaar en de oudste datum.
- Bol-orders: tabel bol_bestellingen, upsert op (user_id, account, order_id); niets wordt verwijderd door het ophalen (alleen door "Alles wissen"). Staan NIET in de cloud-back-up (cloud_backup.sql noemt bol_ niet). Orders buiten het 3-maandsvenster worden niet meer bijgewerkt (een annulering daarna komt dus niet binnen).
- Test: margefilament-test.mjs.

## v20261212o — Bol-orders in het Boekhouder-pakket
- boekhouderpakket.js: `Bol-bestellingen_{jaar}.csv` in de zip (puntkomma, UTF-8 BOM, één regel per orderregel: account, order_id, datum, ean, titel, aantal, geannuleerd; formule-veilig). Alleen orders van het gekozen jaar; LEESMIJ.txt noemt het. Lukt lezen van Bol niet, dan gaat het pakket gewoon door en staat dat in LEESMIJ.
- Tip voor 2027: download het pakket regelmatig (en na afloop van het jaar) als reservekopie van de Bol-historie; die tabel zit niet in de cloud-back-up en wordt gewist door "Alles wissen".
- Test: pakket-test.mjs uitgebreid.
- STAND: reeks 18-12 volledig af (Home-melding Bol, responsive, Bol-koppeling in bulk, Filament 7030, Verkocht corrigeren, Filament in Marge, Bol-CSV). Wacht op belastingcontrole januari (Opus).

## v20261212p — Kanaal-vergelijker (Stap 1 Fase B)
- Nieuwe pagina Kanalen (Handel en voorraad): omzet, platformkosten, "Na platformkosten" (vóór inkoop) en aandeel per kanaal: Bol.com, Eigen webshop, Veilingen, Marktplaats / Overig.
- Alleen een overzicht: geen wijziging in boekingen, aangifte of KOR-meter.
- Bol telt bruto (excl. btw) uit de Bol-facturen met commissie+overig als kosten; zonder facturen de bankuitbetaling met opmerking.
- Instellingen in app_data `kanalen`: omzetrekening → kanaal (standaard 8000/8020 webshop, 8010 Bol), kostenregels (kanaal + zoektekst op naam/omschrijving; een uitgave telt één keer bij de eerste passende regel). Veilingen = HNVI-loten buiten de bank.
- Beperking: één omzetrekening hoort bij één kanaal; fijnere splitsing vraagt aparte omzetrekeningen. Inkoopwaarde per kanaal nog niet.
- Volgende: Stap 2 (Hardlopers, winkeldochters & besteladvies) na check gebruiker. Stap 3–5 na belastingcontrole januari (Opus).

## v20261212q — Hardlopers, winkeldochters & besteladvies (Stap 2 Fase B)
- Nieuwe pagina Hardlopers (Handel en voorraad), alleen lezen; slaat niets op en wijzigt niets.
- Verkopen met datum uit: Bol-bestellingen via EAN-koppeling; verkoopregels per artikel (bolId-regels en handmatige Bol-regels bij artikelen met Bol-orders tellen niet mee); voorraadlogboek (Verkoop, niet bron bol) alleen als vangnet. Verkopen zonder datum (jaartotalen) worden per artikel gemeld ("N stuks dit jaar zonder datum").
- Hardloper: ≥3 stuks in de periode en bij snelste 20% van verkopende artikelen. Winkeldochter: voorraad >0, ≥90 dagen geen verkoop met datum, niet recent ingekocht, en minstens 90 dagen historie. Handelsvoorraad Nee wordt overgeslagen.
- Besteladvies: levertijd (30) en extra dagen (30) alleen in het scherm (niet bewaard). Nu bestellen als voorraad ≤ levertijd reikt, Binnenkort tot levertijd+extra; aantal = ceil(tempo×(levertijd+extra)) − voorraad.
- Beperking: webshop/veiling/Marktplaats zonder datum tellen niet mee in tempo.
- Volgende: wachten op check; Stap 3–5 na belastingcontrole januari (Opus).

## v20261212r — Winst/verlies en voorraadwaarschuwing bij nieuwe Bol-verkopen (Stap A)
- Venster "Nieuwe Bol-verkopen, nog niet in je voorraad" (Bol-pagina): per artikel prijs per stuk, omzet, commissie, inkoop en winst/verlies (totaal en per stuk), plus totaalregel en melding "Verlies bij".
- Voorraadwaarschuwing zichtbaar in de tabel: "op na verwerken" (0) of "onder nul" (rode regel + melding boven de tabel). De bevestigingstekst bij Verwerk bleef.
- Rekenregel (bolwinst.js, alleen weergave): omzet uit de order − commissie uit de order × BOL_BTW 1,21 (zoals Marge) − gemiddelde inkoopprijs (zelfde bron als Voorraad: `inkoopprijsVan`). Vóór verzend- en verpakkingskosten, zonder retouren. Geen winst als prijs, commissie of inkoopprijs onbekend is.
- Het venster kent alleen een aantal nieuwe stuks: genomen worden de nieuwste orders van het artikel (met melding als er minder terug te vinden zijn).
- Niets opgeslagen of gewijzigd; 2026-cijfers ongewijzigd. Bestaande verkoopregels uit "Bol-verkopen ophalen" tellen de commissie nog zonder 1,21 (bewust ongemoeid).
- Volgende: Stap B (kolom Winst per verkoopregel in Winst per artikel + Bol-verkopen per order) na check gebruiker.

## v20261212s — Winst per verkoopregel en per Bol-order (Stap B)
- Winst per artikel → Regels: nieuwe kolom Winst per verkoopregel (ontvangen − kosten − aantal × gem. kostprijs; rood bij verlies). Bij regels uit "Bol-verkopen ophalen" (bolId) is de commissie × 1,21 gerekend; toelichting noemt het verschil met de totalen. Totalen van Winst per artikel (rendementVan) ONGEWIJZIGD.
- Bol-pagina → Bestellingen: nieuwe kolom Winst per order (bedrag − commissie × 1,21 − inkoop gekoppelde artikelen; geen winst met reden als koppeling/inkoopprijs/commissie ontbreekt; geannuleerd naar rato). Kolom Commissie blijft excl. btw zoals Bol.
- bolwinst.js: `orderResultaat`, `regelWinst`, `btwOpBolKosten`. bol-ui.js: `bolTestHaak` voor tests.
- Vóór verzend- en verpakkingskosten, zonder retouren. Alleen weergave; niets opgeslagen.
- Reeks (Kanalen, Hardlopers, Bol-winst Stap A+B) hiermee af. Stap 3–5 na belastingcontrole januari (Opus).

## v20261212t — Artikeloverzicht, Stap 1: hoofdtabel per artikel
- Nieuwe pagina Artikeloverzicht (Handel en voorraad), alleen weergave: Ingekocht (totaal, stuks + inkoopbedrag) → Voorraad nu (stuks + waarde) → Verkocht (jaarkeuze/Alle jaren: stuks, omzet, commissie, overig, netto) → Resultaat (winst, per stuk) → Verwacht (voorraad × gem. netto per verkocht stuk).
- Bol uit de Bol-FACTUREN (bol-facturen.js regels: soort, bedrag, btw, bestelnr, EAN). Kosten incl. btw (bedrag + btw; ×1,21 als een COMMISSION-regel geen btw heeft). Kosten zonder EAN worden via bestelnr over de artikelen van die bestelling verdeeld (naar omzet); anders "Niet toe te wijzen". TURNOVER met negatief bedrag = retour/creditering: stuks en omzet worden afgetrokken, retour staat rood bij Verkocht.
- Bol-orders die op geen enkele factuur staan (bestelnr) tellen als schatting (~, commissie uit de order × 1,21). Orders op een factuur tellen nooit dubbel.
- Andere kanalen: verkoopregels per artikel (bolId-regels nooit; Bol.com-regels alleen bij artikelen zonder Bol-data). Kosten van regels tellen onder Commissie.
- Inkoop: inkoopregels (retouren meegeteld); zonder regels stuks (jaren.inkoop) × inkoopprijs, gemarkeerd ~.
- Niets opgeslagen of gewijzigd. Tests: artikeloverzicht-test.mjs. Test-haak: overzichtTestHaak.
- Volgende: Stap 2 = uitklappen per artikel (verkooplijst per factuur/bestelnr, retour/creditering rood, afgetrokken van netto) na check gebruiker.

## v20261212u — HNVI-lezer via claude-proxy, rechten aanscherpen
- hnvi.js leest veilingfacturen via ai.js (claude-proxy, modelVoor('lezen')); onvolledige AI-regels worden geweigerd, fouten blijven zichtbaar.
- LET OP: er is in de app geen knop die importHNVIFactuur aanroept (al zo sinds het begin van de git-historie). Keuze bij de gebruiker.
- rls_aanscherpen.sql: gebruiker draait dit zelf in Supabase.
- Nog open: sign-ups en secret EIGENAAR_EMAIL controleren; logboek.sql nog niet gedraaid; CSP/SRI/SheetJS.

## v20261212v — knop 'Factuur inlezen (PDF)' op HNVI-pagina
- Knop + pdf-veld; voorbeeld met Annuleren/Importeren. Geïmporteerde loten gaan nu ook naar Supabase/wachtrij.
- Geen dubbelcontrole: dezelfde factuur twee keer importeren geeft dubbele loten.
- rls_aanscherpen.sql is door de gebruiker gedraaid (0/0); sign-ups uit en EIGENAAR_EMAIL ingesteld (gemeld door gebruiker).
- Audit punt 1 en 2: WACHTEN tot de gebruiker naar Opus 5.6 is overgeschakeld.

## v20261212w — KOR-meter op bruto-omzet (onderdeel 3)
- kor.js rekent los van de aangifte: Bol per maand uit factuur > bestellingen min retouren > bank (met melding). Hoofdstand na retouren, stand vóór retouren ernaast als waarschuwing. Opbouw per maand bij BTW en Jaarafsluiting.
- belasting.js is niet gewijzigd; winst en aangifte blijven gelijk.
- Besluiten gebruiker: retourcorrectie alleen vanaf 2026; doorlopend gemiddelde alleen als waarschuwing tonen (eerst boekhouder).
- Volgorde: 3 (klaar, wacht op oké) → 1 → 2. Vóór onderdeel 2 nog nodig: keuze 4 (privé-creditkaart A of B; was niet ingevuld).

## v20261212x — onderdeel 1: retouren in de inkoopkosten
- verkochtNetto() in belasting.js: verkocht − retour, alleen vanaf 2026 (RETOUR_VANAF); gebruikt door Belasting, aangifte en inkoopoverzicht.
- Artikelvenster: veld 'Retour, terug op de plank'; eindstand telt retour mee. Opslaan behoudt nu ean/bolVerwerkt (ging eerder verloren!); 'Leg vast' op Voorraad behoudt inkoop en retour.
- Jaarafsluiting vanaf 2026: begin + ingekocht − kosten − voorraad, melding naar beide kanten; doorlopend gemiddelde alleen als waarschuwing.
- Bol-facturen: stukken waarvoor Bol een andere periode teruggeeft worden overgeslagen met uitleg. Gebruiker moet bol-koppeling opnieuw uitrollen (Supabase draait een oudere versie).
- Wacht op oké gebruiker. Vóór onderdeel 2: keuze 4 (A of B) is nog steeds niet ingevuld.

## v20261212y — onderdeel 2: onafhankelijke balanscontrole
- balanscontrole.js: verwacht EV = begin + winst (aangifte) + privé ± kruisposten, facturen, bedrijfsmiddelen. Het verschil wordt getoond met oorzaken en nooit weggewerkt. Vanaf 2026.
- HNVI-loten staan op de balans. Privé betaalde kosten = keuze A (niet via Revolut): tellen als storting; staan ze op 1010, dan wordt dat gemeld.
- Balans: veld voor het echte Revolut-saldo (BTW_INSTELLINGEN.bankControle). Jaarafsluiting toont beide uitkomsten.
- De winst en aangifte zijn niet gewijzigd.
- Wacht op test gebruiker. Daarna open: doorlopend gemiddelde (boekhouder), Artikeloverzicht stap 2, audit punt 3 (CSP/SheetJS), punt 4 en 5.

## v20261212z — audit onderdeel 2 en 3
- HNVI PDF-import: factuurnummer wordt uitgelezen en bij het lot bewaard (ook in app_data hnvi_extra). Dubbele factuur (zelfde nummer of zelfde regels) wordt tegengehouden, met "Toch importeren".
- Verkoopfactuurnummers uniek over alle klanten; nummer van een verwijderde factuur wordt niet vanzelf hergebruikt; dubbele oude nummers worden gemeld; vraag om te bewaren vóór afdrukken/mailen.
- Factuurmaker: veld Leverdatum (leeg = factuurdatum), in voorbeeld en PDF. Oude facturen blijven ongewijzigd.
- Open: factuurmaker valt op telefoonbreedte rechts buiten beeld (bestond al). Volgende: onderdeel 1 (back-up/herstel), daarna 4 (scripts/CSP).

## v20261223a — audit onderdeel 1: volledige back-up en herstel
- volledige_backup.sql (zelf draaien in Supabase): export, proef, alles-of-niets herstel, veiligheidskopie. Vervangt maak_cloud_backup_voor en herstel_cloud_backup; cloud_backup.sql en cloud_herstel.sql niet meer los draaien.
- Administratie wordt vervangen; Bol-/webshopgegevens en bankinbox worden aangevuld (nooit gewist). Bonnetjes en banksessies blijven buiten schot.
- volledigebackup.js (Beheer: downloaden en terugzetten), herstelmarker.js (ruimt na herstel verouderde lokale kopieën op, op elk apparaat).
- Nieuwe tabel met user_id in Supabase? Voeg hem toe aan volledige_backup_tabellen(); de controle onderaan het script en het exportvenster melden het als dat vergeten is. Nieuwe lijst in app_data met lokale kopie? Voeg hem toe aan CLOUD_KOPIE in herstelmarker.js.
- Browserkopie (Opslagdiagnose) bevat geen inlogsessie of AI-sleutel meer. Factuur maken past op telefoonbreedte.
- Volgende: onderdeel 4 (SheetJS 0.20.3 en supabase-js lokaal, SRI, CSP).

## v20261223b — externe scripts (deel 1)
- Supabase 2.45.4 staat in lib/ (uit npm), niet meer van esm.sh.
- Content-Security-Policy in index.html. Nieuwe externe dienst of andere scriptversie? Daar toevoegen.
- pdf.js: isEvalSupported uit (bekend lek in 3.11.174).
- Nog open: SheetJS 0.20.3 (bestand van gebruiker nodig; 0.18.5 draait nog) en Chart.js, JSZip, pdf.js, Tesseract lokaal of met integrity-hashes.

## v20261223c — externe scripts (deel 2, audit afgerond)
- Chart.js 4.4.1, SheetJS 0.20.3, JSZip 3.10.1, pdf.js 3.11.174 en tesseract.js 5.1.1 staan in lib/.
- CDN's uit de Content-Security-Policy, behalve twee paden op cdn.jsdelivr.net: tesseract.js-core@v5.1.1 en @tesseract.js-data (bonnetjes lezen).
- Integrity-hashes niet meer nodig voor de eigen bestanden.
- Nog open: Tesseract-rekenkern en taalbestanden eventueel ook lokaal (extra download, toestemming nodig).

## v20261224a — algemene benamingen
- Alleen schermtekst: Veilingpartijen/kavels, Veiling-import (Excel), Grondstoffen, inkoop handelsvoorraad; bedrijfsnaam uit factuurinstellingen (merk.js).
- Ongewijzigd: tabellen, variabelen, rekeningnummers, opslagsleutels, back-upformaat, bankregels, AI-instructies, opgeslagen urencategorie.
- "HNVI" staat alleen nog bij het inlezen van de HNVI-factuur.
- Nog open: e-mails in Supabase-functies, app-iconen (letter X).
