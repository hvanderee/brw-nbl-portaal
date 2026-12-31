// Supabase Edge Function: berekent de uitruk-aggregaten uit de ENIGE bron van waarheid
// (VP: vp_opkomst + vp_incidenten, plus de handmatige correcties: uitruk_incidenten/deelnemers/verbergen)
// en schrijft het resultaat als één JSON-rij naar public.uitruk_aggregaten. Het portaal leest die en
// legt de cijfers over data.js/beschikbaarheid.js heen. Zo werkt een toegevoegde uitruk overal door.
//
// Draait server-side met service_role (ziet dus alle opkomstregels, RLS-vrij) en levert alleen
// geaggregeerde cijfers op — geen persoonsregels. Aanroepen: na elke Beheer-wijziging (ploeg_beheer)
// en 1x/dag via pg_cron. Zet Verify JWT op OFF.
//
// Verificatie: de logica is offline 1-op-1 getoetst aan beschikbaarheid.js (20/20 leden exact) en
// data.js (per_maand, prioriteit, denominatoren exact).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.47.10";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AMS = "Europe/Amsterdam";
// Lopend jaar loopt automatisch mee met de kalender (Amsterdamse tijd), zodat het portaal per 1 januari
// vanzelf het nieuwe jaar telt en het vorige jaar als vergelijking blijft staan. NBL_JAAR overschrijft.
const JAAR = Number(Deno.env.get("NBL_JAAR") ?? new Intl.DateTimeFormat("en", { timeZone: AMS, year: "numeric" }).format(new Date()));

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const RANG: Record<number, number> = { 3: 3, 4: 2, 1: 1 };

// Datumdelen in Amsterdamse tijd (maand, uur, weekend) — zelfde conventie als het portaal.
function deelParts(iso: string) {
  const d = new Date(iso);
  const f = new Intl.DateTimeFormat("nl-NL", { timeZone: AMS, weekday: "short", hour: "2-digit", hour12: false, month: "2-digit" }).formatToParts(d);
  const o: Record<string, string> = {};
  for (const p of f) o[p.type] = p.value;
  const hour = parseInt(o.hour) % 24;
  const weekend = o.weekday === "za" || o.weekday === "zo";
  return { hour, weekend, maand: parseInt(o.month) };
}
const isODW = (iso: string) => { const { hour, weekend } = deelParts(iso); return !weekend && hour >= 7 && hour < 18; };
const isP1 = (inc: { prioriteit?: string | null }) => { const p = String(inc.prioriteit ?? "").toUpperCase(); return p.includes("1"); };
function dagdeel(iso: string) { const { hour } = deelParts(iso); if (hour >= 6 && hour < 12) return "Ochtend"; if (hour >= 12 && hour < 18) return "Middag"; if (hour >= 18 && hour < 24) return "Avond"; return "Nacht"; }
const pct = (a: number, b: number) => b > 0 ? Math.round((a / b) * 100) : 0;
// Kalenderjaar in Amsterdamse tijd (niet UTC). VP slaat tijden in UTC op, dus een laat-op-de-avond
// incident (bv. 31-12 23:30 UTC = 01-01 01:30 Amsterdam) hoort in het Amsterdamse jaar — cruciaal voor
// de jaarwissel/rollover en om te voorkomen dat de datum een dag verschuift.
const jaarVan = (iso: string) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: AMS, year: "numeric" }).format(new Date(iso)));

