// Supabase Edge Function: beheer van ploegaccounts vanuit het portaal.
// Alleen een ingelogde BEHEERDER mag deze functie gebruiken.
//   action "status": geeft per lid de accountstatus (geen / uitgenodigd / actief).
//   action "invite": nodigt een lid uit per e-mail en zet zijn profiel klaar.
//
// Zet Verify JWT op OFF (anders blokkeert de preflight). De functie controleert zélf — uit de
// meegestuurde Authorization-header — of de aanroeper een ingelogde beheerder is, dus het blijft
// dicht. SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY worden automatisch
// geïnjecteerd. Optioneel: PORTAL_URL (redirect na uitnodiging).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.47.10";
import webpush from "npm:web-push@3.6.7";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const PORTAL = Deno.env.get("PORTAL_URL") ?? "https://brandweernieuwbeijerland.nl/";
// Gedeeld geheim waarmee de pg_cron-jobs de verjaardagspush mogen aanroepen (geen login).
const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";

// Web push (VAPID). De private sleutel staat als secret in Supabase; de publieke matcht die in config.js.
const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC") ?? "";
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:info@brandweernieuwbeijerland.nl";
if (VAPID_PUBLIC && VAPID_PRIVATE) {
  try { webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE); } catch { /* ongeldige sleutel: push stil uit */ }
}

// Geldige doelgroep-kolommen op 'leden' (voorkomt dat een rare doelgroep een kolom-select breekt).
const KWAL_KOLOMMEN = new Set([
  "bevelvoerder", "chauffeur_ts", "manschap", "chauffeur_veb", "verkenner_veb",
  "asp_manschap", "oefenleider", "wedstrijdploeg", "nieuwsbeheer",
]);

// Stuur een web-push naar een doelgroep. doelgroep = ["iedereen"] of een lijst kwalificatie-kolommen.
// Resolve: kwalificatie -> leden (e-mail) -> auth-uid -> push_abonnement. Verlopen abonnementen (404/410)
// worden opgeruimd. Best-effort: fouten stoppen de hoofdactie nooit.
async function stuurPush(
  admin: ReturnType<typeof createClient>,
  doelgroep: string[],
  payload: { title: string; body: string; url?: string; tag?: string },
  opties?: { alleenEmails?: string[] },
): Promise<{ verstuurd: number; opgeruimd: number }> {
  let verstuurd = 0, opgeruimd = 0;
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) return { verstuurd, opgeruimd };
  try {
    const { data: abos } = await admin
      .from("push_abonnement").select("id,user_id,endpoint,p256dh,auth");
    if (!abos || !abos.length) return { verstuurd, opgeruimd };

    const alleenEmails = opties?.alleenEmails;
    const iedereen = (!doelgroep.length || doelgroep.includes("iedereen")) && !(alleenEmails && alleenEmails.length);
    let toegestaneUids: Set<string> | null = null;
    if (alleenEmails && alleenEmails.length) {
      // Alleen naar specifieke personen (bijv. de jarige zelf): e-mail -> auth-uid.
      toegestaneUids = new Set<string>();
      const wens = new Set(alleenEmails.map((e) => e.toLowerCase()));
      const { data: lijst } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      for (const u of lijst?.users ?? []) {
        if (u.email && wens.has(u.email.toLowerCase())) toegestaneUids.add(u.id);
      }
    } else if (!iedereen) {
      const kols = doelgroep.filter((k) => KWAL_KOLOMMEN.has(k));
      toegestaneUids = new Set<string>();
      if (kols.length) {
        // leden die minstens één van de doelgroep-kwalificaties hebben
        const { data: leden } = await admin.from("leden").select("email," + kols.join(","));
        const emails = new Set<string>();
        for (const l of (leden ?? []) as Record<string, unknown>[]) {
          if (kols.some((k) => l[k] === true) && l.email) emails.add(String(l.email).toLowerCase());
        }
        if (emails.size) {
          // e-mail -> auth-uid
          const { data: lijst } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
          for (const u of lijst?.users ?? []) {
            if (u.email && emails.has(u.email.toLowerCase())) toegestaneUids.add(u.id);
          }
        }
      }
    }

    const payloadStr = JSON.stringify({
      title: payload.title, body: payload.body,
      url: payload.url ?? PORTAL, tag: payload.tag ?? "nbl",
    });
    const verlopen: number[] = [];
    await Promise.all(abos.map(async (a) => {
      if (toegestaneUids && !toegestaneUids.has(String(a.user_id))) return;
      try {
        await webpush.sendNotification(
          { endpoint: String(a.endpoint), keys: { p256dh: String(a.p256dh), auth: String(a.auth) } },
          payloadStr,
        );
        verstuurd++;
      } catch (e) {
        const code = (e as { statusCode?: number })?.statusCode;
        if (code === 404 || code === 410) verlopen.push(Number(a.id));
      }
    }));
    if (verlopen.length) {
      await admin.from("push_abonnement").delete().in("id", verlopen);
      opgeruimd = verlopen.length;
    }
  } catch { /* push is best-effort */ }
  return { verstuurd, opgeruimd };
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

