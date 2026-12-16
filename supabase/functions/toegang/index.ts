// toegang — "Toegang aanvragen" op het inlogscherm, en het overzicht daarvan in Beheer.
//
//   POST { actie: "aanvraag", naam, email, reden, website, t }   PUBLIEK (geen login nodig)
//        -> bewaart de aanvraag in tabel toegang_aanvragen en mailt jou (EIGENAAR_EMAIL) via Resend
//   POST { actie: "bezoek" }                                      PUBLIEK: telt één anonieme bezoeker per dag (inlogscherm)
//   POST { actie: "bezoekers" }                                   alleen de eigenaar: aantallen per dag
//   POST { actie: "lijst" }                                       alleen de eigenaar (ingelogd, e-mail in EIGENAAR_EMAIL)
//   POST { actie: "afhandelen", id, status }                      alleen de eigenaar; status: open | afgehandeld | afgewezen
//
// Secrets:
//   EIGENAAR_EMAIL   (verplicht)   één of meer adressen, komma-gescheiden: hier komt de melding aan en alleen deze accounts
//                                  mogen de lijst zien. Staat dit niet ingesteld, dan worden aanvragen wel bewaard maar niet gemaild,
//                                  en de lijst is voor niemand bereikbaar.
//   RESEND_API_KEY   (voor de mail) dezelfde als bij weekoverzicht. Zonder eigen domein levert Resend alleen aan het adres
//                                  waarmee het Resend-account is aangemaakt.
//   TOEGANG_ZOUT     (verplicht voor de bezoekersteller) willekeurige geheime tekst voor de dagelijkse bezoekers-hash. Zonder dit
//                                  secret staat de teller uit (er wordt dan niets geregistreerd). Bij aanvragen is het optioneel.
//   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY staan er in Supabase al automatisch.
//
// Beveiliging van de publieke actie:
//   - Alleen vaste velden met lengtegrenzen; stuurtekens eruit; alles wordt HTML-veilig in de mail gezet.
//   - Verborgen spamveld (website) en minimumtijd (t) voor het invullen: bots krijgen een "ok" en er gebeurt niets.
//   - Per e-mailadres 2 aanvragen per 24 uur (de rest krijgt hetzelfde "ok", zodat niemand kan nagaan wie al heeft aangevraagd),
//     per IP-hash 3 en in totaal 20 per 24 uur (dan 429).
//   - Het IP-adres wordt niet bewaard, alleen een hash. De aanvrager krijgt zelf geen e-mail: de functie is geen mailrelay.
//   - Het antwoord is altijd hetzelfde, ook als er geen mail kon worden verstuurd; de aanvraag staat dan in Beheer.
//   - Eigen fouten zijn vaste meldingen; er komt nooit een secret of interne foutmelding in een antwoord of logregel.
//
// Uitrollen:  supabase functions deploy toegang --no-verify-jwt
// (--no-verify-jwt is nodig omdat bezoekers niet zijn ingelogd; de eigenaar-acties controleren de inlog zelf met auth.getUser().)

export const MAX_NAAM = 80;
export const MAX_EMAIL = 120;
export const MAX_REDEN = 600;
export const MAX_BODY_BYTES = 10 * 1024;
export const MIN_INVULTIJD_MS = 3000;
export const LIMIET_PER_EMAIL = 2;
export const LIMIET_PER_IP = 3;
export const LIMIET_TOTAAL = 20;
export const STATUSSEN = ["open", "afgehandeld", "afgewezen"];
export const MAX_BEZOEKERS_PER_DAG = 5000;
export const BEZOEK_DAGEN = 30;
/** Browsers die geen mensen zijn (zoekmachines, linkvoorbeelden, scripts, monitoring). Leeg of afgekapt = ook niet tellen. */
export const BOT = /bot|crawl|spider|slurp|preview|headless|phantom|lighthouse|monitor|uptime|pingdom|curl|wget|python|axios|java\/|go-http|okhttp|libwww|scrapy|fetch|facebookexternalhit|embedly|whatsapp|telegram|discord|slack/i;