type Eenheid = { id: number; eenheid_naam: string | null; soort: string | null; inzet_rol: string | null; alarm: string | null; uitgerukt: string | null };
type Inc = { gebeurtenis_id: number; begin_op: string; prioriteit: string | null; object_functie: string | null; classificatie: string | null; sub_classificatie: string | null; city_name: string | null; street_full: string | null; eenheden: Eenheid[] | null };
type Opk = { gebeurtenis_id: number; user_id: number; opkomst: number; eenheid_id: number | null; uitgerukt_op: string | null; rol: string | null };
type Row = { opkomst: number; gid: number | null; hid: number | null; eenheid_id: number | null; inc: { begin_op: string; prioriteit: string | null } };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });

    // Alleen de server zelf (geplande taak / andere functie met de geheime sleutel) of een ingelogd lid
    // mag een herberekening starten. Anoniem aanroepen wordt geweigerd.
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    const geheim = [SERVICE, ...String(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "").split(/[^A-Za-z0-9._-]+/)].filter((k) => k && k.length >= 30);
    let toegestaan = !!token && geheim.includes(token);
    if (!toegestaan && token) { try { const { data } = await admin.auth.getUser(token); toegestaan = !!data?.user; } catch { /* ongeldig */ } }
    if (!toegestaan) return json({ ok: false, error: "unauthorized" }, 401);

    // Alle brondata ophalen (gepagineerd waar nodig).
    async function alles(tabel: string, kolommen: string) {
      const uit: Record<string, unknown>[] = [];
      for (let van = 0; ; van += 1000) {
        const { data, error } = await admin.from(tabel).select(kolommen).range(van, van + 999);
        if (error) throw new Error(`${tabel}: ${error.message}`);
        uit.push(...(data ?? [])); if (!data || data.length < 1000) break;
      }
      return uit;
    }
    const [incRows, opkRows, leden, handInc, handDeel, verb, typeCorr, p2kRows] = await Promise.all([
      alles("vp_incidenten", "gebeurtenis_id,begin_op,prioriteit,object_functie,classificatie,sub_classificatie,city_name,street_full,eenheden"),
      alles("vp_opkomst", "gebeurtenis_id,user_id,opkomst,eenheid_id,uitgerukt_op,rol"),
      alles("leden", "naam,voornaam,achternaam,vp_id"),
      alles("uitruk_incidenten", "id,begin_op,tijd_bekend,prioriteit,melding,straat,plaats,classificatie,sub_classificatie,concept,p2000_incident_id"),
      alles("uitruk_deelnemers", "incident_id,user_id,opkomst,rol"),
      alles("uitruk_verbergen", "user_id,gebeurtenis_id,eenheid_id,opkomst"),
      alles("uitruk_type_correctie", "gebeurtenis_id,classificatie,sub_classificatie"),
      alles("p2000_meldingen", "dashpatch_id,incident_id,capcode,ruw"),
    ]);

    // === Beheer-correcties toepassen op de VP-opkomst (de bron voor ÁLLE widgets) ===
    // Een correctie-regel (uitruk_verbergen) met opkomst = null verbergt de VP-regel; met opkomst
    // 1/3/4 overschrijft 'ie de opkomstcode. Zo haalt of voegt één correctie in Beheer iemand af/op
    // de TS, en werkt dat overal door (opkomst-grafiek, per-lid cijfers, totalen) i.p.v. alleen in
    // "Mijn uitrukken". eenheid_id leeg = de hele incident-regel(s) van dat lid.
    type Corr = { user_id: number; gebeurtenis_id: number; eenheid_id: number | null; opkomst: number | null };
    const opkAlle = opkRows as unknown as Opk[];
    const verwijder = new Set<Opk>(); const extraOpk: Opk[] = [];
    for (const c of verb as unknown as Corr[]) {
      const raak = opkAlle.filter((o) => Number(o.user_id) === Number(c.user_id) && Number(o.gebeurtenis_id) === Number(c.gebeurtenis_id) && (c.eenheid_id == null || Number(o.eenheid_id) === Number(c.eenheid_id)));
      if (c.opkomst == null) { for (const o of raak) verwijder.add(o); }                 // verbergen
      else {
        for (const o of raak) o.opkomst = Number(c.opkomst);                             // overschrijven
        if (!raak.length && c.eenheid_id != null) extraOpk.push({ gebeurtenis_id: Number(c.gebeurtenis_id), user_id: Number(c.user_id), opkomst: Number(c.opkomst), eenheid_id: Number(c.eenheid_id), uitgerukt_op: null, rol: null }); // toevoegen
      }
    }
    const opkG: Opk[] = opkAlle.filter((o) => !verwijder.has(o)).concat(extraOpk);

    // Type-correcties: een VP-incident dat in VP verkeerd geclassificeerd staat (bv. een gaslek dat
    // als "Ongeval › Overig" is geregistreerd) krijgt hier het juiste hoofd + subtype. Werkt door in
    // het hele Meldingstypen-overzicht. Beheer zet deze per gebeurtenis-id.
    type TCorr = { gebeurtenis_id: number; classificatie: string | null; sub_classificatie: string | null };
    const typeCorrById = new Map<number, TCorr>();
    for (const t of typeCorr as unknown as TCorr[]) typeCorrById.set(Number(t.gebeurtenis_id), t);

    const incById = new Map<number, Inc>();
    for (const i of incRows as unknown as Inc[]) {
      const tc = typeCorrById.get(Number(i.gebeurtenis_id));
      if (tc) { if (tc.classificatie) i.classificatie = tc.classificatie; i.sub_classificatie = tc.sub_classificatie ?? null; }
      incById.set(i.gebeurtenis_id, i);
    }
    // Handmatige uitrukken die VP inmiddels zélf heeft (oude migratie-dubbelen) niet nóg eens tellen:
    // een handmatige regel binnen 2 uur van een VP-incident (welk jaar dan ook) is dezelfde uitruk. Zo
    // telt niets dubbel zodra VP een incident alsnog aanlevert — ook voor de vergelijkingsjaren.
    const vpTijdenAlle: number[] = [];
    for (const i of incById.values()) { const t = Date.parse(i.begin_op); if (isFinite(t)) vpTijdenAlle.push(t); }
    const handDubbel = (iso: unknown): boolean => { const t = Date.parse(String(iso)); return isFinite(t) && vpTijdenAlle.some((x) => Math.abs(x - t) <= 2 * 3600 * 1000); };
    const handById = new Map<number, Record<string, unknown>>();
    // concept-uitrukken (automatisch uit P2000) tellen niet mee tot VP het echte incident levert.
    for (const h of handInc) { if (h.concept) continue; if (handDubbel(h.begin_op)) continue; handById.set(Number(h.id), h); }
    // handmatige deelnemers per user_id
    const handPerUser = new Map<string, Row[]>();
    for (const d of handDeel) {
      const hi = handById.get(Number(d.incident_id)); if (!hi) continue;
      const r: Row = { opkomst: Number(d.opkomst), gid: null, hid: Number(d.incident_id), eenheid_id: null, inc: { begin_op: String(hi.begin_op), prioriteit: hi.prioriteit as string } };
      const k = String(d.user_id); (handPerUser.get(k) ?? handPerUser.set(k, []).get(k)!).push(r);
    }
    // VP opkomst per user_id (op de gecorrigeerde opkomst)
    const opkPerUser = new Map<string, Opk[]>();
    for (const o of opkG) { const k = String(o.user_id); (opkPerUser.get(k) ?? opkPerUser.set(k, []).get(k)!).push(o); }

    // Post-overlay rijen van één lid (zelfde logica als "Mijn uitrukken"), gefilterd op een jaar.
    function overlay(uid: string, jaar: number): Row[] {
      let rows: Row[] = (opkPerUser.get(uid) ?? []).map((o) => {
        const i = incById.get(o.gebeurtenis_id); return i ? { opkomst: o.opkomst, gid: o.gebeurtenis_id, hid: null, eenheid_id: o.eenheid_id, inc: { begin_op: i.begin_op, prioriteit: i.prioriteit } } : null;
      }).filter((x): x is Row => !!x);
      // Verbergen/correcties zijn al op opkG toegepast; hier alleen de handmatige uitrukken erbij.
      rows = rows.concat(handPerUser.get(uid) ?? []);
      // dedup VP op (gid,eenheid), hoogste rang
      const perKey = new Map<string, Row>(); const losse: Row[] = [];
      for (const r of rows) { if (r.gid == null || r.eenheid_id == null) { losse.push(r); continue; } const k = r.gid + "|" + r.eenheid_id; const b = perKey.get(k); if (!b || (RANG[r.opkomst] || 0) > (RANG[b.opkomst] || 0)) perKey.set(k, r); }
      return [...perKey.values(), ...losse].filter((r) => jaarVan(r.inc.begin_op) === jaar);
    }

    const ledNaam = (l: Record<string, unknown>) => (l.naam as string) || `${l.voornaam ?? ""} ${l.achternaam ?? ""}`.trim();
    const ploeg = leden.filter((l) => l.vp_id);

    // Overlay per lid voor het lopende jaar één keer berekenen en cachen.
    const overlayByUid = new Map<string, Row[]>();
    for (const l of ploeg) overlayByUid.set(String(l.vp_id), overlay(String(l.vp_id), JAAR));

    // Ploegtotaal = het lid met de MEESTE uitrukken ná overlay. Een lid dat het hele jaar in de
    // ploeg zit, is voor elk incident gealarmeerd, dus zijn overlay bevat álle ploeg-incidenten.
    // Zo volgt het totaal automatisch de data (57 → 60 → …) i.p.v. vast te zitten op een referentie
    // die op aantal VP-rijen is gekozen.
    let ref = ""; let refN = -1;
    for (const l of ploeg) { const uid = String(l.vp_id); const m = (overlayByUid.get(uid) ?? []).length; if (m > refN) { refN = m; ref = uid; } }
    const refRows = overlayByUid.get(ref) ?? [];
    // Eén uitruk = één incident. Een incident waar de post met de TS én de VEB op uitrukte levert twee
    // regels (één per voertuig); voor de uitruk-telling ontdubbelen we daarom op incident-id, anders
    // telt zo'n incident dubbel (de bron van 2026=63 i.p.v. 62 en 2025=31 i.p.v. 30).
    const uniekPerIncident = (rows: Row[]): Row[] => {
      const m = new Map<string, Row>();
      for (const r of rows) { const k = r.gid != null ? "g" + r.gid : "h" + r.hid; if (!m.has(k)) m.set(k, r); }
      return [...m.values()];
    };
    const refInc = uniekPerIncident(refRows);
    const n = refInc.length;
    const nP1 = refInc.filter((r) => isP1(r.inc)).length;
    const nODW = refInc.filter((r) => isODW(r.inc.begin_op)).length;
    const nODW_p1 = refInc.filter((r) => isODW(r.inc.begin_op) && isP1(r.inc)).length;
    const nOverig_p1 = refInc.filter((r) => !isODW(r.inc.begin_op) && isP1(r.inc)).length;
    const vandaagISO = new Intl.DateTimeFormat("sv-SE", { timeZone: AMS, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const meta = {
      n_uitrukken: n, n_prio1: nP1, n_prio2: n - nP1, n_odw: nODW, n_overig: n - nODW,
      n_odw_p1: nODW_p1, n_odw_p2: nODW - nODW_p1, n_overig_p1: nOverig_p1, n_overig_p2: (n - nODW) - nOverig_p1,
      pct_odw: pct(nODW, n), periode_start: `${JAAR}-01-01`, periode_eind: vandaagISO,
    };

    // Per-lid deelname (mee = uitgerukt / opkomst 3).
    const ledenUit: Record<string, unknown>[] = [];
    const som: Record<string, number> = {};
    for (const l of ploeg) {
      const rows = overlayByUid.get(String(l.vp_id)) ?? [];
      const uit = rows.filter((r) => r.opkomst === 3);
      const odw = uit.filter((r) => isODW(r.inc.begin_op)), overig = uit.filter((r) => !isODW(r.inc.begin_op));
      const mee_p1 = uit.filter((r) => isP1(r.inc)).length;
      const odw_p1 = odw.filter((r) => isP1(r.inc)).length, overig_p1 = overig.filter((r) => isP1(r.inc)).length;
      const rec: Record<string, number> = {
        mee_totaal: uit.length, mee_p1, mee_p2: uit.length - mee_p1, mee_odw: odw.length, mee_overig: overig.length,
        odw_p1, odw_p2: odw.length - odw_p1, overig_p1, overig_p2: overig.length - overig_p1,
      };
      for (const k in rec) som[k] = (som[k] || 0) + rec[k];
      ledenUit.push({
        naam: ledNaam(l),
        mee_totaal: rec.mee_totaal, pct_mee_totaal: pct(rec.mee_totaal, meta.n_uitrukken),
        mee_p1: rec.mee_p1, pct_mee_p1: pct(rec.mee_p1, meta.n_prio1),
        mee_p2: rec.mee_p2, pct_mee_p2: pct(rec.mee_p2, meta.n_prio2),
        mee_odw: rec.mee_odw, pct_mee_odw: pct(rec.mee_odw, meta.n_odw),
        mee_overig: rec.mee_overig, pct_mee_overig: pct(rec.mee_overig, meta.n_overig),
        odw_p1: rec.odw_p1, pct_odw_p1: pct(rec.odw_p1, meta.n_odw_p1),
        odw_p2: rec.odw_p2, pct_odw_p2: pct(rec.odw_p2, meta.n_odw_p2),
        overig_p1: rec.overig_p1, pct_overig_p1: pct(rec.overig_p1, meta.n_overig_p1),
        overig_p2: rec.overig_p2, pct_overig_p2: pct(rec.overig_p2, meta.n_overig_p2),
      });
    }
    const N = ploeg.length || 1;
    const r1 = (x: number) => Math.round(x * 10) / 10;
    const gem = {
      mee_totaal: r1(som.mee_totaal / N), pct_totaal: pct(som.mee_totaal / N, meta.n_uitrukken),
      mee_p1: r1(som.mee_p1 / N), pct_p1: pct(som.mee_p1 / N, meta.n_prio1),
      mee_p2: r1(som.mee_p2 / N), pct_p2: pct(som.mee_p2 / N, meta.n_prio2),
      mee_odw: r1(som.mee_odw / N), pct_odw: pct(som.mee_odw / N, meta.n_odw),
      mee_overig: r1(som.mee_overig / N), pct_overig: pct(som.mee_overig / N, meta.n_overig),
      odw_p1: r1(som.odw_p1 / N), pct_odw_p1: pct(som.odw_p1 / N, meta.n_odw_p1),
      odw_p2: r1(som.odw_p2 / N), pct_odw_p2: pct(som.odw_p2 / N, meta.n_odw_p2),
      overig_p1: r1(som.overig_p1 / N), pct_overig_p1: pct(som.overig_p1 / N, meta.n_overig_p1),
      overig_p2: r1(som.overig_p2 / N), pct_overig_p2: pct(som.overig_p2 / N, meta.n_overig_p2),
    };

    // Ploegverdelingen uit het referentielid (elk incident één keer met zijn datum/prio).
    const per_maand = Array(12).fill(0);
    const dd: Record<string, number> = { Ochtend: 0, Middag: 0, Avond: 0, Nacht: 0 };
    for (const r of refInc) { per_maand[deelParts(r.inc.begin_op).maand - 1]++; dd[dagdeel(r.inc.begin_op)]++; }

    // ===== Per-incident cijfers (live) voor de overige widgets: uitruktijd, opkomst, meldingstypen,
    // recente uitrukken, meerjaren. De ploeg-incidentenset leiden we af uit het referentielid (de
    // incidenten waar hij bij betrokken was = de ploeg-uitrukken), daarna verrijken we elk incident
    // met de volledige VP/handmatige-gegevens. =====
    const ploegGids = new Set<number>();
    const ploegHids = new Set<number>();
    for (const r of refRows) { if (r.gid != null) ploegGids.add(r.gid); else if (r.hid != null) ploegHids.add(r.hid); }

    // VP-opkomst per incident (voor bemanning + uitruktijd) — ALLEEN NBL-ploegleden, anders tellen
    // regio-brede responders van andere posten mee (dat gaf bemanning tot 77 en uitruktijd-uitschieters).
    const ploegVpIds = new Set(ploeg.map((l) => Number(l.vp_id)).filter((x) => !isNaN(x)));
    const opkByGid = new Map<number, Opk[]>();
    for (const o of opkG) { if (!ploegGids.has(o.gebeurtenis_id)) continue; if (!ploegVpIds.has(Number(o.user_id))) continue; (opkByGid.get(o.gebeurtenis_id) ?? opkByGid.set(o.gebeurtenis_id, []).get(o.gebeurtenis_id)!).push(o); }
    // Handmatige deelnemers per incident
    const handDeelByInc = new Map<number, Record<string, unknown>[]>();
    for (const d of handDeel) { const k = Number(d.incident_id); if (!ploegHids.has(k)) continue; (handDeelByInc.get(k) ?? handDeelByInc.set(k, []).get(k)!).push(d); }

    const minUit = (iso: string, begin: string): number | null => {
      const a = new Date(begin).getTime(), b = new Date(iso).getTime();
      if (!isFinite(a) || !isFinite(b)) return null;
      const min = (b - a) / 60000;
      return (min >= 0 && min <= 60) ? min : null;   // onrealistische waarden negeren
    };
    // Eén consistent meldingstype-schema. VP levert al nette hoofdcategorieën (Brand, Leefmilieu,
    // Ongeval, Gezondheid, Alarm, Dienstverlening); de handmatige meldingen zijn vrije tekst
    // ("Buitenbrand", "Luid/optisch alrm (VE: 1) Aldi", "Woningbrand (schoorsteen)", "kazerneren…").
    // normType vouwt beide in dezelfde 6 categorieën, zodat de lijst overzichtelijk en consistent blijft.
    const CANON = ["Brand", "Alarm", "Ongeval", "Gezondheid", "Leefmilieu", "Dienstverlening"];
    const normType = (raw: string | null | undefined): string => {
      const s = String(raw ?? "").toLowerCase().trim();
      if (!s) return "Overig";
      const direct = CANON.find((c) => c.toLowerCase() === s);
      if (direct) return direct;
      if (/oms|brandmeld|automat|luid\/?optisch|optisch alrm|optisch alarm|\balrm\b|\balarm\b/.test(s)) return "Alarm";
      if (/reanim|\baed\b|gezond|ambu|medisch|liftops|tilassist|co-?meld/.test(s)) return "Gezondheid";
      if (/ongev|letsel|beknel|aanrijd|verkeer|te water|duik/.test(s)) return "Ongeval";
      if (/stank|gaslek|gaslucht|wateroverlast|milieu|gevaarlijk|gev\.? ?stof|\bstof\b|olie|storm|dier/.test(s)) return "Leefmilieu";
      if (/brand|rook|schoorsteen/.test(s)) return "Brand";
      if (/dienstverlen|hulpverlen|nacontrole|assist|herbezet|kazerne|ondersteun/.test(s)) return "Dienstverlening";
      return "Overig";
    };

    // VP levert kale subtype-codes (meldings_classificatie_2: "Buiten", "Gebouw", …). Deze tabel maakt
    // er nette, consistente labels van. Sleutel = "<hoofd>|<ruwe VP-waarde>". Handmatige uitrukken slaan
    // het nette label al rechtstreeks op, dus die vallen vanzelf door de fallback (ongewijzigd) en komen
    // op dezelfde noemer uit als de VP-regels. VP's eigen "Overig" blijft "Overig" (onderaan gebundeld).
    const SUBLABEL: Record<string, string> = {
      "Brand|Buiten": "Buitenbrand", "Brand|Gebouw": "Gebouwbrand", "Brand|Bijgebouw": "Bijgebouwbrand",
      "Brand|Wegvervoer": "Voertuigbrand", "Brand|Scheepvaart": "Scheepsbrand", "Brand|Specifiek": "Specifiek object",
      "Brand|Schoorsteen": "Schoorsteenbrand",
      "Alarm|Autom. brand": "Automatische melding (OMS)", "Alarm|Luid/optisch alarm": "Luid/optisch alarm",
      "Dienstverlening|Dieren": "Dierhulpverlening", "Dienstverlening|Brandweer": "Brandweerassistentie",
      "Gezondheid|Reanimatie": "Reanimatie/AED",
      "Leefmilieu|Stank/Hinder. Lucht": "Stank-/luchthinder", "Leefmilieu|Water/weer problemen": "Water-/weeroverlast",
      "Ongeval|Wegvervoer": "Verkeersongeval", "Ongeval|Overig": "Overig",
    };
    const mooiSub = (hoofd: string, raw: string | null | undefined): string | null => {
      const r = String(raw ?? "").trim();
      if (!r) return null;
      if (r === "Overig") return "Overig";
      return SUBLABEL[hoofd + "|" + r] ?? r;
    };

    // NBL's eigen voertuigen: TS = 5231, VEB = 5221 (op nummer identificeren, want andere posten
    // hebben óók soort "TS"; de VEB heeft bij ons soort "VK").
    const isTS = (e: Eenheid) => String(e.eenheid_naam ?? "").endsWith("5231");
    const isVEB = (e: Eenheid) => String(e.eenheid_naam ?? "").endsWith("5221");
    // Bemanning = NBL-leden (opkomst 3) gekoppeld aan het ingezette voertuig, zónder cap of correctie:
    // de telling volgt VP eerlijk. Klopt een bezetting niet met de regel (max 1 bevelvoerder, 1 chauffeur,
    // 4 manschappen, 1 aspirant = 7), dan is dat een VP-registratiefout die aan de bron (in VP) hoort te
    // worden opgeschoond — niet hier algoritmisch weggegokt (dat zou willekeur zijn).
    // Voertuigtijd = uitgerukt − alarm (0–60 min geldig), anders null.
    const voertuigTijd = (e: Eenheid | null): number | null => {
      if (!e || !e.alarm || !e.uitgerukt) return null;
      const m = (Date.parse(String(e.uitgerukt)) - Date.parse(String(e.alarm))) / 60000;
      return (isFinite(m) && m >= 0 && m <= 60) ? m : null;
    };

    type PInc = { begin_op: string; w?: number; p1: boolean; type: string; sub: string | null; crew: number; uitruk_min: number | null; bron: "ts" | "veb" | null; reanim: boolean; plaats: string | null; straat: string | null; ts: boolean; veb: boolean; hand: boolean };
    // Teldefinitie: één voertuig-inzet = één uitruk. Een incident met TS én VEB telt dus 2× — ook in de
    // meldingstypen, zodat die optellen tot hetzelfde totaal als de rest.
    const voertuigenPerGid = new Map<number, number>();
    for (const r of refRows) if (r.gid != null) voertuigenPerGid.set(r.gid, (voertuigenPerGid.get(r.gid) ?? 0) + 1);
    const pins: PInc[] = [];
    for (const gid of ploegGids) {
      const i = incById.get(gid); if (!i) continue;
      const rows = opkByGid.get(gid) ?? [];
      const eenh: Eenheid[] = Array.isArray(i.eenheden) ? i.eenheden : [];
      const tsE = eenh.find(isTS) ?? null;
      const vebE = eenh.find(isVEB) ?? null;
      // Uitruktijd van het ingezette voertuig: TS indien uitgerukt, anders de VEB. Zo is de uitruktijd
      // óók gevuld bij VEB-inzetten; alleen bij een gealarmeerde-maar-niet-uitgerukte TS blijft 'ie leeg.
      let um = voertuigTijd(tsE); let bron: "ts" | "veb" | null = um != null ? "ts" : null;
      if (um == null) { um = voertuigTijd(vebE); bron = um != null ? "veb" : null; }
      // Bemanning op het ingezette voertuig: NBL-leden (opkomst 3) gekoppeld aan dat voertuig.
      // (opkByGid is al tot NBL-ploegleden beperkt.) Alle responders meetellen gaf de 9/10-uitschieters.
      const uit = rows.filter((o) => o.opkomst === 3);
      const seat = tsE ? tsE.id : (vebE ? vebE.id : null);
      const crew = seat != null ? new Set(uit.filter((o) => Number(o.eenheid_id) === Number(seat)).map((o) => o.user_id)).size : 0;
      const vpHoofd = normType(i.classificatie);
      pins.push({ begin_op: i.begin_op, w: voertuigenPerGid.get(gid) ?? 1, p1: isP1(i), type: vpHoofd, sub: mooiSub(vpHoofd, i.sub_classificatie), crew, uitruk_min: um, bron, reanim: /reanim/i.test(String(i.classificatie ?? "")), plaats: i.city_name, straat: i.street_full, ts: !!tsE, veb: !!vebE, hand: false });
    }
    for (const hid of ploegHids) {
      const h = handById.get(hid); if (!h) continue;
      const deel = handDeelByInc.get(hid) ?? [];
      const crew = new Set(deel.filter((d) => Number(d.opkomst) === 3).map((d) => Number(d.user_id))).size;
      // Handmatige uitrukken (VP mist ze): tellen als TS-inzet, want zonder voertuigdata gaan we uit van de TS.
      // Classificatie: expliciet gekozen hoofd/subtype in Beheer, met terugval op normType(melding) als het
      // (nog) niet is ingevuld — zo krijgen ook handmatige meldingen een plek in de 2-niveau-indeling.
      const handHoofd = (String(h.classificatie ?? "").trim()) || normType(h.melding as string);
      pins.push({ begin_op: String(h.begin_op), p1: isP1({ prioriteit: h.prioriteit as string } as Inc), type: handHoofd, sub: mooiSub(handHoofd, h.sub_classificatie as string), crew, uitruk_min: null, bron: null, reanim: /reanim/i.test(String(h.melding ?? "")), plaats: (h.plaats as string) ?? null, straat: (h.straat as string) ?? null, ts: true, veb: false, hand: true });
    }

    const mmss = (min: number): string => { const s = Math.round(min * 60); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };

    // Uitruktijd per maand (P1, excl. reanimatie, alleen incidenten met een gemeten uitruktijd)
    const tijdSom = Array(12).fill(0), tijdN = Array(12).fill(0);
    const tijdAlle: number[] = [];
    for (const p of pins) {
      // Alleen de TS-opkomsttijd telt mee in de streefwaarde-prestatie (VEB-tijden zijn een andere norm).
      if (!p.p1 || p.reanim || p.uitruk_min == null || p.bron !== "ts") continue;
      const mnd = deelParts(p.begin_op).maand - 1;
      tijdSom[mnd] += p.uitruk_min; tijdN[mnd]++; tijdAlle.push(p.uitruk_min);
    }
    const uitruktijd_per_maand = tijdSom.map((s, i) => tijdN[i] ? Math.round((s / tijdN[i]) * 100) / 100 : null);

    // Spreiding uitruktijd (zelfde set)
    const sorted = tijdAlle.slice().sort((a, b) => a - b);
    const kwant = (q: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))] : 0;
    const STREEF = 4;
    const hist: Record<string, number> = { "< 4 min": 0, "4–5 min": 0, "5–6 min": 0, "6–7 min": 0, "> 7 min": 0 };
    for (const t of tijdAlle) { hist[t < 4 ? "< 4 min" : t < 5 ? "4–5 min" : t < 6 ? "5–6 min" : t < 7 ? "6–7 min" : "> 7 min"]++; }
    const uitruktijd_spreiding = sorted.length ? {
      n: sorted.length,
      gemiddeld_tekst: mmss(sorted.reduce((a, b) => a + b, 0) / sorted.length),
      mediaan_tekst: mmss(kwant(0.5)), p90_tekst: mmss(kwant(0.9)), streef: STREEF,
      binnen_streef_pct: Math.round(sorted.filter((t) => t <= STREEF).length / sorted.length * 100),
      histogram: [["< 4 min", hist["< 4 min"]], ["4–5 min", hist["4–5 min"]], ["5–6 min", hist["5–6 min"]], ["6–7 min", hist["6–7 min"]], ["> 7 min", hist["> 7 min"]]],
    } : null;

    // Opkomst op de TS: alleen VP TS-inzetten (VEB-only hoort hier niet; handmatige uitrukken hebben
    // geen betrouwbare bezettingsdata — daar kwamen de 1/3-uitschieters vandaan) waarbij de post
    // daadwerkelijk uitrukte (bemanning >= 1). Bemanning = operationele crew (zonder aspiranten), 4–7.
    const turnout = pins.filter((p) => p.ts && !p.hand && p.crew > 0);
    const opkVerd: Record<number, number> = {};
    for (const p of turnout) opkVerd[p.crew] = (opkVerd[p.crew] || 0) + 1;
    const crews = turnout.map((p) => p.crew);
    const opkomst = turnout.length ? {
      gemiddeld: Math.round(crews.reduce((a, b) => a + b, 0) / crews.length * 10) / 10,
      norm: 6, min: Math.min(...crews), max: Math.max(...crews),
      verdeling: Object.keys(opkVerd).map(Number).sort((a, b) => a - b).map((k) => [k, opkVerd[k]]),
    } : null;

    // Meldingstypen: vaste categorieënset (normType), op aantal gesorteerd met "Overig" altijd onderaan.
    const typeTel: Record<string, number> = {};
    for (const p of pins) typeTel[p.type] = (typeTel[p.type] || 0) + (p.w ?? 1);
    const meldingstypen = Object.entries(typeTel).sort((a, b) =>
      a[0] === "Overig" ? 1 : b[0] === "Overig" ? -1 : b[1] - a[1]
    );

    // Meldingstypen in 2 niveaus: hoofdcategorie (normType) + specifiek subtype (VP meldings_classificatie_2).
    // Per hoofd max 4 benoemde subtypen + "Overig", zodat het overzichtelijk blijft. Handmatige uitrukken
    // (geen subtype) en lege subtypen vallen onder "Overig".
    const grp: Record<string, { totaal: number; subs: Record<string, number> }> = {};
    for (const p of pins) {
      const g = grp[p.type] ?? (grp[p.type] = { totaal: 0, subs: {} });
      g.totaal += (p.w ?? 1);
      const sub = p.sub || "Overig";
      g.subs[sub] = (g.subs[sub] || 0) + (p.w ?? 1);
    }
    const meldingstypen_groepen = Object.entries(grp)
      .map(([hoofd, g]) => {
        const overigN = g.subs["Overig"] || 0;
        let named = Object.entries(g.subs).filter(([s]) => s !== "Overig").map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
        let restN = overigN;
        if (named.length > 4) { restN += named.slice(4).reduce((a, s) => a + s.n, 0); named = named.slice(0, 4); }
        const subs = restN > 0 ? [...named, { label: "Overig", n: restN }] : named;
        return { hoofd, totaal: g.totaal, subs };
      })
      .sort((a, b) => a.hoofd === "Overig" ? 1 : b.hoofd === "Overig" ? -1 : b.totaal - a.totaal);

    // Recente uitrukken (laatste 8, nieuwste eerst): [datum, tijd, prio, melding, uitruktijd, bemanning]
    const recente_uitrukken = pins.slice().sort((a, b) => new Date(b.begin_op).getTime() - new Date(a.begin_op).getTime()).slice(0, 8).map((p) => {
      const d = new Date(p.begin_op);
      const tijd = new Intl.DateTimeFormat("nl-NL", { timeZone: AMS, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
      const datum = new Intl.DateTimeFormat("sv-SE", { timeZone: AMS, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
      return [datum, tijd, p.p1 ? "P1" : "P2", p.type, p.uitruk_min != null ? mmss(p.uitruk_min) : "–", p.crew];
    });

    // #3 — Plaatsen, op basis van welk VOERTUIG is uitgerukt (eenheden). Elk incident telt één keer:
    // TS-only, VEB-only, of combi (beide), zodat de som = aantal uitrukken. Bron: alle VP-incidenten
    // van dit jaar met een NBL-voertuig (5231/5221), plus de handmatige uitrukken die VP NIET heeft
    // (de oude migratie bevat er veel die VP inmiddels zelf heeft; die tellen we niet dubbel).
    const plaatsTel: Record<string, { ts: number; veb: number; combi: number }> = {};
    const telPlaats = (plaats: unknown, t: boolean, v: boolean) => {
      const p = (String(plaats ?? "").trim()) || "Onbekend";
      const r = plaatsTel[p] ?? (plaatsTel[p] = { ts: 0, veb: 0, combi: 0 });
      if (t && v) r.combi++; else if (t) r.ts++; else if (v) r.veb++;
    };
    const vpTijden: number[] = [];
    let vpCount = 0;
    for (const i of incById.values()) {
      if (jaarVan(i.begin_op) !== JAAR) continue;
      const eenh: Eenheid[] = Array.isArray(i.eenheden) ? i.eenheden : [];
      const t = eenh.some(isTS), v = eenh.some(isVEB);
      if (!t && !v) continue;                 // geen NBL-voertuig → niet onze inzet
      vpTijden.push(new Date(i.begin_op).getTime());
      telPlaats(i.city_name, t, v);
      vpCount++;
    }
    // Handmatige uitrukken die VP mist, zó dat de som exact op het totaal (n) uitkomt: we pakken
    // precies (n − VP-incidenten) handmatige, de regels met de grootste afstand tot een VP-incident
    // (dus het meest zeker écht ontbrekend; de oude migratie bevat er veel die VP inmiddels zelf heeft).
    const gapTotVP = (t: number) => vpTijden.length ? Math.min(...vpTijden.map((x) => Math.abs(x - t))) : Infinity;
    const nodig = Math.max(0, n - vpCount);
    handInc
      .filter((h) => !h.concept && jaarVan(String(h.begin_op)) === JAAR)   // concepten telt het portaal zelf apart
      .map((h) => ({ h, gap: gapTotVP(new Date(String(h.begin_op)).getTime()) }))
      .sort((a, b) => b.gap - a.gap)
      .slice(0, nodig)
      .forEach(({ h }) => telPlaats(h.plaats, true, false));
    const plaatsen = Object.entries(plaatsTel)
      .map(([plaats, r]) => ({ plaats, ts: r.ts, veb: r.veb, combi: r.combi, totaal: r.ts + r.veb + r.combi }))
      .filter((p) => p.totaal > 0)
      .sort((a, b) => b.totaal - a.totaal);

    // Vorig jaar als vergelijking: per maand en totaal uit VP+handmatig (voor de rollover per 1 januari;
    // in 2027 is 2026 het vergelijkingsjaar). Leeg als dat jaar nog niet in de database staat.
    const VORIG = JAAR - 1;
    let refVorig = ""; let refVorigN = -1;
    for (const l of ploeg) { const uid = String(l.vp_id); const m = overlay(uid, VORIG).length; if (m > refVorigN) { refVorigN = m; refVorig = uid; } }
    const vorigRows = refVorig ? overlay(refVorig, VORIG) : [];
    const vorigInc = uniekPerIncident(vorigRows);
    const vorig_per_maand = Array(12).fill(0);
    for (const r of vorigInc) vorig_per_maand[deelParts(r.inc.begin_op).maand - 1]++;
    const jaar_vorig = vorigInc.length;
    // Zelfde periode vorig jaar: t/m dezelfde kalenderdag (Amsterdam), zelfde telling als vorig_per_maand.
    const mmddNu = vandaagISO.slice(5, 10);
    const vorig_tot_vandaag = vorigInc.filter((r) => new Intl.DateTimeFormat("sv-SE", { timeZone: AMS, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(r.inc.begin_op)).slice(5, 10) <= mmddNu).length;

    // ===== Nog te synchroniseren: concept-uitrukken (automatisch uit P2000) die VP en Beheer nog niet
    // hebben. Die tonen we wél in het portaal (telling, maand, prio, dagdeel, plaats, recente uitrukken),
    // maar alles wat alleen VP levert (uitruktijd, bezetting, opkomst per lid) staat als "nog te
    // synchroniseren". Zodra VP (of een handmatige uitruk) binnen 2 uur bestaat, valt de concept weg. =====
    const TS_CAP = "001404418", VEB_CAP = "001404413";
    const capsPerInc = new Map<number, Set<string>>();
    for (const m of p2kRows as Array<Record<string, unknown>>) {
      const pid = Number(m.incident_id ?? m.dashpatch_id); if (!pid) continue;
      const set = capsPerInc.get(pid) ?? capsPerInc.set(pid, new Set()).get(pid)!;
      set.add(String(m.capcode));
      const ruw = m.ruw as { capcodes?: Array<{ id?: string }> } | null;
      for (const c of (ruw?.capcodes ?? [])) if (c?.id) set.add(String(c.id));
    }
    const handTijden = (handInc as Array<Record<string, unknown>>).filter((h) => !h.concept).map((h) => Date.parse(String(h.begin_op))).filter((t) => isFinite(t));
    const schoon = (txt: string, plaats: string) => {
      let t = txt.replace(/^\s*(prio|p)\s*\d\s*/i, "").replace(/\b[A-Z]{2,4}-\d{2}\b\s*/, "").replace(/(\s+\d{5,6})+\s*$/, "");
      if (plaats) t = t.replace(new RegExp("\\s*" + plaats.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*$", "i"), "");
      return t.trim() || txt.trim();
    };
    // P2000 levert de straat niet apart: we halen hem uit het eind van de tekst (…straat/weg/dijk/…, evt. huisnr.).
    const STRAAT_RE = /((?:(?:Oude|Nieuwe|Lange|Korte|Hoge|Lage|Grote|Kleine|Burgemeester|Burg\.|Dr\.|Prins|Koningin|Sint|St\.)\s+)?[A-Za-zÀ-ÿ'.-]*(?:straat|straatje|weg|laan|dijk|dijkje|kade|plein|singel|pad|dreef|hof|gracht|steeg|markt|baan|wal|dam|haven|park|veld|erf|zoom|ring|plantsoen|boulevard|polder|kreek|vliet|weide|akker|hoek|kanaal)(?:\s+\d+[a-zA-Z]?)?)\s*$/i;
    const splitStraat = (t: string) => { const m = t.match(STRAAT_RE); return m && (m.index ?? 0) > 0 ? { melding: t.slice(0, m.index).trim(), straat: m[1].trim() } : { melding: t, straat: null as string | null }; };
    const conceptSub = (t: string, hoofd: string): string | null => {
      const s = t.toLowerCase();
      if (hoofd === "Brand") { if (/schoorsteen/.test(s)) return "Schoorsteenbrand"; if (/woning|gebouw|pand|bedrijf|schuur|loods/.test(s)) return "Gebouwbrand"; if (/voertuig|auto|vrachtwagen|\bbus\b/.test(s)) return "Voertuigbrand"; if (/buiten|berm|container|afval|riet|gras|bos/.test(s)) return "Buitenbrand"; if (/schip|boot|vaartuig/.test(s)) return "Scheepsbrand"; }
      if (hoofd === "Alarm") { if (/oms|automatisch|brandmeld/.test(s)) return "Automatische melding (OMS)"; if (/luid|optisch/.test(s)) return "Luid/optisch alarm"; }
      if (hoofd === "Gezondheid" && /reanim|\baed\b/.test(s)) return "Reanimatie/AED";
      if (hoofd === "Ongeval" && /verkeer|aanrijd|wegvervoer/.test(s)) return "Verkeersongeval";
      return null;
    };
    const concepten = (handInc as Array<Record<string, unknown>>)
      .filter((h) => h.concept && h.begin_op && jaarVan(String(h.begin_op)) === JAAR && !handDubbel(h.begin_op)
        && !handTijden.some((x) => Math.abs(x - Date.parse(String(h.begin_op))) <= 2 * 3600 * 1000))
      .map((h) => {
        const iso = String(h.begin_op), d = new Date(iso);
        const caps = capsPerInc.get(Number(h.p2000_incident_id)) ?? new Set<string>();
        const veb = caps.has(VEB_CAP), ts = caps.has(TS_CAP) || !veb;   // onbekend -> TS
        const plaats = String(h.plaats ?? "");
        return {
          id: Number(h.id),
          datum: new Intl.DateTimeFormat("sv-SE", { timeZone: AMS, year: "numeric", month: "2-digit", day: "2-digit" }).format(d),
          tijd: new Intl.DateTimeFormat("nl-NL", { timeZone: AMS, hour: "2-digit", minute: "2-digit", hour12: false }).format(d),
          maand: deelParts(iso).maand, dagdeel: dagdeel(iso),
          prio: Number(h.prioriteit) === 1 ? "P1" : "P2",
          ...splitStraat(schoon(String(h.melding ?? ""), plaats)), plaats: plaats || null, ts, veb,
          type: normType(String(h.melding ?? "")), sub: conceptSub(String(h.melding ?? ""), normType(String(h.melding ?? ""))),
        };
      })
      .sort((a, b) => (b.datum + b.tijd).localeCompare(a.datum + a.tijd));

    const ploegOut = {
      per_maand,
      prioriteit: [["P1", meta.n_prio1], ["P2", meta.n_prio2]],
      dagdeel: [["Ochtend", dd.Ochtend], ["Middag", dd.Middag], ["Avond", dd.Avond], ["Nacht", dd.Nacht]],
      uitruktijd_per_maand, uitruktijd_spreiding, opkomst, meldingstypen, meldingstypen_groepen, recente_uitrukken, plaatsen,
      jaar_huidig: n, vorig_per_maand, jaar_vorig, vorig_jaar: VORIG, vorig_tot_vandaag, vandaag: vandaagISO,
    };

    // Veiligheid: nooit lege cijfers wegschrijven (zou de goede cijfers in het portaal overschrijven).
    // Uitzondering: per 1 januari is het nieuwe jaar terecht leeg zolang het vorige jaar cijfers heeft.
    if (!ledenUit.length || (!n && !jaar_vorig)) return json({ ok: false, error: "Geen uitrukdata gevonden — niets weggeschreven." }, 200);

    const bijgewerkt = new Intl.DateTimeFormat("sv-SE", { timeZone: AMS, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date()).replace(" ", "T");
    const payload = { bijgewerkt, jaar: JAAR, meta: { ...meta, gem }, leden: ledenUit, ploeg: ploegOut, concepten };

    const { error } = await admin.from("uitruk_aggregaten").upsert({ id: 1, data: payload });
    if (error) return json({ ok: false, error: error.message }, 500);
    // Compacte diagnose om de totaaltelling te kunnen controleren (VP vs handmatig, en welke incidenten).
    const beschrijf = (rows: Row[]) => rows
      .map((r) => ({ d: r.inc.begin_op.slice(0, 10), bron: r.gid != null ? "vp" : "hand", id: r.gid ?? r.hid, eenheid: r.eenheid_id }))
      .sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0);
    const debug = {
      n_vp: ploegGids.size, n_hand: ploegHids.size,
      hand_dubbel_genegeerd: handInc.filter((h) => handDubbel(h.begin_op)).length,
      incidenten: beschrijf(refInc),
      vorig_jaar_n: jaar_vorig, vorig_incidenten: beschrijf(vorigInc),
    };
    return json({ ok: true, n_uitrukken: n, leden: ledenUit.length, bijgewerkt, debug });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message ?? e) }, 500);
  }
});
