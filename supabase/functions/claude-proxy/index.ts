// claude-proxy — stuurt een verzoek van de app door naar Anthropic (Claude), met de API-sleutel als Supabase-secret.
//
//   POST /claude-proxy   body: { model, max_tokens, system?, messages }   -> het antwoord van Anthropic (JSON)
//   POST /claude-proxy   body: { proef: true }                            -> { ok: true } als alles goed staat; roept Anthropic NIET aan
//
// Secrets:
//   ANTHROPIC_API_KEY  (verplicht)  jouw sleutel van console.anthropic.com
//   EIGENAAR_EMAIL     (optioneel)  één of meer e-mailadressen, komma-gescheiden; alleen die accounts mogen deze functie gebruiken
//                                   (net als bij bol-koppeling en weekoverzicht)
//
// Beveiliging:
//   - Alleen ingelogde gebruikers: de gebruiker komt uit auth.getUser() op de doorgegeven JWT, niet uit de body.
//   - Alleen de modellen hieronder. Deze lijst moet gelijk blijven aan STANDAARD_MODELLEN in ai.js (de app-test controleert dat).
//   - Alleen model, max_tokens, system en messages gaan door; geen andere velden, geen eigen URL, geen headers van de browser.
//   - De sleutel komt nooit in een antwoord of logregel terecht. Eigen fouten zijn vaste meldingen met een code.
//
// Uitrollen:  supabase functions deploy claude-proxy --no-verify-jwt
// (--no-verify-jwt is veilig: de functie controleert de inlog zelf met auth.getUser(), zoals bank-koppeling.)

export const TOEGESTANE_MODELLEN = ["claude-sonnet-5-5", "claude-haiku-5-5"];
export const MAX_TOKENS = 8000;
export const MAX_BODY_BYTES = 30 * 1024 * 1024;
const TIJDBUDGET_MS = 120_000;
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

