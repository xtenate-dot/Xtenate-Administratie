# claude-proxy installeren (AI zonder sleutel in de browser)

De functie `supabase/functions/claude-proxy/index.ts` stuurt AI-verzoeken van de app door naar Anthropic. Je API-sleutel staat dan alleen als secret in Supabase, niet meer per apparaat in de browser.

## 1. Secret zetten
Dashboard: Project → **Edge Functions** → **Secrets** → *Add new secret*
- Naam: `ANTHROPIC_API_KEY`  Waarde: je sleutel (begint met `sk-ant-`, van console.anthropic.com)
- Optioneel: `EIGENAAR_EMAIL` = jouw inlog-e-mailadres (meer adressen gescheiden door komma's). Alleen die accounts mogen de functie gebruiken. Dit secret gebruiken bol-koppeling en weekoverzicht ook.

Of met de CLI: `supabase secrets set ANTHROPIC_API_KEY=sk-ant-...`

## 2. Functie uitrollen
Met de CLI, vanuit de map van de repo: `supabase functions deploy claude-proxy --no-verify-jwt`
(`--no-verify-jwt` is veilig: de functie controleert de inlog zelf met `auth.getUser()`.)
Of in het dashboard: Edge Functions → *Deploy a new function* → naam `claude-proxy` → inhoud van `index.ts` plakken → in de instellingen "Verify JWT" uit.

## 3. Testen
App → Beheer → AI (Claude) → **Supabase-verbinding testen**. Je ziet ✅ als alles klopt, anders wat er ontbreekt (niet ingelogd, functie niet uitgerold, secret ontbreekt).
Daarna werkt AI op laptop en telefoon zonder lokale sleutel (AI-hulp aan zetten blijft per apparaat). Een lokale sleutel blijft als terugval; bij "Weg naar Claude" kun je ook alleen de lokale sleutel kiezen.

## Toegestane modellen
`claude-sonnet-5-5` en `claude-haiku-5-5` (gelijk aan `STANDAARD_MODELLEN` in `ai.js`). Verander je een model in `ai.js`, pas dan ook `TOEGESTANE_MODELLEN` in de functie aan en rol opnieuw uit.