// VP-naam "Achternaam,tussenvoegsel,Voornaam,Initialen" -> "voornaam tussenvoegsel achternaam", genormaliseerd
function normNaam(s: string): string {
  return (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z\s-]/g, "").replace(/\s+/g, " ").trim();
}
function vpVolledigeNaam(userName: string): string {
  const p = (userName || "").split(",").map((x) => x.trim());
  const [achter = "", tussen = "", voor = ""] = p;
  return [voor, tussen, achter].filter(Boolean).join(" ");
}

// korte, deelbare code (8 tekens, geen verwarrende 0/O/1/l)
function korteCode(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const b = new Uint8Array(8); crypto.getRandomValues(b);
  return Array.from(b, (x) => abc[x % abc.length]).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(URL, SERVICE, { auth: { persistSession: false } });

  let body: { action?: string; id?: number; via?: string; code?: string; rij?: Record<string, unknown>;
    incident?: Record<string, unknown>; deelnemers?: Array<Record<string, unknown>>;
    incidenten?: Array<Record<string, unknown>>; opkomst?: Array<Record<string, unknown>>;
    mededeling?: Record<string, unknown>; agenda?: Record<string, unknown>; aantal?: number; secret?: string; moment?: string } = {};
  try { body = await req.json(); } catch { /* status mag zonder body */ }
  const action = body.action ?? "status";

  // --- Publieke actie: een gedeelde invite-code verzilveren (GEEN login vereist) ---
  // Het portaal roept dit pas aan bij een knopdruk van de uitgenodigde, dus een link-preview
  // (WhatsApp, mailscanner) die de pagina vooraf ophaalt verbruikt het token niet.
  if (action === "claim") {
    const code = String(body.code ?? "").trim();
    if (!code) return json({ ok: false, error: "Geen code." }, 400);
    const { data: inv } = await admin.from("invites").select("token_hash,type").eq("code", code).maybeSingle();
    if (!inv) return json({ ok: false, error: "Deze link is ongeldig of al gebruikt." }, 404);
    await admin.from("invites").delete().eq("code", code); // code is eenmalig
    return json({ ok: true, token_hash: inv.token_hash, type: inv.type });
  }

  // --- Systeemactie: verjaardagspush, aangeroepen door pg_cron met de service_role-sleutel (GEEN login) ---
  if (action === "verjaardag_push") {
    const authz = req.headers.get("Authorization") ?? "";
    const okBearer = !!SERVICE && authz === `Bearer ${SERVICE}`;
    const okSecret = !!CRON_SECRET && String(body.secret ?? "") === CRON_SECRET;
    if (!okBearer && !okSecret) {
      return json({ ok: false, error: "unauthorized" }, 401);
    }
    const moment = body.moment === "jarige" ? "jarige" : "iedereen";
    // Dag + maand in Amsterdamse tijd (zomer-/wintertijd veilig).
    const ams = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Amsterdam" }));
    const dag = ams.getDate(), maand = ams.getMonth() + 1;
    const { data: jar } = await admin.from("leden")
      .select("naam,voornaam,email,geboortedag,geboortemaand,actief")
      .eq("geboortedag", dag).eq("geboortemaand", maand);
    const lijst = ((jar ?? []) as Record<string, unknown>[]).filter((j) => j.actief !== false);
    if (!lijst.length) return json({ ok: true, jarigen: 0, verstuurd: 0 });

    const voornaam = (j: Record<string, unknown>) =>
      String(j.voornaam || String(j.naam || "").split(" ")[0] || j.naam || "").trim();

    let verstuurd = 0;
    if (moment === "jarige") {
      // 00:01 — de jarige zelf, namens de ploeg.
      for (const j of lijst) {
        const email = j.email ? String(j.email) : "";
        if (!email) continue;
        const r = await stuurPush(admin, ["iedereen"], {
          title: "🎉 Gefeliciteerd!",
          body: "Gefeliciteerd met je verjaardag! Namens de hele ploeg een fijne dag 🚒🎂",
          tag: "verjaardag-jarige",
        }, { alleenEmails: [email] });
        verstuurd += r.verstuurd;
      }
    } else {
      // 07:00 — iedereen, met het verzoek om te feliciteren.
      const namen = lijst.map(voornaam).filter(Boolean);
      const wie = namen.length <= 1
        ? (namen[0] ?? "Een lid")
        : namen.slice(0, -1).join(", ") + " en " + namen[namen.length - 1];
      const tekst = namen.length <= 1
        ? `${wie} is vandaag jarig — feliciteer hem of haar! 🎉`
        : `${wie} zijn vandaag jarig — feliciteer ze! 🎉`;
      const r = await stuurPush(admin, ["iedereen"], {
        title: "🎂 Jarig vandaag", body: tekst, tag: "verjaardag-iedereen",
      });
      verstuurd += r.verstuurd;
    }
    return json({ ok: true, jarigen: lijst.length, verstuurd });
  }

  // --- Systeemactie: P2000-poller, aangeroepen door pg_cron (GEEN login) ---
  if (action === "p2000_poll") {
    const authz = req.headers.get("Authorization") ?? "";
    const okBearer = !!SERVICE && authz === `Bearer ${SERVICE}`;
    const okSecret = !!CRON_SECRET && String(body.secret ?? "") === CRON_SECRET;
    if (!okBearer && !okSecret) return json({ ok: false, error: "unauthorized" }, 401);

    const { data: cfg } = await admin.from("p2000_config").select("dashpatch_key").eq("id", 1).maybeSingle();
    const DASH_KEY = (cfg as { dashpatch_key?: string } | null)?.dashpatch_key ?? "";
    if (!DASH_KEY) return json({ ok: false, error: "geen dashpatch_key" }, 500);

    const { data: caps } = await admin.from("p2000_capcodes").select("capcode,maakt_uitruk,maakt_concept,actief").eq("actief", true);
    const capList = (caps ?? []) as Array<{ capcode: string; maakt_uitruk: boolean; maakt_concept: boolean }>;
    if (!capList.length) return json({ ok: true, capcodes: 0, nieuw: 0, gepusht: 0 });
    const triggerCaps = new Set(capList.filter((c) => c.maakt_uitruk).map((c) => String(c.capcode)));   // push naar iedereen
    const conceptCaps = new Set(capList.filter((c) => c.maakt_concept).map((c) => String(c.capcode))); // concept-uitruk aanmaken

    let nieuw = 0, gepusht = 0;
    const nieuwInRonde = new Set<number>();
    const pushUitruk = new Map<string, { bericht: string; plaats: string | null }>();
    const conceptMap = new Map<string, { bericht: string; plaats: string | null; prio: number | null; ontv: string | null; pid: number }>();

    for (const c of capList) {
      const cap = String(c.capcode);
      let msgs: Array<Record<string, unknown>> = [];
      try {
        const r = await fetch(`https://dashpatch.pijlwagen.dev/api/v1/capcodes/${cap}/messages?per_page=25`, {
          headers: { "Accept": "application/json", "Authorization": "Bearer " + DASH_KEY },
        });
        if (r.ok) { const j = await r.json(); msgs = Array.isArray(j?.data) ? j.data : []; }
      } catch { /* bron tijdelijk weg: volgende ronde opnieuw */ }

      for (const m of msgs) {
        const dpId = Number(m.id);
        if (!dpId) continue;
        const bericht = String(m.message ?? "");
        const prio = m.priority == null ? null : Number(m.priority);
        const dienst = String(m.service ?? "");
        const ontv = m.received_at ? String(m.received_at) : null;
        const incId = m.incident_id == null ? null : Number(m.incident_id);
        const loc = Array.isArray(m.localities) ? (m.localities[0] as { name?: string } | undefined) : undefined;
        const plaats = loc?.name ? String(loc.name) : null;
        const isTest = /^\s*test\b/i.test(bericht) || dienst === "unknown";

        const { error: insErr } = await admin.from("p2000_meldingen").insert({
          dashpatch_id: dpId, incident_id: incId, capcode: cap, bericht,
          flex_bericht: String(m.flex_message ?? ""), prioriteit: prio, dienst,
          ontvangen_op: ontv, plaats, ruw: m,
        });
        // Eén P2000-bericht gaat vaak naar meerdere capcodes tegelijk (bijv. korpsalarm én kazernetechniek)
        // met hetzelfde dashpatch_id. Het wordt maar één keer opgeslagen; staat het er al, dan beslissen we
        // tóch per capcode over de concept-uitruk (die is zelf ontdubbeld op p2000_incident_id). Zo hangt het
        // niet meer af van de volgorde waarin de capcodes worden uitgelezen.
        if (!insErr) { nieuw++; nieuwInRonde.add(dpId); }
        const nieuwBericht = nieuwInRonde.has(dpId);   // push alleen bij een bericht dat in deze ronde nieuw is

        // Verse, echte brandweeruitruk. Push: alleen capcodes met maakt_uitruk (korpsalarm).
        // Concept: capcodes met maakt_concept (korpsalarm én VEB). Beide ontdubbeld per incident.
        const vers = !!ontv && (Date.now() - new Date(ontv).getTime() < 20 * 60 * 1000);
        const echt = !isTest && vers && (dienst === "brandweer" || (prio != null && prio <= 2));
        if (echt) {
          const key = incId != null ? "i" + incId : "m" + dpId;
          if (nieuwBericht && triggerCaps.has(cap) && !pushUitruk.has(key)) pushUitruk.set(key, { bericht, plaats });
          if (conceptCaps.has(cap) && !conceptMap.has(key)) conceptMap.set(key, { bericht, plaats, prio, ontv, pid: incId ?? dpId });
        }
      }
    }

    for (const [, info] of pushUitruk) {
      try {
        const r = await stuurPush(admin, ["iedereen"], {
          title: "🚨 Uitruk — " + (info.plaats || "Nieuw-Beijerland"),
          body: info.bericht || "P2000-alarmering",
          url: PORTAL + "#uitrukken", tag: "p2000-uitruk",
        });
        gepusht += r.verstuurd;
      } catch { /* best-effort */ }
    }
    // Concept-uitrukken klaarzetten (korpsalarm + VEB), ontdubbeld op p2000_incident_id via de
    // unieke index. Tellen NIET mee in de statistieken (de aggregatie slaat concept=true over) en
    // worden vanzelf overbodig zodra VP het echte incident levert (bestaande 2-uurs-ontdubbeling).
    let concepten = 0;
    for (const [, info] of conceptMap) {
      try {
        const { error: ce } = await admin.from("uitruk_incidenten").upsert({
          begin_op: info.ontv, tijd_bekend: true,
          prioriteit: info.prio != null ? String(info.prio) : null,
          melding: info.bericht || "P2000-alarmering", plaats: info.plaats,
          concept: true, bron: "p2000", p2000_incident_id: info.pid,
        }, { onConflict: "p2000_incident_id", ignoreDuplicates: true });
        if (!ce) concepten++;
      } catch { /* best-effort */ }
    }

    // Nieuwe concept-uitruk? Dan de uitrukcijfers direct herberekenen, zodat de alarmering binnen een
    // minuut in het portaal staat (met "nog te synchroniseren" voor wat VP later aanlevert).
    if (concepten > 0) {
      try {
        await fetch(`${URL}/functions/v1/uitruk_aggregaten`, {
          method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SERVICE}` }, body: "{}",
        });
      } catch { /* best-effort: de dagelijkse run pakt het anders op */ }
    }
    return json({ ok: true, capcodes: capList.length, nieuw, gepusht, concepten });
  }

  // --- Publieke actie: live lichtkrant-data (GEEN login; publieke P2000-info, gecachet) ---
  if (action === "p2000_live") {
    const scope = ["nbl", "zhz", "rr"].includes(String(body.scope)) ? String(body.scope) : "nbl";
    const pick = (m: Record<string, unknown>) => ({
      id: m.id,
      bericht: String(m.message ?? ""),
      prioriteit: m.priority ?? null,
      dienst: String(m.service ?? ""),
      ontvangen: m.received_at ?? null,
      plaats: Array.isArray(m.localities) && m.localities[0] ? String((m.localities[0] as { name?: string }).name ?? "") : null,
    });
    const { data: c } = await admin.from("p2000_live_cache").select("payload,ts").eq("scope", scope).maybeSingle();
    if (c && c.ts && (Date.now() - new Date(String(c.ts)).getTime() < 12000)) {
      return json({ ok: true, cached: true, ...(c.payload as Record<string, unknown>) });
    }
    const { data: cfg } = await admin.from("p2000_config").select("dashpatch_key").eq("id", 1).maybeSingle();
    const DASH = (cfg as { dashpatch_key?: string } | null)?.dashpatch_key ?? "";
    if (!DASH) return json({ ok: false, error: "geen sleutel" }, 500);
    const H = { "Accept": "application/json", "Authorization": "Bearer " + DASH };
    let latest: Record<string, unknown> | null = null;
    let latestD = "brandweer";
    const perD: Record<string, Record<string, unknown> | null> = { brandweer: null, ambulance: null, politie: null };
    const DIENST_CAP: Record<string, string> = { "001403003": "brandweer", "001400999": "brandweer", "001420999": "ambulance", "001423001": "ambulance", "001430020": "politie" };
    const dienstVan = (m: Record<string, unknown>, cap: string) => {
      if (DIENST_CAP[cap]) return DIENST_CAP[cap];
      const s = String(m.service ?? "").toLowerCase();
      if (s.includes("ambu")) return "ambulance";
      if (s.includes("polit") || s.includes("police")) return "politie";
      return "brandweer";
    };
    const nieuwer = (a: Record<string, unknown>, b: Record<string, unknown> | null) =>
      !b || new Date(String(a.received_at)) > new Date(String(b.received_at));
    // Capcodes per scope: nbl = eigen post-capcodes; zhz/rr = regionale meldtafel-capcodes.
    let capcodes: string[] = [];
    if (scope === "zhz") capcodes = ["001403003", "001423001"];                                   // brandweer + ambulance ZHZ
    else if (scope === "rr") capcodes = ["001400999", "001403003", "001420999", "001423001", "001430020"]; // RR + ZHZ: brandweer, ambulance, politie
    else {
      const { data: caps } = await admin.from("p2000_capcodes").select("capcode").eq("actief", true);
      capcodes = ((caps ?? []) as Array<{ capcode: string }>).map((c) => String(c.capcode));
    }
    try {
      for (const cap of capcodes) {
        const r = await fetch(`https://dashpatch.pijlwagen.dev/api/v1/capcodes/${cap}/messages?per_page=5`, { headers: H });
        if (!r.ok) continue;
        const j = await r.json();
        for (const m of (j?.data ?? [])) {
          const d = dienstVan(m, cap);
          if (nieuwer(m, perD[d])) perD[d] = m;
          if (nieuwer(m, latest)) { latest = m; latestD = d; }
        }
      }
    } catch { /* bron tijdelijk weg */ }
    const pickD = (m: Record<string, unknown> | null, d: string) => (m ? { ...pick(m), dienst: d } : null);
    const payload = { scope, melding: latest ? { ...pick(latest), dienst: latestD } : null, diensten: { brandweer: pickD(perD.brandweer, "brandweer"), ambulance: pickD(perD.ambulance, "ambulance"), politie: pickD(perD.politie, "politie") } };
    await admin.from("p2000_live_cache").upsert({ scope, payload, ts: new Date().toISOString() });
    return json({ ok: true, cached: false, ...payload });
  }

  // --- aanroeper verifiëren: moet een ingelogde beheerder zijn ---
  const authHeader = req.headers.get("Authorization") ?? "";
  const asUser = createClient(URL, ANON, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } });
  const { data: { user } } = await asUser.auth.getUser();
  if (!user) return json({ ok: false, error: "Niet ingelogd." }, 401);
  const { data: prof } = await admin.from("profielen").select("rol,naam").eq("id", user.id).maybeSingle();
  const isBeheerder = prof?.rol === "beheerder";
  // Nieuws-recht: beheerder, óf de kwalificatie 'nieuwsbeheer' op het eigen lid (gekoppeld op e-mail).
  // Zo beheer je het recht gewoon in ledenbeheer, net als de andere kwalificaties.
  let eigenLid: { naam?: string; nieuwsbeheer?: boolean } | null = null;
  if (user.email) {
    const { data: l } = await admin.from("leden").select("naam,nieuwsbeheer").ilike("email", user.email).maybeSingle();
    eigenLid = l;
  }
  const magNieuws = isBeheerder || eigenLid?.nieuwsbeheer === true;
  // Nieuws-acties mogen óók door iemand met alleen nieuws-recht (de ploegchef); al het andere
  // beheerwerk blijft voorbehouden aan een volledige beheerder.
  const nieuwsActies = new Set(["med_save", "med_del", "agenda_save", "agenda_del"]);
  if (nieuwsActies.has(action)) {
    if (!magNieuws) return json({ ok: false, error: "Je mag de nieuwsmodule niet beheren." }, 403);
  } else if (!isBeheerder) {
    return json({ ok: false, error: "Alleen een beheerder mag dit." }, 403);
  }

  // auth-gebruikers ophalen (max 1000; ruim voldoende voor een ploeg)
  async function users() {
    const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const m = new Map<string, { bevestigd: boolean; ingelogd: boolean }>();
    for (const u of data?.users ?? []) {
      if (u.email) m.set(u.email.toLowerCase(), { bevestigd: !!u.email_confirmed_at, ingelogd: !!u.last_sign_in_at });
    }
    return m;
  }

  if (action === "status") {
    const { data: leden } = await admin.from("leden").select("id,email");
    const m = await users();
    const status: Record<number, string> = {};
    for (const l of leden ?? []) {
      const u = l.email ? m.get(String(l.email).toLowerCase()) : null;
      status[l.id] = !u ? "geen" : (u.ingelogd ? "actief" : "uitgenodigd");
    }
    return json({ ok: true, status });
  }

  if (action === "invite") {
    if (!body.id) return json({ ok: false, error: "Geen lid opgegeven." }, 400);
    const { data: lid } = await admin.from("leden").select("id,naam,email").eq("id", body.id).maybeSingle();
    if (!lid) return json({ ok: false, error: "Lid niet gevonden." }, 404);
    if (!lid.email) return json({ ok: false, error: "Dit lid heeft geen e-mailadres. Vul dat eerst in." }, 400);
    const m = await users();
    const info = m.get(lid.email.toLowerCase());
    if (info?.ingelogd) return json({ ok: false, error: "Dit lid heeft al een werkend account." }, 409);
    const via = body.via === "mail" ? "mail" : "link";

    if (via === "mail") {
      // Uitnodigingsmail via Supabase (kan de e-maillimiet raken). Werkt voor een nieuwe gebruiker.
      if (info) return json({ ok: false, error: "Dit lid is al uitgenodigd. Gebruik ‘Link’ om opnieuw toegang te geven." }, 409);
      const { data, error } = await admin.auth.admin.inviteUserByEmail(lid.email, { redirectTo: PORTAL });
      if (error) return json({ ok: false, error: error.message }, 500);
      if (data?.user) await admin.from("profielen").upsert({ id: data.user.id, naam: lid.naam, rol: "lid", actief: true });
      return json({ ok: true, verstuurd: true });
    }

    // via === "link": genereer een toegangslink (verstuurt zelf GEEN e-mail → geen limiet).
    // Nieuwe gebruiker -> invite-link (wachtwoord instellen); bestaand maar ongebruikt -> recovery-link.
    // We delen NIET de lange Supabase /verify-link (die wordt door WhatsApp-preview verbruikt), maar
    // bewaren het token_hash achter een korte code; het portaal verzilvert die pas bij een knopdruk.
    const type = info ? "recovery" : "invite";
    const { data, error } = await admin.auth.admin.generateLink({ type, email: lid.email, options: { redirectTo: PORTAL } });
    if (error) return json({ ok: false, error: error.message }, 500);
    const uid = (data as { user?: { id?: string } })?.user?.id;
    if (uid) await admin.from("profielen").upsert({ id: uid, naam: lid.naam, rol: "lid", actief: true });
    const th = (data as { properties?: { hashed_token?: string } })?.properties?.hashed_token;
    if (!th) return json({ ok: false, error: "Geen token ontvangen van Supabase." }, 500);
    const code = korteCode();
    const { error: iErr } = await admin.from("invites").insert({ code, email: lid.email, token_hash: th, type });
    if (iErr) return json({ ok: false, error: iErr.message }, 500);
    const sep = PORTAL.includes("?") ? "&" : "?";
    return json({ ok: true, link: `${PORTAL}${sep}u=${code}`, type });
  }

  // --- Handmatige uitrukken beheren op UITRUK-niveau (alleen beheerder) ---
  // Opslaan (nieuw of bewerken) van één uitruk met zijn deelnemers.
  if (action === "inc_save") {
    const inc = body.incident ?? {};
    const deel = Array.isArray(body.deelnemers) ? body.deelnemers : [];
    if (!inc.begin_op) return json({ ok: false, error: "Datum/tijd is verplicht." }, 400);
    const rij: Record<string, unknown> = {
      begin_op: inc.begin_op,
      tijd_bekend: inc.tijd_bekend !== false,
      prioriteit: (inc.prioriteit === "" || inc.prioriteit == null) ? null : Number(inc.prioriteit),
      melding: (inc.melding as string) || null,
      straat: (inc.straat as string) || null,
      plaats: (inc.plaats as string) || null,
      classificatie: (inc.classificatie as string) || null,
      sub_classificatie: (inc.sub_classificatie as string) || null,
    };
    const incId = inc.id ? Number(inc.id) : null;
    let id = incId;
    if (incId) {
      const { error } = await admin.from("uitruk_incidenten").update(rij).eq("id", incId);
      if (error) return json({ ok: false, error: error.message }, 500);
    } else {
      const { data, error } = await admin.from("uitruk_incidenten").insert(rij).select("id").single();
      if (error) return json({ ok: false, error: error.message }, 500);
      id = data!.id;
    }
    // Deelnemers steeds volledig vervangen: oude weg, nieuwe erin (alleen een echte status telt mee).
    await admin.from("uitruk_deelnemers").delete().eq("incident_id", id);
    const rows = deel
      .filter((d: Record<string, unknown>) => d && d.user_id && [1, 3, 4].includes(Number(d.opkomst)))
      .map((d: Record<string, unknown>) => ({
        incident_id: id, user_id: Number(d.user_id), opkomst: Number(d.opkomst),
        rol: Number(d.opkomst) === 3 ? ((d.rol as string) || null) : null,
      }));
    if (rows.length) {
      const { error } = await admin.from("uitruk_deelnemers").insert(rows);
      if (error) return json({ ok: false, error: error.message }, 500);
    }
    return json({ ok: true, id, deelnemers: rows.length });
  }

  if (action === "inc_del") {
    if (!body.id) return json({ ok: false, error: "Geen uitruk opgegeven." }, 400);
    const { error } = await admin.from("uitruk_incidenten").delete().eq("id", Number(body.id)); // deelnemers cascaden mee
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true });
  }

  // --- Verborgen VP-regels beheren ---
  if (action === "verb_save") {
    const r = body.rij ?? {};
    const userId = Number(r.user_id);
    if (!userId) return json({ ok: false, error: "Geen ploeglid gekozen." }, 400);
    if (!r.gebeurtenis_id) return json({ ok: false, error: "Gebeurtenis-id is verplicht." }, 400);
    const opk = (r.opkomst === "" || r.opkomst == null) ? null : Number(r.opkomst);
    if (opk != null && ![1, 3, 4].includes(opk)) return json({ ok: false, error: "Ongeldige opkomst-correctie." }, 400);
    const rij = {
      user_id: userId, gebeurtenis_id: Number(r.gebeurtenis_id),
      eenheid_id: (r.eenheid_id === "" || r.eenheid_id == null) ? null : Number(r.eenheid_id),
      opkomst: opk,
    };
    const id = r.id ? Number(r.id) : null;
    const q = id
      ? admin.from("uitruk_verbergen").update(rij).eq("id", id)
      : admin.from("uitruk_verbergen").insert(rij);
    const { error } = await q;
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === "verb_del") {
    if (!body.id) return json({ ok: false, error: "Geen regel opgegeven." }, 400);
    const { error } = await admin.from("uitruk_verbergen").delete().eq("id", Number(body.id));
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true });
  }

  // --- Type-correctie: overschrijf de meldingsclassificatie van één VP-incident (per gebeurtenis-id) ---
  if (action === "typecorr_save") {
    const r = body.rij ?? {};
    const gid = Number(r.gebeurtenis_id);
    if (!gid) return json({ ok: false, error: "Gebeurtenis-id is verplicht." }, 400);
    if (!r.classificatie) return json({ ok: false, error: "Kies een hoofdcategorie." }, 400);
    const rij = {
      gebeurtenis_id: gid,
      classificatie: String(r.classificatie),
      sub_classificatie: (r.sub_classificatie === "" || r.sub_classificatie == null) ? null : String(r.sub_classificatie),
      aangepast_op: new Date().toISOString(),
    };
    const { error } = await admin.from("uitruk_type_correctie").upsert(rij, { onConflict: "gebeurtenis_id" });
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === "typecorr_del") {
    if (!body.gebeurtenis_id) return json({ ok: false, error: "Geen regel opgegeven." }, 400);
    const { error } = await admin.from("uitruk_type_correctie").delete().eq("gebeurtenis_id", Number(body.gebeurtenis_id));
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true });
  }

  // --- Nieuws / mededelingen aanmaken, bewerken of verwijderen (beheerder óf nieuws-recht) ---
  if (action === "med_save") {
    const m = body.mededeling ?? {};
    const titel = String(m.titel ?? "").trim();
    const inhoud = String(m.inhoud ?? "").trim();
    if (!titel) return json({ ok: false, error: "Titel is verplicht." }, 400);
    if (!inhoud) return json({ ok: false, error: "Bericht mag niet leeg zijn." }, 400);
    let doelgroep: string[] = Array.isArray(m.doelgroep) ? m.doelgroep.map((x: unknown) => String(x)).filter(Boolean) : [];
    if (!doelgroep.length) doelgroep = ["iedereen"];
    const rij = {
      titel, inhoud, doelgroep,
      belangrijk: m.belangrijk === true,
      gepind: m.gepind === true,
      afbeelding_url: (typeof m.afbeelding_url === "string" && m.afbeelding_url) ? m.afbeelding_url : null,
      bijlage_type: (typeof m.bijlage_type === "string" && m.bijlage_type) ? m.bijlage_type : null,
      bijlage_naam: (typeof m.bijlage_naam === "string" && m.bijlage_naam) ? m.bijlage_naam : null,
      bewerkt_op: new Date().toISOString(),
    };
    const id = m.id ? Number(m.id) : null;
    if (id) {
      const { error } = await admin.from("mededelingen").update(rij).eq("id", id);
      if (error) return json({ ok: false, error: error.message }, 500);
    } else {
      const { error } = await admin.from("mededelingen").insert({ ...rij, auteur_id: user.id, auteur_naam: (eigenLid?.naam ?? prof?.naam ?? null) });
      if (error) return json({ ok: false, error: error.message }, 500);
      // Nieuw bericht → push naar de doelgroep (bij bewerken niet, dat is geen nieuw nieuws).
      const kort = inhoud.replace(/\s+/g, " ").trim();
      await stuurPush(admin, doelgroep, {
        title: titel,
        body: kort.length > 140 ? kort.slice(0, 139) + "…" : kort,
        url: PORTAL + "#nieuws",
        tag: "nieuws",
      });
    }
    return json({ ok: true });
  }

  if (action === "med_del") {
    if (!body.id) return json({ ok: false, error: "Geen bericht opgegeven." }, 400);
    const { error } = await admin.from("mededelingen").delete().eq("id", Number(body.id));
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true });
  }

  // --- Agenda-punten aanmaken, bewerken of verwijderen (beheerder óf nieuws-recht) ---
  if (action === "agenda_save") {
    const a = body.agenda ?? {};
    const titel = String(a.titel ?? "").trim();
    if (!titel) return json({ ok: false, error: "Titel is verplicht." }, 400);
    const voorlopig = a.voorlopig === true;
    if (!voorlopig && !a.start_op) return json({ ok: false, error: "Vul een datum in of zet het punt op voorlopig." }, 400);
    const rij = {
      titel,
      start_op: a.start_op ? new Date(String(a.start_op)).toISOString() : new Date().toISOString(),
      eind_op: a.eind_op ? new Date(String(a.eind_op)).toISOString() : null,
      hele_dag: a.hele_dag === true,
      locatie: (typeof a.locatie === "string" && a.locatie.trim()) ? a.locatie.trim() : null,
      omschrijving: (typeof a.omschrijving === "string" && a.omschrijving.trim()) ? a.omschrijving.trim() : null,
      voorlopig,
      kandidaat: (typeof a.kandidaat === "string" && a.kandidaat.trim()) ? a.kandidaat.trim() : null,
      bewerkt_op: new Date().toISOString(),
    };
    const id = a.id ? Number(a.id) : null;
    if (id) {
      const { error } = await admin.from("agenda").update(rij).eq("id", id);
      if (error) return json({ ok: false, error: error.message }, 500);
    } else {
      const { error } = await admin.from("agenda").insert(rij);
      if (error) return json({ ok: false, error: error.message }, 500);
    }
    return json({ ok: true });
  }

  if (action === "agenda_del") {
    if (!body.id) return json({ ok: false, error: "Geen agendapunt opgegeven." }, 400);
    const { error } = await admin.from("agenda").delete().eq("id", Number(body.id));
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true });
  }

  // --- VP-import: incidenten + opkomst uit een Veiligheidspaspoort-sync wegschrijven ---
  // Vervangt de losse vp-sync-route: de beheerder uploadt het sync-bestand in Beheer en deze
  // actie upsert't het (service_role). Per aanroep gaat één blok incidenten mee met de bijbehorende
  // opkomst-regels; het portaal stuurt in stukjes en roept daarna de aggregatie opnieuw aan.
  if (action === "vp_import") {
    const incidenten = Array.isArray(body.incidenten) ? body.incidenten : [];
    const opkomst = Array.isArray(body.opkomst) ? body.opkomst : [];

    // 1. Incidenten upserten (merge op gebeurtenis_id)
    if (incidenten.length) {
      const rows = incidenten.map((i) => ({ ...i, updated_at: new Date().toISOString() }));
      const { error } = await admin.from("vp_incidenten").upsert(rows, { onConflict: "gebeurtenis_id" });
      if (error) return json({ ok: false, stap: "incidenten", error: error.message }, 500);
    }

    // 2. Opkomst van deze incidenten vervangen (zo verdwijnen in VP verwijderde personen ook hier)
    const incIds = [...new Set(incidenten.map((i) => i.gebeurtenis_id).filter((v) => v != null))];
    if (incIds.length) {
      const { error } = await admin.from("vp_opkomst").delete().in("gebeurtenis_id", incIds as number[]);
      if (error) return json({ ok: false, stap: "opkomst-delete", error: error.message }, 500);
    }
    if (opkomst.length) {
      const { error } = await admin.from("vp_opkomst").insert(opkomst);
      if (error) return json({ ok: false, stap: "opkomst-insert", error: error.message }, 500);
    }

    // 3. leden.vp_id automatisch invullen op naam (alleen waar nog leeg)
    let gekoppeld = 0;
    try {
      const { data: leden } = await admin.from("leden").select("id,naam,vp_id").is("vp_id", null);
      const naamNaarUser = new Map<string, number>();
      for (const o of opkomst) {
        const n = normNaam(vpVolledigeNaam(String(o.user_name ?? "")));
        if (n && o.user_id != null) naamNaarUser.set(n, Number(o.user_id));
      }
      for (const l of leden ?? []) {
        const uid = naamNaarUser.get(normNaam(String(l.naam)));
        if (uid != null) {
          const { error } = await admin.from("leden").update({ vp_id: String(uid) }).eq("id", l.id);
          if (!error) gekoppeld++;
        }
      }
    } catch { /* koppelen is best-effort */ }

    return json({ ok: true, incidenten: incidenten.length, opkomst: opkomst.length, leden_gekoppeld: gekoppeld });
  }

  // --- Push na een handmatige VP-import (het portaal roept dit één keer aan als de import klaar is) ---
  if (action === "vp_push") {
    const n = Number(body.aantal ?? 0);
    const r = await stuurPush(admin, ["iedereen"], {
      title: "Uitrukgegevens bijgewerkt",
      body: n > 0
        ? `Het Veiligheidspaspoort is bijgewerkt — ${n} uitruk${n > 1 ? "ken" : ""} verwerkt. Bekijk je overzicht.`
        : "Het Veiligheidspaspoort is bijgewerkt. Bekijk je overzicht.",
      url: PORTAL,
      tag: "vp-import",
    });
    return json({ ok: true, ...r });
  }

  return json({ ok: false, error: "Onbekende actie." }, 400);
});