const CORS = {
  "Access-Control-Allow-Origin": "https://xtenate-dot.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

// deno-lint-ignore no-explicit-any
type Json = Record<string, any>;

export type Afhankelijkheden = {
  /** E-mailadres van de ingelogde gebruiker, of null als niet (geldig) ingelogd. */
  gebruiker: (req: Request) => Promise<{ email: string | null } | null>;
  env: (naam: string) => string | undefined;
  fetch: typeof fetch;
};

function antwoord(body: Json, status = 200): Response {
  return new Response(JSON.stringify({ via: "claude-proxy", ...body }), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function fout(status: number, code: string, bericht: string): Response {
  return antwoord({ error: { type: "proxy_fout", code, message: bericht } }, status);
}

/** Optionele afscherming, zelfde regel als bol-koppeling: niet ingesteld = iedereen die is ingelogd. */
function toegestaan(email: string | null | undefined, lijstTekst: string | undefined): boolean {
  const lijst = (lijstTekst || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return !lijst.length || lijst.includes(String(email || "").toLowerCase());
}

/** Controleert het verzoek en geeft alleen de toegestane velden terug, of een foutmelding. */
export function schoonVerzoek(b: Json): { ok: true; body: Json } | { ok: false; code: string; bericht: string } {
  if (!b || typeof b !== "object") return { ok: false, code: "ongeldig_verzoek", bericht: "Ongeldig verzoek." };
  if (!TOEGESTANE_MODELLEN.includes(String(b.model))) {
    return { ok: false, code: "model_niet_toegestaan", bericht: `Model niet toegestaan: ${String(b.model).slice(0, 60)}. Toegestaan: ${TOEGESTANE_MODELLEN.join(", ")}.` };
  }
  if (!Array.isArray(b.messages) || !b.messages.length) return { ok: false, code: "ongeldig_verzoek", bericht: "Geen berichten meegegeven." };
  const maxTokens = Math.min(MAX_TOKENS, Math.max(1, Math.floor(Number(b.max_tokens) || 1500)));
  const body: Json = { model: b.model, max_tokens: maxTokens, messages: b.messages };
  if (typeof b.system === "string" && b.system) body.system = b.system;
  return { ok: true, body };
}

/** De eigenlijke afhandeling; los van Deno, zodat hij te testen is. */
export async function behandel(req: Request, d: Afhankelijkheden): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return fout(405, "methode", "Alleen POST.");

  const gebruiker = await d.gebruiker(req);
  if (!gebruiker) return fout(401, "niet_ingelogd", "Niet ingelogd.");
  if (!toegestaan(gebruiker.email, d.env("EIGENAAR_EMAIL"))) {
    return fout(403, "niet_toegestaan", "Dit account mag deze functie niet gebruiken.");
  }
  const sleutel = (d.env("ANTHROPIC_API_KEY") || "").trim();
  if (!sleutel) return fout(500, "geen_sleutel", "In Supabase is nog geen secret ANTHROPIC_API_KEY ingesteld.");

  const tekst = await req.text();
  if (tekst.length > MAX_BODY_BYTES) return fout(413, "te_groot", "Het verzoek is te groot.");
  let b: Json;
  try { b = JSON.parse(tekst); } catch { return fout(400, "ongeldig_verzoek", "Ongeldig verzoek."); }

  // Alleen testen of alles goed staat; er gaat niets naar Anthropic.
  if (b && b.proef === true) return antwoord({ ok: true, proef: true, modellen: TOEGESTANE_MODELLEN });

  const schoon = schoonVerzoek(b);
  if (!schoon.ok) return fout(400, schoon.code, schoon.bericht);

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIJDBUDGET_MS);
  try {
    const res = await d.fetch(ANTHROPIC_URL, {
      method: "POST",
      signal: stop.signal,
      headers: { "Content-Type": "application/json", "x-api-key": sleutel, "anthropic-version": "2023-06-01" },
      body: JSON.stringify(schoon.body),
    });
    let data: Json = {};
    try { data = await res.json(); } catch { /* geen json */ }
    // Anthropic-fouten gaan met hun eigen status door, zodat de app dezelfde meldingen kan tonen als bij een lokale sleutel.
    // Het bericht van Anthropic bevat nooit onze sleutel; toch geven we alleen type en message door.
    if (!res.ok) return antwoord({ error: { type: String(data?.error?.type || "anthropic_fout"), message: String(data?.error?.message || "").slice(0, 300) } }, res.status);
    return antwoord(data, 200);
  } catch (e) {
    const afgebroken = (e as Error)?.name === "AbortError";
    return fout(afgebroken ? 504 : 502, afgebroken ? "tijd" : "anthropic_onbereikbaar", afgebroken ? "Anthropic antwoordde niet op tijd." : "Anthropic is niet bereikbaar.");
  } finally { clearTimeout(timer); }
}

// ─── Deno / Supabase ───────────────────────────────────────────────────────

// deno-lint-ignore no-explicit-any
const DenoGlobal = (globalThis as any).Deno;

if (DenoGlobal && typeof DenoGlobal.serve === "function") {
  DenoGlobal.serve(async (req: Request) => {
    try {
      return await behandel(req, {
        env: (n) => DenoGlobal.env.get(n),
        fetch,
        gebruiker: async (r) => {
          const { createClient } = await import("jsr:@supabase/supabase-js@2");
          const supabase = createClient(DenoGlobal.env.get("SUPABASE_URL")!, DenoGlobal.env.get("SUPABASE_ANON_KEY")!, {
            global: { headers: { Authorization: r.headers.get("Authorization") ?? "" } },
            auth: { persistSession: false },
          });
          const { data, error } = await supabase.auth.getUser();
          return error || !data?.user ? null : { email: data.user.email ?? null };
        },
      });
    } catch {
      // Geen err.message in het antwoord: de catch-all lekt geen interne details.
      return fout(500, "onverwacht", "Onverwachte fout.");
    }
  });
}