const CORS = {
  "Access-Control-Allow-Origin": "https://xtenate-dot.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

// deno-lint-ignore no-explicit-any
type Json = Record<string, any>;

export type Aanvraag = { naam: string; email: string; reden: string; ip_hash: string };
export type Rij = Aanvraag & { id: string; gemaakt: string; status: string; mail_verzonden: boolean };

export type Afhankelijkheden = {
  env: (naam: string) => string | undefined;
  fetch: typeof fetch;
  nu: () => Date;
  /** E-mailadres van de ingelogde gebruiker, of null als niet (geldig) ingelogd. */
  gebruiker: (req: Request) => Promise<{ email: string | null } | null>;
  /** Het IP-adres van de bezoeker, voor de hash. */
  ip: (req: Request) => string;
  opslag: {
    tel: (sinds: string, filter: { email?: string; ip_hash?: string }) => Promise<number>;
    voegToe: (a: Aanvraag) => Promise<string | null>;
    zetMailStatus: (id: string, verzonden: boolean) => Promise<void>;
    lijst: () => Promise<Rij[]>;
    zetStatus: (id: string, status: string) => Promise<boolean>;
    /** Telt een bezoeker (hash) voor een dag; true = nieuw geteld. */
    registreerBezoek: (dag: string, bezoeker: string, max: number) => Promise<boolean>;
    bezoekersPerDag: (sindsDag: string) => Promise<{ dag: string; bezoekers: number }[]>;
  };
  /** Browsertype van de bezoeker, voor het filteren van bots en voor de hash. */
  userAgent?: (req: Request) => string;
};

function antwoord(body: Json, status = 200): Response {
  return new Response(JSON.stringify({ via: "toegang", ...body }), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}
function fout(status: number, code: string, bericht: string): Response {
  return antwoord({ ok: false, error: { code, message: bericht } }, status);
}

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** Stuurtekens eruit (ook regeleinden als `eenRegel`), spaties opgeschoond, begrensd. */
export function schoon(tekst: unknown, max: number, eenRegel = true): string {
  let t = typeof tekst === "string" ? tekst : "";
  // deno-lint-ignore no-control-regex
  t = eenRegel ? t.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ") : t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g, "").replace(/\r\n?/g, "\n");
  t = eenRegel ? t.replace(/\s+/g, " ") : t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n");
  return t.trim().slice(0, max);
}

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/;

/** Controleert en maakt de invoer schoon. */
export function controleerAanvraag(b: Json): { ok: true; naam: string; email: string; reden: string } | { ok: false; bericht: string } {
  const naam = schoon(b?.naam, MAX_NAAM);
  const email = schoon(b?.email, MAX_EMAIL).toLowerCase();
  const reden = schoon(b?.reden, MAX_REDEN, false);
  if (naam.length < 2) return { ok: false, bericht: "Vul je naam in." };
  if (!EMAIL.test(email)) return { ok: false, bericht: "Vul een geldig e-mailadres in." };
  if (reden.length < 3) return { ok: false, bericht: "Vertel kort waarvoor je toegang wilt." };
  return { ok: true, naam, email, reden };
}

export function eigenaars(tekst: string | undefined): string[] {
  return (tekst || "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => EMAIL.test(s));
}

async function hash(tekst: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tekst)));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export function mailInhoud(a: Aanvraag) {
  const onderwerp = `Toegang aanvragen: ${a.naam.slice(0, 40)}`;
  const html = `<div style="font-family:system-ui,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1c1c1c">
    <h2 style="margin:0 0 12px">Nieuwe aanvraag voor toegang</h2>
    <table style="border-collapse:collapse"><tr><td style="padding:2px 12px 2px 0;color:#666">Naam</td><td>${esc(a.naam)}</td></tr>
    <tr><td style="padding:2px 12px 2px 0;color:#666">E-mail</td><td>${esc(a.email)}</td></tr>
    <tr><td style="padding:2px 12px 2px 0;color:#666;vertical-align:top">Reden</td><td style="white-space:pre-wrap">${esc(a.reden)}</td></tr></table>
    <p style="margin-top:16px">Akkoord? Maak in Supabase een gebruiker aan: <strong>Authentication → Users → Add user → Create new user</strong>, met een wachtwoord en <em>Auto Confirm User</em> aan. Geef het wachtwoord zelf door; er gaat geen uitnodigingsmail uit.</p>
    <p style="color:#666;font-size:13px">Je kunt op dit bericht antwoorden: het antwoordadres is dat van de aanvrager. De aanvraag staat ook in de app onder Beheer, Toegangsaanvragen.</p></div>`;
  const tekst = `Nieuwe aanvraag voor toegang\n\nNaam: ${a.naam}\nE-mail: ${a.email}\nReden: ${a.reden}\n\nAkkoord? Supabase, Authentication, Users, Add user, Create new user (met wachtwoord en Auto Confirm User).`;
  return { onderwerp, html, tekst };
}

async function stuurMail(a: Aanvraag, naar: string[], d: Afhankelijkheden): Promise<boolean> {
  const sleutel = (d.env("RESEND_API_KEY") || "").trim();
  if (!sleutel || !naar.length) return false;
  const m = mailInhoud(a);
  // Per adres een eigen verzoek: Resend zonder eigen domein weigert adressen die niet bij het account horen, en dat mag de rest niet blokkeren.
  let gelukt = false;
  for (const adres of naar) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 10_000);
    try {
      const res = await d.fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: stop.signal,
        headers: { Authorization: `Bearer ${sleutel}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: "Xtenate Administratie <onboarding@resend.dev>", to: [adres], reply_to: a.email, subject: m.onderwerp, html: m.html, text: m.tekst }),
      });
      if (res.ok) gelukt = true;
    } catch { /* volgende adres */ } finally { clearTimeout(timer); }
  }
  return gelukt;
}

/** De dag in Nederland (jjjj-mm-dd), zodat een "dag" om middernacht Nederlandse tijd wisselt en niet om 1 of 2 uur 's nachts. */
export function dagNl(nu: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(nu);
}

/**
 * Eén anonieme bezoeker per dag tellen. Altijd hetzelfde, nietszeggende antwoord: de bezoeker merkt er niets van, en een bot leert niet
 * of hij is geteld. Zonder TOEGANG_ZOUT wordt er niets geregistreerd (de hash zou dan te raden zijn).
 */
async function bezoek(req: Request, d: Afhankelijkheden): Promise<Response> {
  const zout = (d.env("TOEGANG_ZOUT") || "").trim();
  const ua = (d.userAgent ? d.userAgent(req) : req.headers.get("user-agent") || "").slice(0, 200);
  if (!zout || !ua || BOT.test(ua)) return antwoord({ ok: true });
  const dag = dagNl(d.nu());
  try {
    const bezoeker = await hash(`${dag}|${d.ip(req)}|${ua}|${zout}`);
    await d.opslag.registreerBezoek(dag, bezoeker, MAX_BEZOEKERS_PER_DAG);
    return antwoord({ ok: true });
  } catch {
    return fout(500, "opslaan", "Registreren mislukt.");
  }
}

const GENERIEK_OK = () => antwoord({ ok: true, melding: "Bedankt, je aanvraag is verstuurd." });

async function aanvraag(b: Json, req: Request, d: Afhankelijkheden): Promise<Response> {
  // Spamveld ingevuld of te snel ingevuld: doen alsof het gelukt is, maar niets bewaren of mailen.
  if (typeof b.website === "string" && b.website.trim() !== "") return GENERIEK_OK();
  const t = Number(b.t);
  if (!Number.isFinite(t) || t < MIN_INVULTIJD_MS) return GENERIEK_OK();

  const c = controleerAanvraag(b);
  if (!c.ok) return fout(400, "ongeldig", c.bericht);

  const nu = d.nu();
  const sinds = new Date(nu.getTime() - 24 * 3600 * 1000).toISOString();
  const ip_hash = await hash(`${d.ip(req)}|${(d.env("TOEGANG_ZOUT") || "").trim()}`);

  try {
    // Eerst de limieten. Hetzelfde adres opnieuw: stil "ok" (geen aanwijzing wie al heeft aangevraagd).
    if ((await d.opslag.tel(sinds, { email: c.email })) >= LIMIET_PER_EMAIL) return GENERIEK_OK();
    if ((await d.opslag.tel(sinds, { ip_hash })) >= LIMIET_PER_IP) return fout(429, "te_veel", "Er zijn vandaag al veel aanvragen verstuurd. Probeer het morgen nog eens.");
    if ((await d.opslag.tel(sinds, {})) >= LIMIET_TOTAAL) return fout(429, "te_veel", "Er zijn vandaag al veel aanvragen verstuurd. Probeer het morgen nog eens.");

    const a: Aanvraag = { naam: c.naam, email: c.email, reden: c.reden, ip_hash };
    const id = await d.opslag.voegToe(a);
    if (!id) return fout(500, "opslaan", "Je aanvraag kon niet worden opgeslagen. Probeer het later opnieuw.");

    const verzonden = await stuurMail(a, eigenaars(d.env("EIGENAAR_EMAIL")), d);
    if (verzonden) await d.opslag.zetMailStatus(id, true).catch(() => {});
    return GENERIEK_OK();
  } catch {
    return fout(500, "opslaan", "Je aanvraag kon niet worden opgeslagen. Probeer het later opnieuw.");
  }
}

/** Alleen de eigenaar: ingelogd én in EIGENAAR_EMAIL. Is dat secret leeg, dan mag niemand (de lijst bevat persoonsgegevens). */
async function eigenaar(req: Request, d: Afhankelijkheden): Promise<Response | null> {
  const g = await d.gebruiker(req);
  if (!g) return fout(401, "niet_ingelogd", "Niet ingelogd.");
  if (!eigenaars(d.env("EIGENAAR_EMAIL")).includes(String(g.email || "").toLowerCase())) return fout(403, "niet_toegestaan", "Dit account mag dit niet.");
  return null;
}

/** De eigenlijke afhandeling; los van Deno, zodat hij te testen is. */
export async function behandel(req: Request, d: Afhankelijkheden): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return fout(405, "methode", "Alleen POST.");

  const tekst = await req.text();
  if (tekst.length > MAX_BODY_BYTES) return fout(413, "te_groot", "Het verzoek is te groot.");
  let b: Json;
  try { b = JSON.parse(tekst); } catch { return fout(400, "ongeldig", "Ongeldig verzoek."); }
  if (!b || typeof b !== "object" || Array.isArray(b)) return fout(400, "ongeldig", "Ongeldig verzoek.");

  switch (b.actie) {
    case "aanvraag":
      return await aanvraag(b, req, d);
    case "bezoek":
      return await bezoek(req, d);
    case "bezoekers": {
      const nee = await eigenaar(req, d);
      if (nee) return nee;
      try {
        const nu = d.nu();
        const sinds = dagNl(new Date(nu.getTime() - (BEZOEK_DAGEN - 1) * 86400000));
        const dagen = await d.opslag.bezoekersPerDag(sinds);
        return antwoord({ ok: true, teller_actief: !!(d.env("TOEGANG_ZOUT") || "").trim(), vandaag: dagNl(nu), dagen });
      } catch { return fout(500, "lezen", "De aantallen konden niet worden gelezen."); }
    }
    case "lijst": {
      const nee = await eigenaar(req, d);
      if (nee) return nee;
      try { return antwoord({ ok: true, aanvragen: (await d.opslag.lijst()).map(({ ip_hash: _weg, ...rest }) => rest) }); } catch { return fout(500, "lezen", "De lijst kon niet worden gelezen."); }
    }
    case "afhandelen": {
      const nee = await eigenaar(req, d);
      if (nee) return nee;
      if (typeof b.id !== "string" || !/^[0-9a-f-]{36}$/i.test(b.id) || !STATUSSEN.includes(b.status)) return fout(400, "ongeldig", "Ongeldig verzoek.");
      try { return (await d.opslag.zetStatus(b.id, b.status)) ? antwoord({ ok: true }) : fout(404, "onbekend", "Aanvraag niet gevonden."); } catch { return fout(500, "opslaan", "Opslaan mislukt."); }
    }
    default:
      return fout(400, "ongeldig", "Ongeldig verzoek.");
  }
}

/**
 * Het toegangspunt, los van Deno zodat het te testen is. Het preflight-verzoek (OPTIONS) wordt als eerste en zonder iets anders
 * beantwoord: de browser verstuurt het vóór elke aanvraag, en als dat geen 2xx krijgt, wordt de echte aanvraag nooit verstuurd
 * ("CORS policy: ... does not have HTTP ok status"). Het mag dus nooit afhangen van secrets, imports of de database.
 */
export async function dien(req: Request, bouw: () => Afhankelijkheden): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  try {
    return await behandel(req, bouw());
  } catch {
    // Geen err.message in het antwoord: de catch-all lekt geen interne details.
    return fout(500, "onverwacht", "Onverwachte fout.");
  }
}

// ─── Deno / Supabase ───────────────────────────────────────────────────────

// deno-lint-ignore no-explicit-any
const DenoGlobal = (globalThis as any).Deno;

if (DenoGlobal && typeof DenoGlobal.serve === "function") {
  const TABEL = "toegang_aanvragen";
  // De clients worden pas gemaakt als er echt iets mee moet gebeuren (en dan maar één keer), nooit al bij het starten van een verzoek.
  // deno-lint-ignore no-explicit-any
  let beheerClient: any = null;
  // deno-lint-ignore no-explicit-any
  const beheer = async (): Promise<any> => {
    if (!beheerClient) {
      const { createClient } = await import("jsr:@supabase/supabase-js@2");
      beheerClient = createClient(DenoGlobal.env.get("SUPABASE_URL")!, DenoGlobal.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    }
    return beheerClient;
  };

  DenoGlobal.serve((req: Request) => dien(req, () => ({
    env: (n) => DenoGlobal.env.get(n),
    fetch,
    nu: () => new Date(),
    userAgent: (r) => r.headers.get("user-agent") || "",
    ip: (r) => (r.headers.get("cf-connecting-ip") || (r.headers.get("x-forwarded-for") || "").split(",")[0] || "onbekend").trim(),
    gebruiker: async (r) => {
      const { createClient } = await import("jsr:@supabase/supabase-js@2");
      const supabase = createClient(DenoGlobal.env.get("SUPABASE_URL")!, DenoGlobal.env.get("SUPABASE_ANON_KEY")!, {
        global: { headers: { Authorization: r.headers.get("Authorization") ?? "" } },
        auth: { persistSession: false },
      });
      const { data, error } = await supabase.auth.getUser();
      return error || !data?.user ? null : { email: data.user.email ?? null };
    },
    opslag: {
      tel: async (sinds, f) => {
        let q = (await beheer()).from(TABEL).select("id", { count: "exact", head: true }).gte("gemaakt", sinds);
        if (f.email) q = q.eq("email", f.email);
        if (f.ip_hash) q = q.eq("ip_hash", f.ip_hash);
        const { count, error } = await q;
        if (error) throw error;
        return count ?? 0;
      },
      voegToe: async (a) => {
        const { data, error } = await (await beheer()).from(TABEL).insert(a).select("id").single();
        if (error) throw error;
        return data?.id ?? null;
      },
      zetMailStatus: async (id, verzonden) => { await (await beheer()).from(TABEL).update({ mail_verzonden: verzonden }).eq("id", id); },
      lijst: async () => {
        const { data, error } = await (await beheer()).from(TABEL).select("id,gemaakt,naam,email,reden,ip_hash,status,mail_verzonden").order("gemaakt", { ascending: false }).limit(50);
        if (error) throw error;
        return data ?? [];
      },
      registreerBezoek: async (dag, bezoeker, max) => {
        const { data, error } = await (await beheer()).rpc("registreer_bezoek", { p_dag: dag, p_bezoeker: bezoeker, p_max: max });
        if (error) throw error;
        return data === true;
      },
      bezoekersPerDag: async (sindsDag) => {
        const { data, error } = await (await beheer()).from("bezoeken_dag").select("dag,bezoekers").gte("dag", sindsDag).order("dag", { ascending: true });
        if (error) throw error;
        return data ?? [];
      },
      zetStatus: async (id, status) => {
        const { data, error } = await (await beheer()).from(TABEL).update({ status }).eq("id", id).select("id");
        if (error) throw error;
        return !!data?.length;
      },
    },
  })));
}
