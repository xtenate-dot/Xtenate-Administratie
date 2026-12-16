# Toegang aanvragen installeren (inlogscherm + melding naar jou)

Het tabje "Registreren" is vervangen door **Toegang aanvragen**. Wie dat invult, komt in een lijst in Beheer en jij krijgt een e-mail. Er wordt niets automatisch aangemaakt: jij maakt het account zelf aan.

Je doet drie dingen in Supabase: de tabel maken, de functie uitrollen en controleren dat de secrets er staan.

## 1. Tabel maken (SQL)
Dashboard → **SQL Editor** → plak de inhoud van `toegang_aanvragen.sql` → Run.
Onderaan geeft het een controle: `rls_aan = true` en `policies = 0`. Dat is de bedoeling: alleen de functie kan de tabel lezen en schrijven, de browser niet.

## 2. Secrets controleren
Dashboard → **Edge Functions → Secrets**:
- `EIGENAAR_EMAIL` = jouw inlogadres (meer adressen met komma's ertussen). **Hier komt de melding aan**, en alleen deze accounts zien de lijst.
- `RESEND_API_KEY` = dezelfde als bij het weekoverzicht.
- Optioneel: `TOEGANG_ZOUT` = een willekeurige tekst, voor de IP-hash.

**Let op, Resend zonder eigen domein:** Resend levert dan alleen aan het adres waarmee jouw Resend-account is aangemaakt. Staat dat adres niet in `EIGENAAR_EMAIL`, dan komt de mail niet aan. Je ziet dat in Beheer: bij een aanvraag staat dan ⚠️ ("mailmelding niet verstuurd"). De aanvraag zelf gaat niet verloren, die staat altijd in de lijst. Los het op door in `EIGENAAR_EMAIL` het adres van je Resend-account op te nemen, of door in Resend een eigen domein te koppelen.
Checken: komt het weekoverzicht bij je binnen op het adres uit `EIGENAAR_EMAIL`? Dan is alles goed.

## 3. Functie uitrollen
CLI, vanuit de map van de repo:

    supabase functions deploy toegang --no-verify-jwt

Of in het dashboard: Edge Functions → *Deploy a new function* → naam `toegang` → plak de inhoud van `supabase/functions/toegang/index.ts` → in de instellingen **Verify JWT uit**.

`--no-verify-jwt` is hier nodig omdat bezoekers niet zijn ingelogd. De functie beschermt zichzelf: vaste velden met lengtegrenzen, een spamval, maximaal 2 aanvragen per e-mailadres, 3 per IP en 20 in totaal per 24 uur, en de lijst is alleen voor `EIGENAAR_EMAIL`.

## 4. Testen
1. Open de app in een privévenster (niet ingelogd) → **Geen account? Toegang aanvragen** → vul het formulier in → verstuur. Je ziet "Bedankt, je aanvraag is verstuurd."
2. Check je mailbox. Je kunt direct antwoorden aan de aanvrager.
3. Log in → **Beheer → Geavanceerd → Toegang → Toegangsaanvragen**: de aanvraag staat erin. Markeer hem als afgehandeld of afgewezen.
4. Deze moet nu niets meer opleveren: een tweede aanvraag met hetzelfde e-mailadres (de bezoeker ziet hetzelfde "bedankt", maar er komt geen tweede rij).

## Een account aanmaken voor iemand (zoals je broertje)
Er gaat geen uitnodigingsmail uit; de app heeft geen scherm om via een link een wachtwoord in te stellen.
1. Supabase → **Authentication → Users → Add user → Create new user**.
2. Vul e-mailadres en een wachtwoord in en zet **Auto Confirm User** aan.
3. Geef het wachtwoord zelf door (en laat die persoon het later zelf kunnen wijzigen als je dat wilt).

Bij de eerste login van een account dat minder dan 14 dagen oud is zet de app automatisch de **basisgegevens** klaar (een generiek grootboek, rekeningen en groepen), met dezelfde veilige functie als vroeger bij Registreren. Je eigen account is oud en wordt nooit aangeraakt; bestaande gegevens worden nooit overschreven.

Let op: de AI-functie, de Bol-koppeling en het weekoverzicht zijn afgeschermd met `EIGENAAR_EMAIL`. Een extra account kan die dus niet gebruiken, tenzij je zijn adres daar ook bij zet.

## Controleren of de functie bereikbaar is (CORS)
De browser stuurt vóór het formulier eerst een "preflight" (OPTIONS) en verstuurt het formulier alleen als dat een 2xx-antwoord geeft. Test dat zo, in een terminal (vervang `<project>` door `wmnqtukxwzbzmkmxdxrt`):

    curl -i -X OPTIONS https://<project>.supabase.co/functions/v1/toegang \
      -H "Origin: https://xtenate-dot.github.io" \
      -H "Access-Control-Request-Method: POST" \
      -H "Access-Control-Request-Headers: content-type,apikey"

Goed is: `HTTP/2 204` en een regel `access-control-allow-origin: https://xtenate-dot.github.io`.
- `401`: **Verify JWT** staat nog aan voor deze functie (uitzetten, of opnieuw uitrollen met `--no-verify-jwt`).
- `404`: de functie heet niet precies `toegang`, of is niet uitgerold.
- `500`: de uitgerolde code is niet de nieuwste; rol `supabase/functions/toegang/index.ts` opnieuw uit. Kijk anders bij Edge Functions → toegang → Logs.
Staat `access-control-allow-origin` er niet bij, of ziet de browser een ander adres als herkomst dan `https://xtenate-dot.github.io` (bijvoorbeeld een eigen domein)? Dan moet `Access-Control-Allow-Origin` bovenin de functie hetzelfde worden als dat adres.

## Als iets niet werkt
- *"Aanvragen is nu niet mogelijk"* op het inlogscherm: de functie is nog niet uitgerold, of de tabel ontbreekt.
- Beheer meldt *"De functie toegang is nog niet uitgerold"*: stap 3.
- Beheer meldt *"Dit account staat niet in het secret EIGENAAR_EMAIL"*: stap 2.
- Geen mail, wel ⚠️ in de lijst: zie de opmerking over Resend bij stap 2.

---

# Bezoekersteller (Stap 4b)

Een eigen, anonieme teller voor het inlogscherm, in dezelfde functie `toegang`. Geen scripts van derden, geen cookies, geen cookiebanner nodig. Je ziet het in **Beheer → Geavanceerd → Toegang → Bezoekers**.

## Wat wordt er geteld, en wat bewaard?
- Alleen bezoekers van het **inlogscherm die nog niet zijn ingelogd**. Jouw eigen gebruik van de app telt dus niet mee, en ook niet wat je op `localhost` doet.
- Eén bezoeker telt **één keer per dag**. Iemand die op twee dagen komt, telt twee keer; er is geen manier om iemand over dagen heen te herkennen, dat is de bedoeling.
- Niet geteld: bots en linkvoorbeelden, en bezoekers met "Do Not Track" of Global Privacy Control aan.
- Bewaard wordt per dag alleen het **aantal**. Om dubbel tellen te voorkomen staat er kort een hash (SHA-256 van dag, IP-adres, browsertype en jouw geheime zout). Het IP-adres zelf wordt nooit bewaard, de hash wisselt elke dag, en hashes ouder dan 2 dagen worden automatisch gewist.
- Op het inlogscherm staat een regel: "Bezoeken worden anoniem geteld, zonder cookies."

Privacy in het kort: er wordt niets op het apparaat van de bezoeker opgeslagen en er worden geen persoonsgegevens bewaard die langer dan 2 dagen bestaan. Een IP-adres dat tijdelijk wordt gehasht blijft in juridische zin een persoonsgegeven, maar het risico is laag. Ik ben geen jurist; twijfel je, vraag het dan na.

## Installeren
1. **SQL**: plak `bezoekers.sql` in de SQL Editor en voer uit. Onderaan zie je een controle: beide tabellen `rls_aan = true` en `policies = 0`, en `anon_mag = false`, `ingelogd_mag = false`, `functie_mag = true`.
2. **Secret `TOEGANG_ZOUT`** zetten (Edge Functions → Secrets): een lange willekeurige tekst, bijvoorbeeld uit `openssl rand -hex 24`. **Zonder dit secret staat de teller uit**; dan wordt er niets geregistreerd. Verander je het zout later, dan telt een bezoeker die dag eenmalig dubbel.
3. **Functie opnieuw uitrollen**: `supabase functions deploy toegang --no-verify-jwt`.
4. De pagina ververst zich pas na een harde refresh (Ctrl/Cmd+Shift+R), omdat het inlogscherm nieuwe code krijgt.

## Testen
1. Open de app in een **privévenster** (niet ingelogd, "Do Not Track" uit) → je ziet het inlogscherm.
2. Log in → **Beheer → Geavanceerd → Toegang → Bezoekers**: vandaag staat op 1.
3. Ververs het privévenster nog eens: nog steeds 1 (zelfde bezoeker, zelfde dag).
4. Meldt het venster dat de teller uit staat, dan ontbreekt `TOEGANG_ZOUT`. Staat er "nog niet uitgerold", dan is stap 3 nog niet gedaan of staat de tabel er niet.
