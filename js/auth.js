import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.47.10/+esm';

const { SUPABASE_URL, SUPABASE_KEY, KWALS, VAPID_PUBLIC } = window.NBL_CONFIG;
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

/* Bijlagen (ploegfoto's, nieuwsbijlagen, agenda) staan in een PRIVÉ storage-bucket. In de database staat
   nog de oude 'public'-link; bij het tonen wisselen we die om voor een tijdelijke ondertekende link
   (alleen ingelogde leden kunnen die aanmaken). */
const BIJLAGE_PREFIX = SUPABASE_URL + '/storage/v1/object/public/bijlagen/';
const bijlageGetekend = {};
function bijlagePad(url){ return (url && url.startsWith(BIJLAGE_PREFIX)) ? decodeURIComponent(url.slice(BIJLAGE_PREFIX.length).split('?')[0]) : null; }
function bijlage(url){ if(!url) return url; return bijlagePad(url) ? (bijlageGetekend[url] || '') : url; }
async function tekenBijlagen(urls){
  const nodig = [...new Set((urls||[]).filter(u => bijlagePad(u) && !bijlageGetekend[u]))];
  if(!nodig.length) return;
  try{
    const { data } = await supabase.storage.from('bijlagen').createSignedUrls(nodig.map(bijlagePad), 12 * 3600);
    (data||[]).forEach((d, i) => { if(d && d.signedUrl) bijlageGetekend[nodig[i]] = d.signedUrl; });
  }catch(e){ /* zonder ondertekening blijft de bijlage leeg */ }
}

// Service worker registreren (voor "app op beginscherm" + pushmeldingen).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

const $  = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const toon  = id => { ['#auth','#app'].forEach(x => $(x).hidden = (x !== id)); };
const kaart = id => { ['#c-login','#c-reset','#c-nieuw'].forEach(x => $(x).hidden = ('#'+id !== x)); };
function melding(el, tekst, type){ const m = $(el); m.textContent = tekst; m.className = 'melding' + (type ? ' '+type : ''); }

let rolHuidig = 'lid';
// Geen statische persoonsgegevens meer op de website: beschikbaarheid komt alleen nog live (na inloggen) uit Supabase.
window.NBL_BESCHIKBAARHEID = window.NBL_BESCHIKBAARHEID || { meta: { gem: {} }, leden: [] };
const BESCH_VELDEN = ['uren_totaal','uren_odw','pct_uren_odw','mee_totaal','pct_mee_totaal','mee_p1','pct_mee_p1','mee_p2','pct_mee_p2','mee_odw','pct_mee_odw','mee_overig','pct_mee_overig','odw_p1','pct_odw_p1','odw_p2','pct_odw_p2','overig_p1','pct_overig_p1','overig_p2','pct_overig_p2'];
function beschRij(B, naam){ let r = B.leden.find(l => l.naam === naam); if(!r){ r = { naam }; for(const v of BESCH_VELDEN) r[v] = 0; B.leden.push(r); } return r; }
let magWedstrijd = false;   // wedstrijden/ploeg beheren: beheerder óf kwalificatie wedstrijdbeheer
let leden = [];
let verjaardagen = [];
let wedstrijden = [];

const hash = new URLSearchParams(location.hash.slice(1));
const flow = hash.get('type');
// Korte, pre-fetch-bestendige uitnodigingslink: ?u=<code>. De code wordt pas bij de knopdruk
// "Wachtwoord instellen" ingewisseld (claim), dus een WhatsApp-preview verbruikt 'm niet.
const inviteCode = new URLSearchParams(location.search).get('u');
let herstelModus = (flow === 'recovery' || flow === 'invite') || !!inviteCode;

/* ============ TABBLADEN ============ */
const TABS = ['overzicht','nieuws','beschikbaarheid','paraatheid','uitrukken','mijn','oefeningen','wedstrijden','kazerne'];
let tabHuidig = 'overzicht';
function toonTab(naam){
  tabHuidig = naam;
  try{ localStorage.setItem('nbl_tab', naam); localStorage.setItem('nbl_tab_ts', String(Date.now())); }catch(e){}   // onthoud het tabblad kort (alleen voor een snelle app-wissel)
  TABS.forEach(t => { const v = $('#view-'+t); if(v) v.hidden = (t !== naam); });
  $$('.tabknop').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === naam)));
  if(naam === 'nieuws') markeerNieuwsGelezen();
  if(naam === 'kazerne') laadReserveringen();
  if(naam === 'oefeningen') laadOefeningen();
  if(naam === 'uitrukken' && window.NBLDash) window.NBLDash.tekenGrafieken();
  if(naam === 'mijn') laadMijnUitrukken();
  if(naam === 'wedstrijden') laadWedstrijden();
  scrollTo(0,0);
}
$$('.tabknop').forEach(b => b.addEventListener('click', () => toonTab(b.dataset.tab)));

/* Handmatige uitruk-correcties uit de tabel halen en omzetten naar de vorm die renderMijn verwacht
   ({toevoegen:[...], verwijderen:[...]}). RLS geeft elke ingelogde gebruiker leesrecht; we filteren
   later per ploeglid op user_id. */
async function haalCorrecties(){
  try{
    const [{ data: deel }, { data: verb }] = await Promise.all([
      supabase.from('uitruk_deelnemers').select('user_id,opkomst,rol,incident:uitruk_incidenten(begin_op,tijd_bekend,prioriteit,melding,straat,plaats)'),
      supabase.from('uitruk_verbergen').select('user_id,gebeurtenis_id,eenheid_id,opkomst'),
    ]);
    const toevoegen = (deel || []).filter(d => d.incident).map(d => ({
      user_id:d.user_id, opkomst:d.opkomst, rol:d.rol,
      begin_op:d.incident.begin_op, tijd_bekend:d.incident.tijd_bekend, prioriteit:d.incident.prioriteit,
      melding:d.incident.melding, straat:d.incident.straat, plaats:d.incident.plaats,
    }));
    const verwijderen = (verb || []).filter(v => v.opkomst == null).map(v => ({ user_id:v.user_id, gebeurtenis_id:v.gebeurtenis_id, eenheid_id:v.eenheid_id }));
    const overschrijven = (verb || []).filter(v => v.opkomst != null).map(v => ({ user_id:v.user_id, gebeurtenis_id:v.gebeurtenis_id, eenheid_id:v.eenheid_id, opkomst:v.opkomst }));
    return { toevoegen, verwijderen, overschrijven };
  }catch(e){ return { toevoegen:[], verwijderen:[] }; }
}

/* Mijn uitrukken: leest de eigen opkomst-regels uit Supabase (RLS geeft alleen eigen regels). */
// Niet permanent cachen: elke keer dat het tabblad opent opnieuw laden, zodat een zojuist in
// Beheer toegevoegde handmatige uitruk meteen zichtbaar is (alleen een vlag om dubbel-laden te
// voorkomen als er al een fetch loopt).
let mijnBezig = false;
async function laadMijnUitrukken(){
  if(!window.NBLDash || !window.NBLDash.renderMijn) return;
  if(mijnBezig) return; mijnBezig = true;
  try{
    const { data, error } = await supabase
      .from('vp_opkomst')
      .select('user_id,opkomst,rol,eenheid_id,uitgerukt_op,terug_op,incident:vp_incidenten(gebeurtenis_id,nummer,begin_op,prioriteit,city_name,street_full,object_functie,classificatie,eenheden)')
      .order('id', { ascending:false });
    const rijen = error ? [] : (data || []);
    // Handmatige correcties (Excel-leidend) over de VP-data heen leggen, alleen voor het
    // ingelogde ploeglid. De correcties komen nu uit de tabel uitruk_correcties (beheerbaar in
    // Beheer), niet meer uit het statische correcties.js. RLS op vp_opkomst levert enkel de eigen
    // regels, dus het VP-id leiden we af uit de eerste eigen regel.
    const alle = await haalCorrecties();
    const uid = rijen.length ? rijen[0].user_id : null;
    // Opkomst-overschrijvingen uit Beheer op de eigen VP-regels toepassen (zelfde bron als de aggregatie).
    for(const ov of (alle.overschrijven||[])){
      if(uid==null || String(ov.user_id)!==String(uid)) continue;
      for(const r of rijen){
        const g = r.incident && r.incident.gebeurtenis_id;
        if(String(g)===String(ov.gebeurtenis_id) && (ov.eenheid_id==null || String(r.eenheid_id)===String(ov.eenheid_id))) r.opkomst = ov.opkomst;
      }
    }
    const corr = (uid == null) ? { toevoegen:[], verwijderen:[] } : {
      toevoegen:  (alle.toevoegen  || []).filter(t => String(t.user_id) === String(uid)),
      verwijderen:(alle.verwijderen|| []).filter(v => String(v.user_id) === String(uid)),
    };
    // Buurpost-regels eruit: voor NBL telt alléén wat op een NBL-eenheid gebeurde (TS = …5231,
    // VEB = …5221). Reed iemand mee vanuit een buurpost (bijv. Oud-Beijerland), dan is dat géén
    // NBL-uitruk; op de NBL-eenheid staat 'ie dan "niet opgekomen", en dát hoort hier te staan.
    const isNblEenheid = naam => /(5231|5221)$/.test(String(naam || ''));
    const nblRijen = rijen.filter(r => {
      if(r.eenheid_id == null) return true;                         // hele incident / onbekend: houden
      const eenh = r.incident && Array.isArray(r.incident.eenheden) ? r.incident.eenheden : null;
      if(!eenh) return true;                                        // geen eenheid-info: niet wegfilteren
      const u = eenh.find(e => String(e.id) === String(r.eenheid_id));
      return !u || isNblEenheid(u.eenheid_naam);                    // alleen een herkende buurpost valt af
    });
    // Per voertuig tellen: TS en VEB van hetzelfde incident zijn twéé uitrukken — ze worden op twee
    // eigen tijden gealarmeerd. Alleen een exacte herhaling (zelfde incident én zelfde eenheid) valt
    // samen, met de hoogste status. (Consistent met hoe het korps telt.)
    const RANG = { 3:3, 4:2, 1:1 };
    const perInc = new Map(); const losse = [];
    for(const r of nblRijen){
      const g = r.incident && r.incident.gebeurtenis_id;
      if(g == null || r.eenheid_id == null){ losse.push(r); continue; }
      const key = g + '|' + r.eenheid_id;
      const b = perInc.get(key);
      if(!b || (RANG[r.opkomst]||0) > (RANG[b.opkomst]||0)) perInc.set(key, r);
    }
    window.NBLDash.renderMijn([...perInc.values(), ...losse], corr);
  }catch(e){ window.NBLDash.renderMijn([]); }
  finally{ mijnBezig = false; }
}

/* ============ AUTH ============ */
$('#naar-reset').onclick  = () => kaart('c-reset');
$('#terug-login').onclick = () => kaart('c-login');

$('#f-login').addEventListener('submit', async e => {
  e.preventDefault();
  $('#l-knop').disabled = true; melding('#l-melding','Bezig met inloggen…');
  const { error } = await supabase.auth.signInWithPassword({ email: $('#l-email').value.trim(), password: $('#l-pw').value });
  $('#l-knop').disabled = false;
  if(error) melding('#l-melding', vertaalFout(error.message), 'fout'); else melding('#l-melding','');
});

$('#f-reset').addEventListener('submit', async e => {
  e.preventDefault();
  $('#r-knop').disabled = true; melding('#r-melding','Bezig…');
  const { error } = await supabase.auth.resetPasswordForEmail($('#r-email').value.trim(), { redirectTo: location.origin + location.pathname });
  $('#r-knop').disabled = false;
  if(error) melding('#r-melding', vertaalFout(error.message), 'fout');
  else melding('#r-melding','Als dit e-mailadres bekend is, is er een herstel-link verstuurd. Controleer je mail.', 'ok');
});

$('#f-nieuw').addEventListener('submit', async e => {
  e.preventDefault();
  if($('#n-pw').value !== $('#n-pw2').value){ melding('#n-melding','De wachtwoorden zijn niet gelijk.', 'fout'); return; }
  $('#n-knop').disabled = true; melding('#n-melding','Opslaan…');
  // Bij een korte uitnodigingslink (?u=code): verzilver nu pas het token. We halen het token_hash
  // op via de beheer-functie (publieke 'claim') en loggen ermee in; pas deze knopdruk verbruikt het.
  if(inviteCode){
    try{
      const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'claim', code: inviteCode } });
      if(error || !data || !data.ok || !data.token_hash){
        melding('#n-melding', (data && data.error) || 'Deze link is ongeldig of al gebruikt. Vraag de beheerder om een nieuwe.', 'fout');
        $('#n-knop').disabled = false; return;
      }
      const { error: vErr } = await supabase.auth.verifyOtp({ token_hash: data.token_hash, type: data.type });
      if(vErr){ melding('#n-melding', vertaalFout(vErr.message), 'fout'); $('#n-knop').disabled = false; return; }
    }catch(err){ melding('#n-melding','Er ging iets mis bij het openen van de link. Probeer het opnieuw.', 'fout'); $('#n-knop').disabled = false; return; }
  }
  const { error } = await supabase.auth.updateUser({ password: $('#n-pw').value });
  $('#n-knop').disabled = false;
  if(error){ melding('#n-melding', vertaalFout(error.message), 'fout'); }
  else { herstelModus = false; history.replaceState(null,'',location.pathname);
    melding('#n-melding','Wachtwoord opgeslagen. Je wordt ingelogd…', 'ok'); await naarApp(); }
});

$('#uitloggen').addEventListener('click', async () => { await supabase.auth.signOut(); location.reload(); });

/* ============ BEHEER-WEERGAVE ============ */
let ledenGeladen = false;
$('#beheer-knop').addEventListener('click', async () => {
  $('#tabbalk').hidden = true; $('#dash').hidden = true; $('#view-beheer').hidden = false;
  scrollTo(0,0);
  if(!ledenGeladen){ ledenGeladen = true; await laadLeden(); vulBeheerSelects(); laadUitrukken(); }
});
$('#terug-knop').addEventListener('click', () => {
  $('#view-beheer').hidden = true; $('#tabbalk').hidden = false; $('#dash').hidden = false;
  scrollTo(0,0);
});

async function naarApp(){
  const { data: { user } } = await supabase.auth.getUser();
  if(!user){ startAuth(); return; }
  let naam = user.email, rol = 'lid';
  const { data: prof } = await supabase.from('profielen').select('naam,rol,actief').eq('id', user.id).maybeSingle();
  if(prof){ naam = prof.naam || naam; rol = prof.rol || 'lid';
    if(prof.actief === false){ await supabase.auth.signOut(); startAuth('Je account is gedeactiveerd. Neem contact op met de beheerder.'); return; } }
  rolHuidig = rol;
  mijnUserId = user.id;
  mijnNaam = naam;
  // Baseline; het nieuws-recht (kwalificatie "nieuwsbeheer" op het lid) komt er in laadNieuws bij.
  magNieuws = (rol === 'beheerder');
  $('#wie-naam').textContent = naam;
  $('#wie-rol').textContent = rol === 'beheerder' ? 'Beheerder' : 'Lid';
  $('#beheer-knop').hidden = (rol !== 'beheerder');
  // Wedstrijd-beheerrecht: beheerder óf de kwalificatie 'wedstrijdbeheer' op het eigen lid.
  magWedstrijd = (rol === 'beheerder');
  try{
    const { data: eigenLid } = await supabase.from('leden').select('wedstrijdbeheer,naam,voornaam,achternaam').ilike('email', user.email).maybeSingle();
    if(eigenLid && eigenLid.wedstrijdbeheer) magWedstrijd = true;
    // Geen naam in het profiel? Dan de naam uit de ledenlijst gebruiken i.p.v. het e-mailadres.
    if(eigenLid && (!mijnNaam || mijnNaam.includes('@'))){
      const ln = ledNaam(eigenLid);
      if(ln){ mijnNaam = ln; $('#wie-naam').textContent = ln; }
    }
  }catch(e){}
  toon('#app');
  // Kom alleen terug op het laatst gebruikte tabblad bij een snelle app-wissel (binnen 30 min);
  // na een harde afsluiting / lange tijd start het portaal altijd op Overzicht.
  let startTab = 'overzicht';
  try{
    const bewaard = localStorage.getItem('nbl_tab');
    const ts = Number(localStorage.getItem('nbl_tab_ts') || 0);
    if(bewaard && TABS.includes(bewaard) && ts && (Date.now() - ts) < 30*60*1000) startTab = bewaard;
  }catch(e){}
  toonTab(startTab);
  laadNieuws(user.email);
  laadVerjaardagen();
  await laadBezetting();
  await laadBeschikbaarheidUren();
  await laadAggregaten();
  if(window.NBLDash) window.NBLDash.teken();
  startBezettingRefresh();
}

/* Live uitruk-aggregaten (VP + handmatige correcties, server-side opgeteld door de Edge Function
   'uitruk_aggregaten'). We leggen ze over de statische export heen: de per-lid deelname + meta
   (beschikbaarheid.js) en de ploegtellingen per maand/prio/dagdeel (data.js). Zo werkt een
   toegevoegde uitruk overal door. Lukt het niet, dan blijven de statische cijfers staan. */
async function laadAggregaten(){
  try{
    const { data } = await supabase.from('uitruk_aggregaten').select('data').eq('id', 1).maybeSingle();
    const a = data && data.data; if(!a) return;
    // Veiligheid: alleen overlayen als er echt cijfers zijn (anders statische cijfers laten staan).
    // Een nieuw jaar met (nog) 0 uitrukken is géén lege payload: dan juist wél overnemen (jaarwisseling).
    const nieuwJaar = a.jaar != null && window.NBL_DATA && Number(a.jaar) > Number(window.NBL_DATA.jaar);
    if(!a.meta || !(a.leden && a.leden.length) || (!a.meta.n_uitrukken && !nieuwJaar)) return;
    const B = window.NBL_BESCHIKBAARHEID, D = window.NBL_DATA;
    // Jaarwisseling: de statische cijfers horen bij het vorige jaar. Zet het lopende jaar op nul zodat
    // het portaal per 1 januari leeg begint; het vorige jaar komt live terug als vergelijking.
    if(D && nieuwJaar){
      D.jaar = Number(a.jaar);
      if(D.uitrukken_per_maand) D.uitrukken_per_maand.dit_jaar = Array(12).fill(null);
      D.prioriteit = [['P1',0],['P2',0]];
      D.dagdeel = [['Ochtend',0],['Middag',0],['Avond',0],['Nacht',0]];
      D.plaatsen = []; D.meldingstypen = []; D.meldingstypen_groepen = []; D.recente_uitrukken = [];
      D.uitruktijd_per_maand = Array(12).fill(null);
      D.uitruktijd_spreiding = { n:0, streef:(D.norm&&D.norm.uitruktijd_min)||4, histogram:[], mediaan_tekst:'–', p90_tekst:'–', gemiddeld_tekst:'–', binnen_streef_pct:0 };
      D.opkomst = { gemiddeld:0, norm:6, min:0, max:0, verdeling:[] };
      window.__nblSyncBasis = null;
    }
    // Bij herladen eerst terug naar de basisstand, zodat nog-te-synchroniseren uitrukken nooit dubbel tellen.
    const SYNCVELDEN = ['uitrukken_per_maand','prioriteit','dagdeel','plaatsen','recente_uitrukken','uitrukken_per_jaar','meldingstypen','meldingstypen_groepen'];
    if(D){
      if(!window.__nblSyncBasis){ window.__nblSyncBasis = {}; for(const k of SYNCVELDEN) if(D[k]!==undefined) window.__nblSyncBasis[k] = JSON.parse(JSON.stringify(D[k])); }
      else for(const k of SYNCVELDEN) if(window.__nblSyncBasis[k]!==undefined) D[k] = JSON.parse(JSON.stringify(window.__nblSyncBasis[k]));
    }
    // Beschikbaarheid: per-lid deelname overschrijven (op naam), plus meta/denominatoren.
    if(B && a.leden){
      const perNaam = {}; for(const l of a.leden) perNaam[l.naam] = l;
      const velden = ['mee_totaal','pct_mee_totaal','mee_p1','pct_mee_p1','mee_p2','pct_mee_p2','mee_odw','pct_mee_odw','mee_overig','pct_mee_overig','odw_p1','pct_odw_p1','odw_p2','pct_odw_p2','overig_p1','pct_overig_p1','overig_p2','pct_overig_p2'];
      for(const u of a.leden){ const l = beschRij(B, u.naam); for(const v of velden) if(u[v]!=null) l[v] = u[v]; }
      if(B.meta && a.meta){ for(const k of ['n_uitrukken','n_prio1','n_prio2','n_odw','n_overig','n_odw_p1','n_odw_p2','n_overig_p1','n_overig_p2','pct_odw']) if(a.meta[k]!=null) B.meta[k] = a.meta[k];
        if(a.meta.periode_start) B.meta.periode_start = a.meta.periode_start;
        if(a.meta.periode_eind) B.meta.periode_eind = a.meta.periode_eind;
        if(a.meta.gem) B.meta.gem = a.meta.gem; }
    }
    // Overzicht/Uitrukken: ploegtellingen + alle uitruk-widgets live overschrijven.
    if(D && a.ploeg){
      const P = a.ploeg;
      if(P.per_maand && D.uitrukken_per_maand) D.uitrukken_per_maand.dit_jaar = P.per_maand.map(x=>x===0?null:x);
      if(P.prioriteit) D.prioriteit = P.prioriteit;
      if(P.dagdeel) D.dagdeel = P.dagdeel;
      // Alleen overschrijven als de live-data ÉCHT gevuld is — anders blijven de (goede) statische
      // A3-cijfers staan. Zo maakt een nog niet gesyncte uitruktijd (allemaal null) de grafieken niet leeg.
      if(P.uitruktijd_per_maand && P.uitruktijd_per_maand.some(v=>v!=null)) D.uitruktijd_per_maand = P.uitruktijd_per_maand;
      if(P.uitruktijd_spreiding && P.uitruktijd_spreiding.n) D.uitruktijd_spreiding = P.uitruktijd_spreiding;
      if(P.opkomst && P.opkomst.verdeling && P.opkomst.verdeling.length) D.opkomst = P.opkomst;
      if(P.meldingstypen && P.meldingstypen.length) D.meldingstypen = P.meldingstypen;
      if(P.meldingstypen_groepen && P.meldingstypen_groepen.length) D.meldingstypen_groepen = P.meldingstypen_groepen;
      // Recente uitrukken pas live tonen zodra er echte uitruktijden in zitten (niet allemaal "–").
      if(P.recente_uitrukken && P.recente_uitrukken.length && P.recente_uitrukken.some(r=>r[4] && r[4]!=='–')) D.recente_uitrukken = P.recente_uitrukken;
      // #3: plaatsen (TS/VEB) live.
      if(P.plaatsen && P.plaatsen.length) D.plaatsen = P.plaatsen;
      const jrNu = (a.jaar!=null?a.jaar:new Date().getFullYear());
      // Vergelijkingsjaar: zodra het vorige jaar in VP staat (rollover per 1 jan), komt de maand-
      // vergelijking live; anders blijft de statische historie staan.
      if(P.vorig_per_maand && P.vorig_per_maand.some(v=>v) && D.uitrukken_per_maand){
        D.uitrukken_per_maand.vorig_jaar = P.vorig_per_maand;
      }
      // Zelfde periode t/m vandaag (server rekent op kalenderdag); zonder dit valt het KPI terug op hele maanden.
      D.vorig_tot_vandaag = (typeof P.vorig_tot_vandaag==='number') ? P.vorig_tot_vandaag : null;
      // Meerjaren: lopend jaar live; vorig jaar bevriezen op zijn live-eindstand zodra beschikbaar.
      if(Array.isArray(D.uitrukken_per_jaar)){
        const zet = (jr, n) => { if(n==null) return; const rij = D.uitrukken_per_jaar.find(x=>x[0]===jr); if(rij) rij[1]=n; else D.uitrukken_per_jaar.push([jr,n]); };
        if(P.jaar_huidig!=null) zet(jrNu, P.jaar_huidig);
        if(P.jaar_vorig) zet(jrNu-1, P.jaar_vorig);
        D.uitrukken_per_jaar.sort((x,y)=>x[0]-y[0]);
      }
    }
    // Nog te synchroniseren: alarmeringen die automatisch uit P2000 komen en die Veiligheidspaspoort nog
    // niet heeft geleverd. Ze tellen wél mee (aantal, maand, prio, dagdeel, plaats, recente uitrukken);
    // uitruktijd, bezetting en opkomst per lid volgen pas na de synchronisatie. TS + VEB = 2 uitrukken.
    const C = Array.isArray(a.concepten) ? a.concepten : [];
    if(D) D.te_synchroniseren = C;
    // Rood bolletje op het tabblad Mijn uitrukken zolang er uitrukken op synchronisatie wachten;
    // verdwijnt vanzelf zodra VP ze geleverd heeft (dan levert de aggregatie ze niet meer als concept).
    zetSyncBadge(C.length);
    if(D && C.length){
      const tel = c => (c.ts && c.veb) ? 2 : 1;
      // Kopieën maken: deze velden kunnen naar de opgehaalde payload verwijzen, die we niet willen wijzigen.
      for(const k of ['prioriteit','dagdeel','plaatsen','meldingstypen','meldingstypen_groepen']) if(D[k]) D[k] = JSON.parse(JSON.stringify(D[k]));
      const dj = D.uitrukken_per_maand && D.uitrukken_per_maand.dit_jaar;
      const plus = (rijen, sleutel, n) => { if(!Array.isArray(rijen)) return; const r = rijen.find(x=>x[0]===sleutel); if(r) r[1] = (r[1]||0) + n; else rijen.push([sleutel, n]); };
      let totaal = 0;
      for(const c of C){
        const n = tel(c); totaal += n;
        if(dj && c.maand) dj[c.maand-1] = (dj[c.maand-1]||0) + n;
        plus(D.prioriteit, c.prio, n);
        // Meldingstype (afgeleid uit de P2000-tekst), zodat de meldingstypen optellen tot het totaal.
        const hoofd = c.type || 'Overig', sub = c.sub || 'Overig';
        plus(D.meldingstypen, hoofd, n);
        if(Array.isArray(D.meldingstypen_groepen)){
          let g = D.meldingstypen_groepen.find(x=>x.hoofd===hoofd);
          if(!g){ g = { hoofd, totaal:0, subs:[] }; D.meldingstypen_groepen.push(g); }
          g.totaal += n;
          const sb = g.subs.find(x=>x.label===sub); if(sb) sb.n += n; else g.subs.push({ label:sub, n });
          g.subs.sort((x,y)=> x.label==='Overig' ? 1 : y.label==='Overig' ? -1 : y.n-x.n);
          D.meldingstypen_groepen.sort((x,y)=> x.hoofd==='Overig' ? 1 : y.hoofd==='Overig' ? -1 : y.totaal-x.totaal);
        }
        plus(D.dagdeel, c.dagdeel, n);
        if(Array.isArray(D.plaatsen)){
          const naam = c.plaats || 'Onbekend';
          let p = D.plaatsen.find(x=>x.plaats===naam);
          if(!p){ p = { plaats:naam, ts:0, veb:0, combi:0, totaal:0 }; D.plaatsen.push(p); }
          if(c.ts && c.veb) p.combi++; else if(c.veb) p.veb++; else p.ts++;
          p.totaal = p.ts + p.veb + p.combi;
          D.plaatsen.sort((x,y)=>y.totaal-x.totaal);
        }
      }
      if(Array.isArray(D.uitrukken_per_jaar)){
        const jr = (a.jaar!=null?a.jaar:new Date().getFullYear());
        const rij = D.uitrukken_per_jaar.find(x=>x[0]===jr); if(rij) rij[1] += totaal; else D.uitrukken_per_jaar.push([jr, totaal]);
      }
      if(Array.isArray(D.recente_uitrukken)){
        const sync = C.map(c => { const loc = [c.straat, c.plaats].filter(Boolean).join(', ');
          return [c.datum, c.tijd, c.prio, (c.melding||'Alarmering') + (loc?` · ${loc}`:'') + (c.ts&&c.veb?' (TS + VEB)':c.veb?' (VEB)':''), 'SYNC', 'SYNC', true]; });
        D.recente_uitrukken = sync.concat(D.recente_uitrukken)
          .sort((x,y)=> (String(y[0])+String(y[1])).localeCompare(String(x[0])+String(x[1]))).slice(0, 8);
      }
    }
  }catch(e){ /* statische cijfers blijven staan */ }
}

/* Na een Beheer-wijziging de aggregaten opnieuw laten berekenen (fire-and-forget). De dagelijkse
   pg_cron is de vangnet-herberekening; dit maakt een wijziging meteen zichtbaar bij de volgende keer
   dat iemand het portaal laadt. */
function ververAggregaten(){ try{ supabase.functions.invoke('uitruk_aggregaten').catch(()=>{}); }catch(e){} }

/* Live bezetting uit Supabase (geplande Edge Function). Valt terug op bezetting.js als er
   nog geen rij is of de query faalt. */
async function laadBezetting(){
  try{
    const { data, error } = await supabase.from('bezetting').select('data').eq('id', 1).maybeSingle();
    if(!error && data && data.data) window.NBL_BEZETTING = data.data;
  }catch(e){ /* fallback: window.NBL_BEZETTING uit bezetting.js blijft staan */ }
  // Buitendienst-log (cumulatief, per functie onder minimum) voor de opleidingsbehoefte-widget.
  try{
    const { data: bl } = await supabase.from('buitendienst_log').select('functie,minuten_onder_min,minuten_gemeten,datum');
    window.NBL_BUITENDIENST = Array.isArray(bl) ? bl : [];
  }catch(e){ window.NBL_BUITENDIENST = window.NBL_BUITENDIENST || []; }
}

/* Beschikbare uren (per lid) komen live uit Pre-Com via de dagelijkse Edge Function 'beschikbaarheid'.
   We leggen ze over de A3-data (beschikbaarheid.js) heen: alleen de uren-kolommen worden overschreven,
   de uitrukken-kolommen blijven uit de Excel. Lukt het niet, dan blijven de A3-uren staan. */
// Verloop beschikbare uren: twee personen naast elkaar, opgeteld door het jaar + per maand.
function renderVerloop(){
  const u = window.__beschUren, blok = $('#verloop-blok');
  if(!blok) return;
  const namen = u && u.leden ? Object.keys(u.leden).filter(n => Array.isArray(u.leden[n].per_dag)).sort((a,b)=>a.localeCompare(b,'nl')) : [];
  // Alleen voor de beheerder zichtbaar.
  if(rolHuidig !== 'beheerder' || namen.length < 2){ blok.hidden = true; return; }
  blok.hidden = false;
  const sa = $('#verloop-a'), sb = $('#verloop-b');
  if(!sa.options.length){
    const opt = namen.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    sa.innerHTML = opt; sb.innerHTML = opt;
    const ik = namen.find(n => mijnNaam && n.toLowerCase() === String(mijnNaam).toLowerCase()) || namen[0];
    sa.value = ik; sb.value = namen.find(n => n !== ik);
    sa.onchange = sb.onchange = renderVerloop;
  }
  const A = sa.value, Bn = sb.value, la = u.leden[A], lb = u.leden[Bn];
  const cum = arr => { let c = 0; return arr.map(n => (c += n)); };
  const ca = cum(la.per_dag), cb = cum(lb.per_dag), N = Math.max(ca.length, cb.length);
  const start = new Date((u.periode_start || '2026-01-01') + 'T12:00:00');
  const datum = i => { const d = new Date(start); d.setDate(d.getDate() + i); return d; };
  const W = 720, H = 240, L = 46, R = 10, T = 12, Bm = 26, max = Math.max(1, ca[ca.length-1]||0, cb[cb.length-1]||0);
  const x = i => L + (N <= 1 ? 0 : i / (N - 1)) * (W - L - R), y = v => T + (1 - v / max) * (H - T - Bm);
  const pad = arr => arr.map((v,i) => `${i?'L':'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  let g = '';
  const stap = max > 4000 ? 1000 : max > 1500 ? 500 : 250;
  for(let v = 0; v <= max; v += stap) g += `<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" class="vg-lijn"/><text x="${L-6}" y="${y(v)+4}" class="vg-as" text-anchor="end">${v.toLocaleString('nl-NL')}</text>`;
  const MND = ['jan','feb','mrt','apr','mei','jun','jul','aug','sep','okt','nov','dec'];
  for(let i = 0; i < N; i++){ const d = datum(i); if(d.getDate() === 1) g += `<text x="${x(i)}" y="${H-8}" class="vg-as" text-anchor="middle">${MND[d.getMonth()]}</text>`; }
  $('#verloop-svg').innerHTML = g + `<path d="${pad(cb)}" class="vg-b"/><path d="${pad(ca)}" class="vg-a"/>`;
  // Samenvatting: grootste achterstand/voorsprong en waar het kantelde
  const vers = ca.map((v,i) => v - (cb[i]||0));
  let minI = 0, maxI = 0; vers.forEach((v,i) => { if(v < vers[minI]) minI = i; if(v > vers[maxI]) maxI = i; });
  const fmtD = i => datum(i).toLocaleDateString('nl-NL',{day:'numeric',month:'short'});
  const nu = vers[vers.length-1] || 0;
  const vn = s => s.split(' ')[0];
  let t = `Nu: ${vn(A)} ${nu>=0?'+':'−'}${Math.abs(nu)} uur t.o.v. ${vn(Bn)}.`;
  if(vers[minI] < 0) t += ` Grootste achterstand: ${Math.abs(vers[minI])} uur (${fmtD(minI)}).`;
  if(vers[maxI] > 0) t += ` Grootste voorsprong: ${vers[maxI]} uur (${fmtD(maxI)}).`;
  $('#verloop-samenvatting').textContent = t;
  // Tabel per maand
  const pa = la.per_maand || [], pb = lb.per_maand || [], tm = new Date().getMonth();
  $('#verloop-tabel thead').innerHTML = `<tr><th>Maand</th><th class="r">${esc(vn(A))}</th><th class="r">${esc(vn(Bn))}</th><th class="r">Verschil</th><th class="r">Verschil opgeteld</th></tr>`;
  let c = 0;
  $('#verloop-tabel tbody').innerHTML = MND.slice(0, tm + 1).map((m,i) => { const d = (pa[i]||0) - (pb[i]||0); c += d;
    return `<tr><td>${m}</td><td class="r">${(pa[i]||0).toLocaleString('nl-NL')}</td><td class="r">${(pb[i]||0).toLocaleString('nl-NL')}</td><td class="r ${d>0?'vg-plus':d<0?'vg-min':''}">${d>0?'+':d<0?'−':''}${Math.abs(d)}</td><td class="r">${c>0?'+':c<0?'−':''}${Math.abs(c)}</td></tr>`; }).join('');
  $('#verloop-bron').textContent = u.bijgewerkt ? 'Pre-Com, bijgewerkt ' + String(u.bijgewerkt).replace('T',' ') : '';
}
async function laadBeschikbaarheidUren(){
  try{
    const { data } = await supabase.from('beschikbaarheid_uren').select('data').eq('id', 1).maybeSingle();
    const u = data && data.data; const B = window.NBL_BESCHIKBAARHEID;
    window.__beschUren = data && data.data;
    try{ renderVerloop(); }catch(e){}
    if(!u || !B) return;
    for(const [naam, lu] of Object.entries(u.leden || {})){
      const l = beschRij(B, naam); l.uren_totaal = lu.uren_totaal; l.uren_odw = lu.uren_odw; l.pct_uren_odw = lu.pct_uren_odw;
    }
    if(B.meta){
      B.meta.ploeg_uren_totaal = u.ploeg_uren_totaal;
      B.meta.ploeg_uren_odw    = u.ploeg_uren_odw;
      B.meta.ploeg_pct_odw     = u.ploeg_pct_odw;
      B.meta.uren_bijgewerkt   = u.bijgewerkt;
      if(u.periode_eind) B.meta.periode_eind = u.periode_eind;
    }
  }catch(e){ /* A3-uren blijven staan */ }
}

/* Status nu actueel houden: de Edge Function werkt de bezetting-tabel elke 5 min bij (pg_cron),
   dus halen we 'm met dezelfde frequentie opnieuw op en hertekenen we het Overzicht. Een
   openstaande pagina toont zo nooit een verouderde stand. Ververst ook meteen bij terugkeer op
   het tabblad. */
let bezettingTimer = null;
function zetSyncBadge(n){
  const mb = $('#mijn-badge'); if(!mb) return;
  mb.textContent = n > 9 ? '9+' : String(n); mb.hidden = !n;
  mb.title = n ? `${n} ${n===1?'uitruk':'uitrukken'} nog te synchroniseren met Veiligheidspaspoort` : '';
}
// Alleen het aantal nog-te-synchroniseren uitrukken ophalen (licht), zodat het rode bolletje ook
// verschijnt/verdwijnt terwijl het portaal open staat.
async function verversSyncBadge(){
  try{
    const { data } = await supabase.from('uitruk_aggregaten').select('concepten:data->concepten').eq('id', 1).maybeSingle();
    if(data) zetSyncBadge(Array.isArray(data.concepten) ? data.concepten.length : 0);
  }catch(e){ /* laat de huidige stand staan */ }
}
async function herlaadBezetting(){
  verversSyncBadge();
  await laadBezetting();
  if(window.NBLDash) window.NBLDash.teken();
}
function startBezettingRefresh(){
  if(bezettingTimer) return;                         // niet dubbel plannen
  bezettingTimer = setInterval(herlaadBezetting, 5 * 60 * 1000);   // elke 5 min, gelijk aan de Pre-Com-ophaler
  document.addEventListener('visibilitychange', () => {
    if(document.visibilityState === 'visible') herlaadBezetting();
  });
}

function startAuth(fout){ toon('#auth'); kaart('c-login'); if(fout) melding('#l-melding', fout, 'fout'); }

function vertaalFout(m){
  if(/Invalid login credentials/i.test(m)) return 'E-mailadres of wachtwoord klopt niet.';
  if(/Email not confirmed/i.test(m))      return 'Je account is nog niet bevestigd. Gebruik de link uit je uitnodigingsmail.';
  if(/rate limit|too many/i.test(m))      return 'Te veel pogingen. Probeer het over een paar minuten opnieuw.';
  if(/should be at least/i.test(m))       return 'Wachtwoord is te kort (minimaal 8 tekens).';
  if(/duplicate key|unique/i.test(m))     return 'Er bestaat al een lid met deze gegevens.';
  if(/row-level security|permission/i.test(m)) return 'Je hebt geen rechten voor deze actie.';
  return m;
}

/* ============ PLOEGLEDENBEHEER ============ */
let accountStatus = {};   // lid.id -> 'geen' | 'uitgenodigd' | 'actief'

async function laadLeden(){
  melding('#leden-melding','');
  const { data, error } = await supabase.from('leden').select('*').order('volgorde', { ascending:true });
  if(error){ melding('#leden-melding', vertaalFout(error.message), 'fout'); return; }
  leden = data || [];
  renderLeden();
  laadAccountStatus();
}

/* Accountstatus per lid ophalen via de beveiligde Edge Function (alleen beheerder). */
async function laadAccountStatus(){
  try{
    const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'status' } });
    if(!error && data && data.ok){ accountStatus = data.status || {}; renderLeden(); }
  }catch(e){ /* stil: kolom toont dan "…" */ }
}

function accountCel(l){
  const s = accountStatus[l.id];
  const groen = 'background:#E6F2EB;color:var(--groen);border-color:#c9e4d4';
  const amber = 'background:#FDF1E3;color:#B5700E;border-color:#F0D8B3';
  const bMail = `<button class="knop-rand" data-invite="${l.id}" data-via="mail" title="Verstuur uitnodigingsmail">Mail</button>`;
  const bLink = `<button class="knop-rand" data-invite="${l.id}" data-via="link" title="Maak een deelbare toegangslink">Link</button>`;
  if(s === 'actief')      return `<span class="pill" style="${groen}">Actief account</span>`;
  if(!l.email)            return `<span class="status-nee">geen e-mail</span>`;
  if(s === 'uitgenodigd') return `<span class="pill" style="${amber}">Uitgenodigd</span> ${bLink}`;
  if(s === 'geen')        return `${bMail} ${bLink}`;
  return `<span class="dim">…</span>`;
}

function renderLedenStatus(){
  const box = $('#leden-status'); if(!box) return;
  if(!accountStatus || !Object.keys(accountStatus).length){ box.innerHTML = ''; return; } // nog niet geladen
  const g = { actief:[], uitgenodigd:[], geen:[], geenmail:[] };
  leden.filter(l => l.actief !== false).forEach(l => {
    if(!l.email){ g.geenmail.push(l); return; }
    const s = accountStatus[l.id];
    if(s === 'actief') g.actief.push(l);
    else if(s === 'uitgenodigd') g.uitgenodigd.push(l);
    else g.geen.push(l);
  });
  const nm = l => esc(l.naam || l.voornaam || '');
  const kaart = (titel, kleur, arr, hint) => `<div class="ls-kaart ${kleur}"><div class="ls-kop"><span class="ls-n">${arr.length}</span><span class="ls-t">${titel}</span></div><div class="ls-hint">${hint}</div>${arr.length?`<div class="ls-namen">${arr.map(nm).join(', ')}</div>`:'<div class="ls-leeg">—</div>'}</div>`;
  box.innerHTML = `<div class="leden-status-grid">
    ${kaart('Actief', 'groen', g.actief, 'ingelogd geweest')}
    ${kaart('Uitgenodigd', 'amber', g.uitgenodigd, 'uitnodiging verstuurd, nog niet ingelogd')}
    ${kaart('Nog niet uitgenodigd', 'rood', g.geen, 'nog geen account of uitnodiging')}
    ${g.geenmail.length ? kaart('Geen e-mailadres', 'grijs', g.geenmail, 'kan nog niet uitgenodigd worden') : ''}
  </div>`;
}
function renderLeden(){
  $('#leden-telt').textContent = leden.length + ' leden';
  renderLedenStatus();
  const body = $('#leden-body');
  if(!leden.length){ body.innerHTML = '<tr><td colspan="5" style="color:var(--slate)">Nog geen leden. Voeg er een toe met “+ Nieuw lid”.</td></tr>'; return; }
  body.innerHTML = leden.map(l => {
    const naam = l.naam || ((l.voornaam||'')+' '+(l.achternaam||'')).trim();
    const chips = KWALS.filter(([k]) => l[k]).map(([k,lab]) => `<span class="kw">${lab}</span>`).join('');
    return `<tr class="${l.actief===false?'inact':''}">
      <td><span class="nm">${esc(naam)}</span></td>
      <td><span class="em">${esc(l.email||'')}</span></td>
      <td><div class="kwals">${chips||'<span class="status-nee">—</span>'}</div></td>
      <td>${accountCel(l)}</td>
      <td><div class="acties">
        <button class="knop-rand" data-edit="${l.id}">Bewerken</button>
        <button class="knop-rand rood" data-del="${l.id}">Verwijderen</button>
      </div></td></tr>`;
  }).join('');
  body.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openForm(Number(b.dataset.edit)));
  body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => verwijderLid(Number(b.dataset.del)));
  body.querySelectorAll('[data-invite]').forEach(b => b.onclick = () => nodigUit(Number(b.dataset.invite), b.dataset.via));
}

async function nodigUit(id, via){
  via = (via === 'mail') ? 'mail' : 'link';
  const l = leden.find(x => x.id===id); if(!l) return;
  if(!l.email){ melding('#leden-melding','Dit lid heeft geen e-mailadres. Vul dat eerst in via Bewerken.', 'fout'); return; }
  if(via === 'mail'){
    if(!confirm('Uitnodigingsmail sturen naar '+l.email+'?')) return;
    melding('#leden-melding','Uitnodigingsmail versturen…');
  } else {
    if(!confirm('Een toegangslink maken voor '+l.naam+'?\nJe deelt die daarna zelf (bijv. via WhatsApp).')) return;
    melding('#leden-melding','Link maken…');
  }
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'invite', id, via } });
  if(error || !data || !data.ok){ melding('#leden-melding', (data && data.error) || vertaalFout((error && error.message) || 'Mislukt.'), 'fout'); return; }
  if(via === 'mail'){
    melding('#leden-melding', 'Uitnodigingsmail verstuurd naar '+l.email+'.', 'ok');
  } else if(data.link){
    try{ await navigator.clipboard.writeText(data.link); }catch(e){}
    melding('#leden-melding', 'Toegangslink voor '+l.naam+' gekopieerd. Deel hem privé (WhatsApp/mail); hij stelt daarmee zijn wachtwoord in.', 'ok');
    try{ window.prompt('Toegangslink voor '+l.naam+' — kopieer en deel privé:', data.link); }catch(e){}
  } else {
    melding('#leden-melding', 'Uitnodiging klaargezet voor '+l.naam+'.', 'ok');
  }
  laadAccountStatus();
}

$('#m-checks').innerHTML = KWALS.map(([k,lab]) =>
  `<label class="check" data-k="${k}"><input type="checkbox" id="chk-${k}"> ${lab}</label>`).join('');
$('#m-checks').querySelectorAll('input').forEach(inp => {
  inp.onchange = () => inp.closest('.check').classList.toggle('aan', inp.checked);
});

function openForm(id){
  const l = id ? leden.find(x => x.id===id) : null;
  $('#m-id').value = l ? l.id : '';
  $('#m-titel').textContent = l ? 'Lid bewerken' : 'Nieuw lid';
  $('#m-voornaam').value   = l ? (l.voornaam||'') : '';
  $('#m-achternaam').value = l ? (l.achternaam||'') : '';
  $('#m-email').value      = l ? (l.email||'') : '';
  $('#m-vpid').value       = l ? (l.vp_id||'') : '';
  $('#m-gebdag').value     = l && l.geboortedag ? l.geboortedag : '';
  $('#m-gebmaand').value   = l && l.geboortemaand ? String(l.geboortemaand) : '';
  $('#m-actief').checked   = l ? l.actief !== false : true;
  KWALS.forEach(([k]) => { const inp = $('#chk-'+k); inp.checked = l ? !!l[k] : false; inp.closest('.check').classList.toggle('aan', inp.checked); });
  melding('#m-melding','');
  $('#overlay').hidden = false;
  focusAlsMuis('#m-voornaam');
}
function sluitForm(){ $('#overlay').hidden = true; }
$('#nieuw-lid').onclick  = () => openForm(null);
$('#m-annuleer').onclick = sluitForm;
$('#overlay').addEventListener('click', e => { if(e.target === $('#overlay')) sluitForm(); });

$('#f-lid').addEventListener('submit', async e => {
  e.preventDefault();
  const vn = $('#m-voornaam').value.trim(), an = $('#m-achternaam').value.trim();
  if(!vn || !an){ melding('#m-melding','Voornaam en achternaam zijn verplicht.', 'fout'); return; }
  const gd = parseInt($('#m-gebdag').value, 10), gm = parseInt($('#m-gebmaand').value, 10);
  const rij = { voornaam:vn, achternaam:an, naam:(vn+' '+an),
    email: $('#m-email').value.trim() || null, vp_id: $('#m-vpid').value.trim() || null, actief: $('#m-actief').checked,
    geboortedag: (gd>=1 && gd<=31) ? gd : null, geboortemaand: (gm>=1 && gm<=12) ? gm : null };
  KWALS.forEach(([k]) => rij[k] = $('#chk-'+k).checked);
  const id = $('#m-id').value;
  $('#m-opslaan').disabled = true; melding('#m-melding','Opslaan…');
  let error;
  if(id){
    ({ error } = await supabase.from('leden').update(rij).eq('id', Number(id)));
  } else {
    rij.volgorde = (leden.reduce((m,l) => Math.max(m, l.volgorde||0), 0)) + 1;
    ({ error } = await supabase.from('leden').insert(rij));
  }
  $('#m-opslaan').disabled = false;
  if(error){ melding('#m-melding', vertaalFout(error.message), 'fout'); return; }
  sluitForm();
  await laadLeden();
  laadVerjaardagen();
});

async function verwijderLid(id){
  const l = leden.find(x => x.id===id); if(!l) return;
  const naam = l.naam || ((l.voornaam||'')+' '+(l.achternaam||'')).trim();
  if(!confirm('Lid “'+naam+'” definitief verwijderen uit de ploeglijst?')) return;
  const { error } = await supabase.from('leden').delete().eq('id', id);
  if(error){ melding('#leden-melding', vertaalFout(error.message), 'fout'); return; }
  await laadLeden();
}

/* ============ HANDMATIGE UITRUKKEN OP UITRUK-NIVEAU (BEHEER) ============ */
let incidenten = [];
let conceptUitrukken = [];
let verbergen = [];
let typecorrecties = [];
let uitrukFilter = '';
const OPK_LABEL = { 3:'Uitgerukt', 4:'Kazerne', 1:'Niet opgekomen' };
const ROLLEN = ['Bevelvoerder','Chauffeur TS','Chauffeur VEB','Manschap','Aspirant Manschap'];
const dkort = s => new Date(s).toLocaleDateString('nl-NL', { day:'numeric', month:'short', year:'numeric' });

function ledNaam(l){ return l.naam || ((l.voornaam||'')+' '+(l.achternaam||'')).trim(); }
function ledLabel(uid){ const l = leden.find(x => String(x.vp_id) === String(uid)); return l ? ledNaam(l) : ('VP '+uid); }
function ledenMetVp(){ return leden.filter(l => l.vp_id).slice().sort((a,b) => ledNaam(a).localeCompare(ledNaam(b))); }

// Cursor alleen automatisch in een veld zetten op een computer met muis. Op een telefoon opent
// dat meteen het toetsenbord of (bij een datumveld) de kalender, nog voordat je iets aantikt.
function focusAlsMuis(sel){
  if(!(window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches)) return;
  const el = typeof sel === 'string' ? $(sel) : sel; if(el) el.focus();
}
// Veilig binden: slaat over als het element (nog) niet bestaat, zodat een half-geüploade combinatie
// van bestanden nooit de hele pagina kan laten crashen (grijs scherm).
const bind = (sel, ev, fn) => { const e = $(sel); if(e) e.addEventListener(ev, fn); };

function vulBeheerSelects(){
  const opts = ledenMetVp().map(l => `<option value="${esc(l.vp_id)}">${esc(ledNaam(l))}</option>`).join('');
  const f = $('#uitruk-filter'); if(f){ const cur = f.value; f.innerHTML = '<option value="">Alle leden</option>' + opts; f.value = cur; }
  const v = $('#vm-lid'); if(v) v.innerHTML = opts || '<option value="">— geen leden met VP-id —</option>';
}

async function laadUitrukken(){
  melding('#uitruk-melding',''); melding('#verb-melding','');
  melding('#typecorr-melding','');
  const [{ data: inc, error: e1 }, { data: verb, error: e2 }, { data: tc, error: e3 }] = await Promise.all([
    supabase.from('uitruk_incidenten').select('*, deelnemers:uitruk_deelnemers(user_id,opkomst,rol)').order('begin_op', { ascending:false, nullsFirst:false }),
    supabase.from('uitruk_verbergen').select('*').order('id', { ascending:true }),
    supabase.from('uitruk_type_correctie').select('*').order('aangepast_op', { ascending:false }),
  ]);
  if(e1){ melding('#uitruk-melding', vertaalFout(e1.message), 'fout'); return; }
  if(e2){ melding('#verb-melding', vertaalFout(e2.message), 'fout'); }
  if(e3){ melding('#typecorr-melding', vertaalFout(e3.message), 'fout'); }
  incidenten = (inc || []).filter(i => !i.concept);          // handmatige uitrukken
  conceptUitrukken = (inc || []).filter(i => i.concept);     // automatisch uit P2000
  verbergen = verb || [];
  typecorrecties = tc || [];
  renderUitrukken();
  renderConcepten();
  renderVerbergen();
  renderTypecorr();
}

function renderUitrukken(){
  const body = $('#uitruk-body'); if(!body) return;
  const lijst = incidenten.filter(i => !uitrukFilter || (i.deelnemers||[]).some(d => String(d.user_id) === String(uitrukFilter)));
  $('#uitruk-telt').textContent = lijst.length + (lijst.length === 1 ? ' uitruk' : ' uitrukken');
  if(!lijst.length){
    body.innerHTML = '<tr><td colspan="6" style="color:var(--slate)">Nog geen handmatige uitrukken. Voeg er een toe met “+ Uitruk toevoegen”.</td></tr>';
    return;
  }
  body.innerHTML = lijst.map(i => {
    const d = i.deelnemers || [];
    const tel = { 3:0, 4:0, 1:0 }; d.forEach(x => { tel[x.opkomst] = (tel[x.opkomst]||0)+1; });
    const brok = [];
    if(tel[3]) brok.push(tel[3]+' uitgerukt'); if(tel[4]) brok.push(tel[4]+' kazerne'); if(tel[1]) brok.push(tel[1]+' niet');
    const tijd = (i.tijd_bekend === false || !i.begin_op) ? '' : `<span class="pct">${new Date(i.begin_op).toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'})}</span>`;
    const prio = (i.prioriteit != null && i.prioriteit !== '') ? `<span class="prio P${i.prioriteit}">P${i.prioriteit}</span>` : '<span class="dim">–</span>';
    const loc = `${esc(i.straat||'–')}${i.plaats?`<span class="pct">${esc(i.plaats)}</span>`:''}`;
    const deel = `${d.length} ${d.length===1?'lid':'leden'}${brok.length?`<span class="pct">${brok.join(' · ')}</span>`:''}`;
    return `<tr>
      <td>${i.begin_op?dkort(i.begin_op):'–'}${tijd}</td>
      <td>${prio}</td>
      <td>${esc(i.melding||'–')}</td>
      <td>${loc}</td>
      <td>${deel}</td>
      <td><div class="acties"><button class="knop-rand" data-iedit="${i.id}">Bewerken</button><button class="knop-rand rood" data-idel="${i.id}">Verwijderen</button></div></td></tr>`;
  }).join('');
  body.querySelectorAll('[data-iedit]').forEach(b => b.onclick = () => openInc(Number(b.dataset.iedit)));
  body.querySelectorAll('[data-idel]').forEach(b => b.onclick = () => verwijderInc(Number(b.dataset.idel)));
}

// Automatische alarmeringen (concept-uitrukken uit P2000): read-only, laatste 30 dagen.
function renderConcepten(){
  const blok = $('#concept-blok'), body = $('#concept-body'); if(!body) return;
  const grens = Date.now() - 30*24*3600*1000;
  const lijst = conceptUitrukken
    .filter(i => i.begin_op && new Date(i.begin_op).getTime() >= grens)
    .sort((a,b) => (b.begin_op||'').localeCompare(a.begin_op||''));
  if(blok) blok.hidden = !lijst.length;
  const telt = $('#concept-telt'); if(telt) telt.textContent = lijst.length + (lijst.length===1 ? ' alarmering' : ' alarmeringen');
  body.innerHTML = lijst.map(i => {
    const tijd = i.begin_op ? `<span class="pct">${new Date(i.begin_op).toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'})}</span>` : '';
    const prio = (i.prioriteit != null && i.prioriteit !== '') ? `<span class="prio P${esc(String(i.prioriteit))}">P${esc(String(i.prioriteit))}</span>` : '<span class="dim">–</span>';
    return `<tr><td>${i.begin_op?dkort(i.begin_op):'–'}${tijd}</td><td>${prio}</td><td>${esc(i.melding||'–')}</td><td>${esc(i.plaats||'–')}</td></tr>`;
  }).join('');
}

function renderVerbergen(){
  const body = $('#verb-body'); if(!body) return;
  const lijst = verbergen.filter(v => !uitrukFilter || String(v.user_id) === String(uitrukFilter));
  $('#verb-telt').textContent = lijst.length + (lijst.length === 1 ? ' correctie' : ' correcties');
  if(!lijst.length){
    body.innerHTML = '<tr><td colspan="5" style="color:var(--slate)">Geen VP-correcties.</td></tr>';
    return;
  }
  const corrLabel = o => o==null||o===''? 'Verbergen' : o==3? 'Mee op TS' : o==4? 'Opgekomen, niet mee' : o==1? 'Niet opgekomen' : String(o);
  body.innerHTML = lijst.map(v => `<tr>
    <td>${esc(ledLabel(v.user_id))}</td>
    <td>${esc(v.gebeurtenis_id)}</td>
    <td>${v.eenheid_id ? esc(v.eenheid_id) : '<span class="dim">hele incident</span>'}</td>
    <td>${esc(corrLabel(v.opkomst))}</td>
    <td><div class="acties"><button class="knop-rand" data-vedit="${v.id}">Bewerken</button><button class="knop-rand rood" data-vdel="${v.id}">Verwijderen</button></div></td></tr>`).join('');
  body.querySelectorAll('[data-vedit]').forEach(b => b.onclick = () => openVerb(Number(b.dataset.vedit)));
  body.querySelectorAll('[data-vdel]').forEach(b => b.onclick = () => verwijderVerb(Number(b.dataset.vdel)));
}

bind('#uitruk-filter', 'change', e => { uitrukFilter = e.target.value; renderUitrukken(); renderVerbergen(); });

/* --- Uitruk-modal (incident + deelnemers) --- */
function bouwDeelGrid(statusPerUid){
  const rolOpts = '<option value="">—</option>' + ROLLEN.map(r => `<option value="${r}">${r}</option>`).join('');
  $('#im-deel').innerHTML = ledenMetVp().map(l => {
    const st = statusPerUid[String(l.vp_id)] || {};
    const sel = v => st.opkomst != null && String(st.opkomst) === v ? ' selected' : '';
    const rolSel = r => (st.rol || '') === r ? ' selected' : '';
    const uit = String(st.opkomst) === '3';
    return `<div class="deel-rij">
      <span class="deel-naam">${esc(ledNaam(l))}</span>
      <select class="deel-opk" data-uid="${esc(l.vp_id)}">
        <option value=""${st.opkomst==null?' selected':''}>—</option>
        <option value="3"${sel('3')}>Uitgerukt</option>
        <option value="4"${sel('4')}>Kazerne</option>
        <option value="1"${sel('1')}>Niet opgekomen</option>
      </select>
      <select class="deel-rol" data-uid="${esc(l.vp_id)}"${uit?'':' disabled'}>${rolOpts.replace('<option value=""', `<option value=""${st.rol?'':' selected'}`)}</select>
    </div>`;
  }).join('');
  // rol pas actief als status = uitgerukt
  $('#im-deel').querySelectorAll('.deel-opk').forEach(s => {
    const syncRol = () => { const rol = s.closest('.deel-rij').querySelector('.deel-rol'); rol.disabled = (s.value !== '3'); if(s.value !== '3') rol.value = ''; };
    s.addEventListener('change', syncRol);
  });
  // bestaande rol-selectie zetten
  for(const uid in statusPerUid){ const st = statusPerUid[uid]; if(st.rol){ const r = $('#im-deel .deel-rol[data-uid="'+uid+'"]'); if(r){ r.disabled = String(st.opkomst)!=='3'; r.value = st.rol; } } }
}

// Subtypen per hoofdcategorie voor handmatige uitrukken. Nette labels, gelijk aan de VP-labels na
// opschoning (zie SUBLABEL in de aggregatie), zodat handmatige en VP-regels onder dezelfde noemer vallen.
const SUBTYPEN = {
  Brand: ['Buitenbrand','Gebouwbrand','Bijgebouwbrand','Voertuigbrand','Scheepsbrand','Schoorsteenbrand','Specifiek object','Overig'],
  Alarm: ['Automatische melding (OMS)','Luid/optisch alarm','Overig'],
  Ongeval: ['Verkeersongeval','Beknelling/letsel','Ongeval te water','Overig'],
  Gezondheid: ['Reanimatie/AED','Assistentie ambulance','Tilassistentie','Overig'],
  Leefmilieu: ['Gaslek','Stank-/luchthinder','Water-/weeroverlast','Olie/chemie','Overig'],
  Dienstverlening: ['Dierhulpverlening','Brandweerassistentie','Wateroverlast','Liftopsluiting','Overig'],
};
function vulSubtypen(selSelector, hoofd, gekozen){
  const sel = $(selSelector); const lijst = SUBTYPEN[hoofd];
  if(!lijst){ sel.innerHTML = '<option value="">—</option>'; sel.value=''; sel.disabled = true; return; }
  sel.disabled = false;
  sel.innerHTML = '<option value="">—</option>' + lijst.map(s => `<option${s===gekozen?' selected':''}>${s}</option>`).join('');
  if(gekozen) sel.value = gekozen;
}
bind('#im-hoofd', 'change', () => vulSubtypen('#im-sub', $('#im-hoofd').value, ''));
bind('#tc-hoofd', 'change', () => vulSubtypen('#tc-sub', $('#tc-hoofd').value, ''));

function openInc(id){
  const i = id ? incidenten.find(x => x.id === id) : null;
  $('#im-id').value = i ? i.id : '';
  $('#im-titel').textContent = i ? 'Uitruk bewerken' : 'Uitruk toevoegen';
  let datum = '', tijd = '';
  if(i && i.begin_op){ const d = new Date(i.begin_op);
    datum = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    tijd  = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; }
  $('#im-datum').value   = datum;
  $('#im-geentijd').checked = i ? (i.tijd_bekend === false) : false;
  $('#im-tijd').value    = (i && i.tijd_bekend === false) ? '' : tijd;
  $('#im-prio').value    = i && i.prioriteit != null ? String(i.prioriteit) : '';
  $('#im-melding').value = i ? (i.melding||'') : '';
  $('#im-straat').value  = i ? (i.straat||'') : '';
  $('#im-plaats').value  = i ? (i.plaats||'') : '';
  $('#im-hoofd').value   = i ? (i.classificatie||'') : '';
  vulSubtypen('#im-sub', $('#im-hoofd').value, i ? (i.sub_classificatie||'') : '');
  const statusPerUid = {};
  if(i){ for(const d of (i.deelnemers||[])) statusPerUid[String(d.user_id)] = { opkomst:d.opkomst, rol:d.rol }; }
  bouwDeelGrid(statusPerUid);
  melding('#im-status','');
  $('#overlay-inc').hidden = false;
  focusAlsMuis('#im-datum');
}
function sluitInc(){ $('#overlay-inc').hidden = true; }
bind('#nieuw-uitruk', 'click', () => openInc(null));
bind('#im-annuleer', 'click', sluitInc);
bind('#overlay-inc', 'click', e => { if(e.target === $('#overlay-inc')) sluitInc(); });

bind('#f-inc', 'submit', async e => {
  e.preventDefault();
  const datum = $('#im-datum').value;
  if(!datum){ melding('#im-status','Datum is verplicht.', 'fout'); return; }
  const geenTijd = $('#im-geentijd').checked, tijd = $('#im-tijd').value;
  const bekend = !geenTijd && !!tijd;
  const begin = new Date(`${datum}T${bekend ? tijd : '00:00'}`);
  const incident = { id: $('#im-id').value || null, begin_op: begin.toISOString(), tijd_bekend: bekend,
    prioriteit: $('#im-prio').value, melding: $('#im-melding').value.trim(),
    straat: $('#im-straat').value.trim(), plaats: $('#im-plaats').value.trim(),
    classificatie: $('#im-hoofd').value || null,
    sub_classificatie: ($('#im-hoofd').value && $('#im-sub').value) ? $('#im-sub').value : null };
  const deelnemers = [];
  $('#im-deel').querySelectorAll('.deel-rij').forEach(rij => {
    const opk = rij.querySelector('.deel-opk').value;
    if(!opk) return;
    const uid = rij.querySelector('.deel-opk').dataset.uid;
    const rol = rij.querySelector('.deel-rol').value;
    deelnemers.push({ user_id: Number(uid), opkomst: Number(opk), rol: (opk === '3' ? rol : '') });
  });
  if(!deelnemers.length){ melding('#im-status','Koppel minstens één ploeglid met een status.', 'fout'); return; }
  $('#im-opslaan').disabled = true; melding('#im-status','Opslaan…');
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'inc_save', incident, deelnemers } });
  $('#im-opslaan').disabled = false;
  if(error || !data || !data.ok){ melding('#im-status', (data && data.error) || vertaalFout((error && error.message) || 'Opslaan mislukt.'), 'fout'); return; }
  sluitInc();
  await laadUitrukken(); ververAggregaten();
});

async function verwijderInc(id){
  const i = incidenten.find(x => x.id === id); if(!i) return;
  if(!confirm('Deze uitruk en alle gekoppelde ploegleden verwijderen?\n\n'+(i.melding||'uitruk')+' op '+(i.begin_op?dkort(i.begin_op):''))) return;
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'inc_del', id } });
  if(error || !data || !data.ok){ melding('#uitruk-melding', (data && data.error) || vertaalFout((error && error.message) || 'Verwijderen mislukt.'), 'fout'); return; }
  await laadUitrukken(); ververAggregaten();
}

/* --- Verbergen-modal --- */
function openVerb(id){
  const v = id ? verbergen.find(x => x.id === id) : null;
  $('#vm-id').value  = v ? v.id : '';
  $('#vm-titel').textContent = v ? 'VP-correctie bewerken' : 'VP-correctie';
  $('#vm-lid').value = v ? String(v.user_id) : ($('#vm-lid').options[0] ? $('#vm-lid').options[0].value : '');
  $('#vm-gid').value = v ? (v.gebeurtenis_id||'') : '';
  $('#vm-eenheid').value = v ? (v.eenheid_id||'') : '';
  $('#vm-correctie').value = v && v.opkomst != null ? String(v.opkomst) : '';
  melding('#vm-status','');
  $('#overlay-verb').hidden = false;
  focusAlsMuis('#vm-lid');
}
function sluitVerb(){ $('#overlay-verb').hidden = true; }
bind('#nieuw-verb', 'click', () => openVerb(null));
bind('#vm-annuleer', 'click', sluitVerb);
bind('#overlay-verb', 'click', e => { if(e.target === $('#overlay-verb')) sluitVerb(); });

bind('#f-verb', 'submit', async e => {
  e.preventDefault();
  const user_id = $('#vm-lid').value;
  if(!user_id){ melding('#vm-status','Kies eerst een ploeglid.', 'fout'); return; }
  const gid = $('#vm-gid').value.trim();
  if(!gid){ melding('#vm-status','Gebeurtenis-id is verplicht.', 'fout'); return; }
  const rij = { id: $('#vm-id').value || null, user_id: Number(user_id), gebeurtenis_id: gid, eenheid_id: $('#vm-eenheid').value.trim(), opkomst: $('#vm-correctie').value };
  $('#vm-opslaan').disabled = true; melding('#vm-status','Opslaan…');
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'verb_save', rij } });
  $('#vm-opslaan').disabled = false;
  if(error || !data || !data.ok){ melding('#vm-status', (data && data.error) || vertaalFout((error && error.message) || 'Opslaan mislukt.'), 'fout'); return; }
  sluitVerb();
  await laadUitrukken(); ververAggregaten();
});

async function verwijderVerb(id){
  const v = verbergen.find(x => x.id === id); if(!v) return;
  if(!confirm('Deze VP-correctie verwijderen? De oorspronkelijke VP-registratie telt dan weer mee.')) return;
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'verb_del', id } });
  if(error || !data || !data.ok){ melding('#verb-melding', (data && data.error) || vertaalFout((error && error.message) || 'Verwijderen mislukt.'), 'fout'); return; }
  await laadUitrukken(); ververAggregaten();
}

/* --- Type-correcties (classificatie van VP-incidenten) --- */
function renderTypecorr(){
  const body = $('#typecorr-body'); if(!body) return;
  const lijst = typecorrecties;
  $('#typecorr-telt').textContent = lijst.length + (lijst.length === 1 ? ' correctie' : ' correcties');
  if(!lijst.length){
    body.innerHTML = '<tr><td colspan="4" style="color:var(--slate)">Geen type-correcties.</td></tr>';
    return;
  }
  body.innerHTML = lijst.map(t => `<tr>
    <td>${esc(t.gebeurtenis_id)}</td>
    <td>${esc(t.classificatie||'–')}</td>
    <td>${t.sub_classificatie ? esc(t.sub_classificatie) : '<span class="dim">–</span>'}</td>
    <td><div class="acties"><button class="knop-rand" data-tedit="${t.gebeurtenis_id}">Bewerken</button><button class="knop-rand rood" data-tdel="${t.gebeurtenis_id}">Verwijderen</button></div></td></tr>`).join('');
  body.querySelectorAll('[data-tedit]').forEach(b => b.onclick = () => openTypecorr(Number(b.dataset.tedit)));
  body.querySelectorAll('[data-tdel]').forEach(b => b.onclick = () => verwijderTypecorr(Number(b.dataset.tdel)));
}

function openTypecorr(gid){
  const t = gid ? typecorrecties.find(x => Number(x.gebeurtenis_id) === Number(gid)) : null;
  $('#tc-titel').textContent = t ? 'Type-correctie bewerken' : 'Type-correctie';
  $('#tc-gid').value   = t ? (t.gebeurtenis_id||'') : '';
  $('#tc-gid').readOnly = !!t;
  $('#tc-hoofd').value = t ? (t.classificatie||'') : '';
  vulSubtypen('#tc-sub', $('#tc-hoofd').value, t ? (t.sub_classificatie||'') : '');
  melding('#tc-status','');
  $('#overlay-typecorr').hidden = false;
  focusAlsMuis('#tc-gid');
}
function sluitTypecorr(){ $('#overlay-typecorr').hidden = true; }
bind('#nieuw-typecorr', 'click', () => openTypecorr(null));
bind('#tc-annuleer', 'click', sluitTypecorr);
bind('#overlay-typecorr', 'click', e => { if(e.target === $('#overlay-typecorr')) sluitTypecorr(); });

bind('#f-typecorr', 'submit', async e => {
  e.preventDefault();
  const gid = $('#tc-gid').value.trim();
  if(!gid){ melding('#tc-status','Gebeurtenis-id is verplicht.', 'fout'); return; }
  if(!$('#tc-hoofd').value){ melding('#tc-status','Kies een hoofdcategorie.', 'fout'); return; }
  const rij = { gebeurtenis_id: gid, classificatie: $('#tc-hoofd').value, sub_classificatie: $('#tc-sub').value || '' };
  $('#tc-opslaan').disabled = true; melding('#tc-status','Opslaan…');
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'typecorr_save', rij } });
  $('#tc-opslaan').disabled = false;
  if(error || !data || !data.ok){ melding('#tc-status', (data && data.error) || vertaalFout((error && error.message) || 'Opslaan mislukt.'), 'fout'); return; }
  sluitTypecorr();
  await laadUitrukken(); ververAggregaten();
});

async function verwijderTypecorr(gid){
  if(!confirm('Deze type-correctie verwijderen? Het incident valt dan terug op de VP-classificatie.')) return;
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'typecorr_del', gebeurtenis_id: gid } });
  if(error || !data || !data.ok){ melding('#typecorr-melding', (data && data.error) || vertaalFout((error && error.message) || 'Verwijderen mislukt.'), 'fout'); return; }
  await laadUitrukken(); ververAggregaten();
}

/* ============ VP-import (beheerder uploadt sync-bestand) ============ */
let vpImportData = null;
bind('#vpimport-file', 'change', e => {
  const f = e.target.files && e.target.files[0];
  vpImportData = null;
  $('#vpimport-start').disabled = true;
  $('#vpimport-bron').textContent = '';
  melding('#vpimport-melding', '');
  if(!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const d = JSON.parse(reader.result);
      const inc = Array.isArray(d.incidenten) ? d.incidenten : [];
      const opk = Array.isArray(d.opkomst) ? d.opkomst : [];
      if(!inc.length){ melding('#vpimport-melding', 'Geen incidenten in dit bestand gevonden.', 'fout'); return; }
      vpImportData = { inc, opk };
      $('#vpimport-bron').textContent = `${inc.length} incidenten · ${opk.length} opkomst-regels`;
      $('#vpimport-start').disabled = false;
      melding('#vpimport-melding', 'Klaar om te importeren. Klik op “Importeren”.');
    } catch(err) {
      melding('#vpimport-melding', 'Kon het bestand niet lezen (geen geldige JSON).', 'fout');
    }
  };
  reader.readAsText(f);
});

bind('#vpimport-start', 'click', async () => {
  if(!vpImportData) return;
  const { inc, opk } = vpImportData;
  const btn = $('#vpimport-start'), fileInp = $('#vpimport-file');
  btn.disabled = true; fileInp.disabled = true;
  let okInc = 0, okOpk = 0, gekoppeld = 0;
  const CH = 15;
  try {
    for(let i = 0; i < inc.length; i += CH){
      const chunk = inc.slice(i, i + CH);
      const ids = new Set(chunk.map(x => x.gebeurtenis_id));
      const opkChunk = opk.filter(x => ids.has(x.gebeurtenis_id));
      melding('#vpimport-melding', `Bezig… ${Math.min(i + CH, inc.length)}/${inc.length} incidenten verstuurd.`);
      const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'vp_import', incidenten: chunk, opkomst: opkChunk } });
      if(error || !data || !data.ok){
        melding('#vpimport-melding', (data && (data.error || ('Fout bij ' + (data.stap||'import')))) || vertaalFout((error && error.message) || 'Importeren mislukt.'), 'fout');
        btn.disabled = false; fileInp.disabled = false; return;
      }
      okInc += data.incidenten || 0; okOpk += data.opkomst || 0; gekoppeld += data.leden_gekoppeld || 0;
    }
    // Alles opnieuw laten optellen en de schermen verversen
    melding('#vpimport-melding', `${okInc} incidenten en ${okOpk} opkomst-regels verwerkt. Cijfers worden herberekend…`);
    try { await supabase.functions.invoke('uitruk_aggregaten'); } catch(e) { /* best-effort */ }
    await laadAggregaten();
    // Alle zichtbare tabbladen opnieuw tekenen zodat de nieuwe cijfers meteen doorkomen
    // (zonder dat de gebruiker hoeft te herladen of van tab te wisselen).
    try { if(window.NBLDash){ window.NBLDash.teken(); window.NBLDash.tekenGrafieken(); if(window.NBLDash.renderBeschikbaarheid) window.NBLDash.renderBeschikbaarheid(); } } catch(e){}
    await laadUitrukken();
    laadMijnUitrukken();
    melding('#vpimport-melding', `Klaar — ${okInc} incidenten, ${okOpk} opkomst-regels${gekoppeld ? `, ${gekoppeld} lid${gekoppeld>1?'eren':''} gekoppeld` : ''}. De cijfers zijn bijgewerkt.`, 'ok');
    // Eén pushbericht naar iedereen dat de uitrukgegevens zijn bijgewerkt (best-effort, blokkeert niets).
    try { if(okInc > 0) await supabase.functions.invoke('ploeg_beheer', { body:{ action:'vp_push', aantal: okInc } }); } catch(e){}
    vpImportData = null; fileInp.value = ''; fileInp.disabled = false;
  } catch(err) {
    melding('#vpimport-melding', 'Er ging iets mis tijdens het importeren: ' + (err && err.message || err), 'fout');
    btn.disabled = false; fileInp.disabled = false;
  }
});

/* ============ OPSTART ============ */
if(herstelModus){
  toon('#auth'); kaart('c-nieuw');
  if(inviteCode){ const h=$('#c-nieuw h2'), p=$('#c-nieuw .intro');
    if(h) h.textContent='Welkom bij het ploegportaal';
    if(p) p.textContent='Kies een wachtwoord om je account te activeren. Minimaal 8 tekens.'; }
}
else {
  toon('#auth'); kaart('c-login');
  supabase.auth.getSession().then(({ data:{ session } }) => { if(session) naarApp(); }).catch(() => {});
}
supabase.auth.onAuthStateChange((event) => {
  if(herstelModus) return;
  if(event === 'SIGNED_IN')  naarApp();
  if(event === 'SIGNED_OUT') startAuth();
});

function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

/* ============ Nieuws / mededelingen ============ */
let magNieuws = false, mijnUserId = null, mijnKwals = [];
let mededelingen = [], gelezenSet = new Set(), nieuwsFilter = 'mij', doelKeuze = new Set();
let agenda = [];
let mijnNaam = '', reserveringen = [], kazMaand = null, resConflictOk = false;
let likeCount = {}, likeMijn = new Set(), afbChosen = null, afbType = null, afbNaam = null;
const KWALLABEL = Object.fromEntries(KWALS.map(([k,l]) => [k,l]));
const doelLabel = k => k === 'iedereen' ? 'Iedereen' : (KWALLABEL[k] || k);

// Doelgroep-chips opbouwen (Iedereen + alle kwalificaties behalve 'nieuwsbeheer', dat is een recht,
// geen doelgroep om een bericht op te richten).
(function bouwDoelChips(){
  const box = $('#med-doel'); if(!box) return;
  const opties = [['iedereen','Iedereen'], ...KWALS.filter(([k]) => k !== 'nieuwsbeheer' && k !== 'wedstrijdbeheer')];
  box.innerHTML = opties.map(([k,lab]) =>
    `<span class="doel-chip${k==='iedereen'?' ied':''}" data-k="${k}">${esc(lab)}</span>`).join('');
  box.querySelectorAll('.doel-chip').forEach(ch => ch.onclick = () => {
    const k = ch.dataset.k;
    if(k === 'iedereen'){ doelKeuze.clear(); doelKeuze.add('iedereen'); }
    else { doelKeuze.delete('iedereen'); doelKeuze.has(k) ? doelKeuze.delete(k) : doelKeuze.add(k); }
    tekenDoelChips();
  });
})();
function tekenDoelChips(){
  $('#med-doel')?.querySelectorAll('.doel-chip').forEach(ch =>
    ch.classList.toggle('aan', doelKeuze.has(ch.dataset.k)));
}

async function laadNieuws(email){
  try{
    // Eigen kwalificaties bepalen (voor de doelgroep-filtering + badge).
    if(email){
      const { data: lid } = await supabase.from('leden').select('*').ilike('email', email).maybeSingle();
      // Doelgroep-kwalificaties van mezelf (zonder 'nieuwsbeheer', dat is een recht geen doelgroep).
      mijnKwals = lid ? KWALS.map(([k]) => k).filter(k => k !== 'nieuwsbeheer' && k !== 'wedstrijdbeheer' && lid[k]) : [];
      // Nieuws-recht: beheerder, óf de kwalificatie 'nieuwsbeheer' op het eigen lid.
      magNieuws = (rolHuidig === 'beheerder') || !!(lid && lid.nieuwsbeheer);
    }
    const [{ data: meds }, { data: gel }, { data: likes }, { data: ag }] = await Promise.all([
      supabase.from('mededelingen').select('*').order('gepind',{ascending:false}).order('aangemaakt_op',{ascending:false}),
      supabase.from('mededeling_gelezen').select('mededeling_id'),
      supabase.from('mededeling_like').select('mededeling_id,user_id'),
      supabase.from('agenda').select('*').order('start_op',{ascending:true}),
    ]);
    mededelingen = meds || [];
    await tekenBijlagen(mededelingen.map(m => m.afbeelding_url));
    agenda = ag || [];
    gelezenSet = new Set((gel||[]).map(g => g.mededeling_id));
    likeCount = {}; likeMijn = new Set();
    for(const l of (likes||[])){ likeCount[l.mededeling_id] = (likeCount[l.mededeling_id]||0)+1; if(String(l.user_id)===String(mijnUserId)) likeMijn.add(l.mededeling_id); }
    // Knop "Bericht plaatsen" + filter tonen voor wie mag.
    $('#nieuw-bericht').hidden = !magNieuws;
    $('#nieuws-filter').hidden = !magNieuws;
    const agKnop = $('#agenda-toevoegen'); if(agKnop) agKnop.hidden = !magNieuws;
    renderNieuws();
    renderAgenda();
    updateBadge();
    updateBelKnop();
  }catch(e){ /* stil: nieuws is niet kritisch voor de rest van het portaal */ }
}

/* ============ Pushmeldingen aan/uit ============ */
function pushOndersteund(){ return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
function isIOS(){ return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function isStandalone(){ return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
function vapidBytes(b64){
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const s = (b64 + pad).replace(/-/g,'+').replace(/_/g,'/');
  const raw = atob(s); const arr = new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++) arr[i] = raw.charCodeAt(i);
  return arr;
}
async function huidigAbonnement(){
  try{ const reg = await navigator.serviceWorker.ready; return await reg.pushManager.getSubscription(); }catch(e){ return null; }
}
async function updateBelKnop(){
  const knop = $('#meldingen-knop'); if(!knop) return;
  const uitleg = $('#meldingen-uitleg');
  if(!pushOndersteund()){ knop.hidden = true; return; }
  knop.hidden = false;
  if(isIOS() && !isStandalone()){
    knop.disabled = true; knop.classList.remove('aan');
    knop.querySelector('.bel-icoon').textContent = '🔕';
    knop.querySelector('.bel-tekst').textContent = 'Eerst op beginscherm zetten';
    if(uitleg){ uitleg.hidden = false; uitleg.innerHTML = 'Op de iPhone werken meldingen alleen vanuit de geïnstalleerde app: tik in Safari op het deel-icoon onderin → <b>Zet op beginscherm</b>, en open daarna de app vanaf je beginscherm.'; }
    return;
  }
  const sub = await huidigAbonnement();
  const aan = !!sub && Notification.permission === 'granted';
  knop.setAttribute('aria-pressed', String(aan));
  knop.classList.toggle('aan', aan);
  knop.querySelector('.bel-icoon').textContent = aan ? '🔔' : '🔕';
  knop.querySelector('.bel-tekst').textContent = aan ? 'Meldingen aan' : 'Meldingen uit';
  knop.disabled = false;
  if(uitleg) uitleg.hidden = true;
}
async function toggleMeldingen(){
  if(!pushOndersteund()) return;
  const uitleg = $('#meldingen-uitleg');
  const bestaand = await huidigAbonnement();
  try{
    if(bestaand){
      await bestaand.unsubscribe().catch(()=>{});
      try{ await supabase.from('push_abonnement').delete().eq('endpoint', bestaand.endpoint); }catch(e){}
      await updateBelKnop();
      return;
    }
    const perm = await Notification.requestPermission();
    if(perm !== 'granted'){
      if(uitleg){ uitleg.hidden = false; uitleg.textContent = 'Meldingen zijn geblokkeerd. Zet notificaties voor deze app aan in je telefooninstellingen en probeer opnieuw.'; }
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidBytes(VAPID_PUBLIC) });
    const j = sub.toJSON();
    try{ await supabase.from('push_abonnement').delete().eq('endpoint', sub.endpoint); }catch(e){}
    await supabase.from('push_abonnement').insert({
      user_id: mijnUserId, endpoint: sub.endpoint,
      p256dh: j.keys.p256dh, auth: j.keys.auth, user_agent: navigator.userAgent.slice(0,200),
    });
    await updateBelKnop();
  }catch(e){ await updateBelKnop(); }
}
bind('#meldingen-knop', 'click', toggleMeldingen);
bind('#naar-nieuws', 'click', () => toonTab('nieuws'));

function zichtbaarVoorMij(m){
  const doel = m.doelgroep || [];
  if(doel.includes('iedereen')) return true;
  return doel.some(k => mijnKwals.includes(k));
}

/* Bijlage bij een bericht: kleine aanklikbare chip (foto → lightbox, pdf → openen). */
function bijlageHtml(m){
  const url = bijlage(m.afbeelding_url); if(!url) return '';
  if(m.bijlage_type === 'pdf'){
    const naam = m.bijlage_naam || 'PDF-bestand';
    return `<a class="b-bijlage pdf" href="${esc(url)}" target="_blank" rel="noopener"><span class="bj-ic">📄</span><span class="bj-naam">${esc(naam)}</span><span class="bj-open">openen ›</span></a>`;
  }
  return `<button type="button" class="b-bijlage beeld" data-beeld="${esc(url)}" title="Vergroten"><img src="${esc(url)}" alt=""><span class="bj-vergroot">🔍 Vergroten</span></button>`;
}
function toonBeeld(url){ const o = $('#overlay-beeld'), im = $('#beeld-groot'); if(!o||!im) return; im.src = url; o.hidden = false; }
function sluitBeeld(){ const o = $('#overlay-beeld'), im = $('#beeld-groot'); if(o) o.hidden = true; if(im) im.removeAttribute('src'); }
bind('#beeld-sluit','click', sluitBeeld);
bind('#overlay-beeld','click', e => { if(e.target === $('#overlay-beeld')) sluitBeeld(); });
document.addEventListener('keydown', e => { if(e.key==='Escape'){ const o=$('#overlay-beeld'); if(o && !o.hidden) sluitBeeld(); } });

function renderNieuws(){
  const feed = $('#nieuws-feed'); if(!feed) return;
  const lijst = mededelingen.filter(m => (nieuwsFilter === 'alles' && magNieuws) ? true : zichtbaarVoorMij(m));
  if(!lijst.length){
    feed.innerHTML = '<div class="kaart" style="color:var(--slate)">Er zijn nog geen berichten.</div>';
    return;
  }
  feed.innerHTML = lijst.map(m => {
    const dt = m.aangemaakt_op ? new Date(m.aangemaakt_op).toLocaleDateString('nl-NL',{day:'numeric',month:'short',year:'numeric'}) : '';
    const ongelezen = zichtbaarVoorMij(m) && !gelezenSet.has(m.id);
    const chips = (m.doelgroep||[]).map(k => `<span class="rolchip${k==='iedereen'?' ied':''}">${esc(doelLabel(k))}</span>`).join('');
    const acties = magNieuws ? `<div class="b-acties"><button class="icoon" data-medit="${m.id}" title="Bewerken">✎</button><button class="icoon" data-mdel="${m.id}" title="Verwijderen">🗑</button></div>` : '';
    return `<div class="bericht${m.belangrijk?' belangrijk':''}${m.gepind?' gepind':''}">
      <div class="b-kop">
        <h3 class="b-titel">${m.gepind?'<span class="pin">📌</span> ':''}${esc(m.titel)}${m.belangrijk?' <span class="belangrijk-badge">Belangrijk</span>':''}${ongelezen?' <span class="nieuw-stip" title="Nieuw"></span>':''}</h3>
        ${acties}
      </div>
      <div class="b-meta">${esc(dt)}${m.auteur_naam?' · '+esc(m.auteur_naam):''}</div>
      <p class="b-body">${esc(m.inhoud).replace(/\n/g,'<br>')}</p>
      ${bijlageHtml(m)}
      <div class="b-voet">
        <div class="b-rollen">${chips}</div>
        <button class="hart${likeMijn.has(m.id)?' aan':''}" data-mlike="${m.id}" title="Vind ik leuk" aria-pressed="${likeMijn.has(m.id)}">
          <span class="hart-icoon">${likeMijn.has(m.id)?'❤':'♡'}</span><span class="hart-n">${likeCount[m.id]||0}</span>
        </button>
      </div>
    </div>`;
  }).join('');
  feed.querySelectorAll('[data-medit]').forEach(b => b.onclick = () => bewerkMed(Number(b.dataset.medit)));
  feed.querySelectorAll('[data-mdel]').forEach(b => b.onclick = () => verwijderMed(Number(b.dataset.mdel)));
  feed.querySelectorAll('[data-mlike]').forEach(b => b.onclick = () => toggleLike(Number(b.dataset.mlike)));
  feed.querySelectorAll('[data-beeld]').forEach(b => b.onclick = () => toonBeeld(b.dataset.beeld));
  renderOverzichtNieuws();
}

/* De 3 meest recente berichten (zichtbaar voor mij) op de Overzicht-pagina, compact. */
function renderOverzichtNieuws(){
  const box = $('#overzicht-nieuws'); const sec = $('#sec-overzicht-nieuws');
  if(!box) return;
  const recent = mededelingen.filter(zichtbaarVoorMij)
    .slice().sort((a,b) => new Date(b.aangemaakt_op||0) - new Date(a.aangemaakt_op||0))
    .slice(0,3);
  if(!recent.length){ if(sec) sec.hidden = true; box.innerHTML = ''; return; }
  if(sec) sec.hidden = false;
  box.innerHTML = recent.map(m => {
    const dt = m.aangemaakt_op ? new Date(m.aangemaakt_op).toLocaleDateString('nl-NL',{day:'numeric',month:'short'}) : '';
    const ongelezen = !gelezenSet.has(m.id);
    const tekst = (m.inhoud || '').replace(/\s+/g,' ').trim();
    return `<button type="button" class="ov-ber" data-ovber="${m.id}">
      <span class="ov-ber-kop">${m.gepind?'📌 ':''}${esc(m.titel)}${ongelezen?' <span class="nieuw-stip" title="Nieuw"></span>':''}</span>
      <span class="ov-ber-meta">${esc(dt)}${m.auteur_naam?' · '+esc(m.auteur_naam):''}</span>
      ${tekst?`<span class="ov-ber-tekst">${esc(tekst)}</span>`:''}
    </button>`;
  }).join('');
  box.querySelectorAll('[data-ovber]').forEach(b => b.onclick = () => toonTab('nieuws'));
}

/* ============ Agenda ============ */
const AG_MND = ['','januari','februari','maart','april','mei','juni','juli','augustus','september','oktober','november','december'];
function agDatumLabel(it){
  if(it.voorlopig) return 'Nog te plannen';
  const d = new Date(it.start_op);
  const dag = `${d.getDate()} ${AG_MND[d.getMonth()+1]} ${d.getFullYear()}`;
  if(it.hele_dag) return dag;
  return `${dag} · ${d.toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'})}`;
}
function agIsVoorbij(it){
  if(it.voorlopig) return false;
  const eind = it.eind_op ? new Date(it.eind_op) : new Date(new Date(it.start_op).getTime() + (it.hele_dag?24*3600*1000:3600*1000));
  return eind.getTime() < Date.now();
}
function renderAgenda(){
  const box = $('#agenda-kaart'); if(!box) return;
  const komend = agenda.filter(it => !agIsVoorbij(it))
    .sort((a,b) => (a.voorlopig?1:0)-(b.voorlopig?1:0) || new Date(a.start_op) - new Date(b.start_op));
  if(!komend.length){ box.innerHTML = '<div class="kaart" style="color:var(--slate)">Geen agendapunten.</div>'; return; }
  box.innerHTML = '<div class="agenda-lijst">' + komend.map(it => {
    const knop = it.voorlopig ? '' : `<button class="knop-rand ag-ics" data-agics="${it.id}">📅 In agenda zetten</button>`;
    const beheer = magNieuws ? `<span class="ag-beheer"><button class="icoon" data-agedit="${it.id}" title="Bewerken">✎</button><button class="icoon" data-agdel="${it.id}" title="Verwijderen">🗑</button></span>` : '';
    const kand = (it.voorlopig && it.kandidaat) ? `<div class="ag-kand">Mogelijk: ${esc(it.kandidaat)}</div>` : '';
    return `<div class="ag-rij${it.voorlopig?' voorlopig':''}">
      <div class="ag-datum">${esc(agDatumLabel(it))}</div>
      <div class="ag-mid"><div class="ag-titel">${esc(it.titel)}${beheer}</div>
        ${kand}
        ${it.locatie?`<div class="ag-loc">📍 ${esc(it.locatie)}</div>`:''}
        ${it.omschrijving?`<div class="ag-oms">${esc(it.omschrijving)}</div>`:''}</div>
      <div class="ag-actie">${knop}</div>
    </div>`;
  }).join('') + '</div>';
  box.querySelectorAll('[data-agics]').forEach(b => b.onclick = () => zetInAgenda(Number(b.dataset.agics)));
  box.querySelectorAll('[data-agedit]').forEach(b => b.onclick = () => openAgendaForm(Number(b.dataset.agedit)));
  box.querySelectorAll('[data-agdel]').forEach(b => b.onclick = () => verwijderAgenda(Number(b.dataset.agdel)));
}

/* .ics genereren en openen — werkt op iOS (Apple Agenda) en Android (Google Agenda). */
function icsStamp(d){ const p=n=>String(n).padStart(2,'0'); return `${d.getUTCFullYear()}${p(d.getUTCMonth()+1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`; }
function icsDag(d){ const p=n=>String(n).padStart(2,'0'); return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}`; }
function icsEsc(s){ return String(s==null?'':s).replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r?\n/g,'\\n'); }
function bouwIcs(it){
  const start = new Date(it.start_op);
  const eind = it.eind_op ? new Date(it.eind_op) : new Date(start.getTime() + (it.hele_dag?24*3600*1000:3600*1000));
  const L = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Brandweer Nieuw-Beijerland//Agenda//NL','CALSCALE:GREGORIAN','BEGIN:VEVENT',
    `UID:agenda-${it.id}-${Date.now()}@brandweernieuwbeijerland.nl`, `DTSTAMP:${icsStamp(new Date())}`];
  if(it.hele_dag){ L.push(`DTSTART;VALUE=DATE:${icsDag(start)}`, `DTEND;VALUE=DATE:${icsDag(eind)}`); }
  else { L.push(`DTSTART:${icsStamp(start)}`, `DTEND:${icsStamp(eind)}`); }
  L.push(`SUMMARY:${icsEsc(it.titel)}`);
  if(it.locatie) L.push(`LOCATION:${icsEsc(it.locatie)}`);
  if(it.omschrijving) L.push(`DESCRIPTION:${icsEsc(it.omschrijving)}`);
  L.push('END:VEVENT','END:VCALENDAR');
  return L.join('\r\n') + '\r\n';
}
async function zetInAgenda(id){
  const it = agenda.find(x => x.id === id); if(!it || it.voorlopig) return;
  const ics = bouwIcs(it);
  // Android/desktop: open direct Google Agenda met een voor-ingevuld item (betrouwbaar, geen stille download).
  if(!isIOS()){
    const p = n => String(n).padStart(2,'0');
    const s = new Date(it.start_op);
    const e = it.eind_op ? new Date(it.eind_op) : new Date(s.getTime() + (it.hele_dag?864e5:36e5));
    const fmt = d => it.hele_dag
      ? `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}`
      : `${d.getUTCFullYear()}${p(d.getUTCMonth()+1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}00Z`;
    const q = new URLSearchParams({ action:'TEMPLATE', text: it.titel || 'Agendapunt',
      dates: `${fmt(s)}/${fmt(e)}`, details: it.omschrijving || '', location: it.locatie || '' });
    const gUrl = 'https://calendar.google.com/calendar/render?' + q.toString();
    const w = window.open(gUrl, '_blank'); if(!w) window.location.href = gUrl;
    return;
  }
  // iOS: Safari blokkeert navigatie naar een data:-URL. Zet het .ics als echte https-URL in Storage en
  // open die — Safari toont dan "Voeg toe aan Agenda".
  try {
    const blob = new Blob([ics], { type:'text/calendar;charset=utf-8' });
    const pad = `agenda/${it.id}-${Date.now()}.ics`;
    const { error } = await supabase.storage.from('bijlagen').upload(pad, blob, { contentType:'text/calendar;charset=utf-8', upsert:false });
    if(error) throw error;
    const { data: ond } = await supabase.storage.from('bijlagen').createSignedUrl(pad, 600);
    if(!ond || !ond.signedUrl) throw new Error('geen link');
    window.location.href = ond.signedUrl;
  } catch(err){
    // Laatste redmiddel: lokale download van het .ics-bestand.
    const blob = new Blob([ics], { type:'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const naam = (it.titel||'agenda').replace(/[^\w\- ]+/g,'').trim().slice(0,40) || 'agenda';
    const a = document.createElement('a'); a.href = url; a.download = naam + '.ics';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
}

/* Agenda beheren (beheerder / nieuws-recht) */
function agToggleVoorlopig(){
  const v = $('#ag-voorlopig').checked;
  const vast = $('#ag-vast'), vv = $('#ag-voorlopig-veld');
  if(vast) vast.hidden = v; if(vv) vv.hidden = !v;
}
function openAgendaForm(id){
  const it = id ? agenda.find(x => x.id === id) : null;
  const p = n => String(n).padStart(2,'0');
  $('#ag-titel').textContent = it ? 'Agendapunt bewerken' : 'Agendapunt toevoegen';
  $('#ag-id').value = it ? it.id : '';
  $('#ag-naam').value = it ? (it.titel||'') : '';
  $('#ag-voorlopig').checked = !!(it && it.voorlopig);
  $('#ag-kandidaat').value = it ? (it.kandidaat||'') : '';
  $('#ag-heledag').checked = !!(it && it.hele_dag);
  $('#ag-locatie').value = it ? (it.locatie||'') : '';
  $('#ag-omschrijving').value = it ? (it.omschrijving||'') : '';
  if(it && it.start_op && !it.voorlopig){
    const d = new Date(it.start_op);
    $('#ag-datum').value = `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;
    $('#ag-tijd').value = it.hele_dag ? '' : `${p(d.getHours())}:${p(d.getMinutes())}`;
  } else { $('#ag-datum').value = ''; $('#ag-tijd').value = ''; }
  $('#ag-eind').value = (it && it.eind_op && !it.hele_dag) ? (() => { const e=new Date(it.eind_op); return `${p(e.getHours())}:${p(e.getMinutes())}`; })() : '';
  agToggleVoorlopig();
  melding('#ag-melding','');
  $('#overlay-agenda').hidden = false;
  focusAlsMuis('#ag-naam');
}
function sluitAgendaForm(){ $('#overlay-agenda').hidden = true; }
bind('#agenda-toevoegen','click', () => openAgendaForm(null));
bind('#ag-annuleer','click', sluitAgendaForm);
bind('#ag-voorlopig','change', agToggleVoorlopig);
bind('#overlay-agenda','click', e => { if(e.target === $('#overlay-agenda')) sluitAgendaForm(); });
bind('#f-agenda','submit', async e => {
  e.preventDefault();
  const voorlopig = $('#ag-voorlopig').checked;
  const titel = $('#ag-naam').value.trim();
  if(!titel){ melding('#ag-melding','Vul een titel in.','fout'); return; }
  let start_op = null, hele_dag = $('#ag-heledag').checked, eind_op = null;
  if(!voorlopig){
    const datum = $('#ag-datum').value;
    if(!datum){ melding('#ag-melding','Vul een datum in, of zet het punt op voorlopig.','fout'); return; }
    const tijd = $('#ag-tijd').value;
    if(!tijd) hele_dag = true;               // geen tijd ingevuld = hele dag
    start_op = new Date(`${datum}T${hele_dag?'00:00':tijd}`).toISOString();
    const eind = $('#ag-eind').value;
    if(eind && !hele_dag) eind_op = new Date(`${datum}T${eind}`).toISOString();
  }
  const obj = { id: $('#ag-id').value || null, titel, voorlopig,
    kandidaat: voorlopig ? $('#ag-kandidaat').value.trim() : null,
    start_op, eind_op, hele_dag,
    locatie: $('#ag-locatie').value.trim(), omschrijving: $('#ag-omschrijving').value.trim() };
  $('#ag-opslaan').disabled = true; melding('#ag-melding','Opslaan…');
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body: { action:'agenda_save', agenda: obj } });
  $('#ag-opslaan').disabled = false;
  if(error || (data && !data.ok)){ melding('#ag-melding', (data && data.error) || vertaalFout((error&&error.message)||'Mislukt.'), 'fout'); return; }
  sluitAgendaForm(); await laadNieuws();
});
async function verwijderAgenda(id){
  const it = agenda.find(x => x.id === id);
  if(!confirm('Dit agendapunt verwijderen?\n\n'+(it?it.titel:''))) return;
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body: { action:'agenda_del', id } });
  if(error || (data && !data.ok)){ alert((data && data.error) || 'Verwijderen mislukt.'); return; }
  await laadNieuws();
}

/* ============ Kazerne reserveren ============ */
const KAZ_DAG = ['Zo','Ma','Di','Wo','Do','Vr','Za'];
function kazKey(d){ const p=n=>String(n).padStart(2,'0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`; }
function kazVandaagKey(){ return kazKey(new Date()); }
function hhmm(t){ return t ? String(t).slice(0,5) : ''; }
let ledenPerEmail = null;   // e-mail (kleine letters) -> naam, om e-mailadressen als naam te vervangen
async function laadLedenPerEmail(){
  if(ledenPerEmail) return;
  ledenPerEmail = {};
  try{
    const { data } = await supabase.from('leden').select('naam,voornaam,achternaam,email');
    (data||[]).forEach(l => { if(l.email) ledenPerEmail[String(l.email).trim().toLowerCase()] = ledNaam(l); });
  }catch(e){}
}
function naamVoorWeergave(n){
  const v = String(n||'').trim();
  if(!v.includes('@')) return v;
  return (ledenPerEmail && ledenPerEmail[v.toLowerCase()]) || v.split('@')[0];
}
async function laadReserveringen(){
  try{
    const [{ data }] = await Promise.all([
      supabase.from('reserveringen').select('*').order('datum',{ascending:true}).order('start_tijd',{ascending:true,nullsFirst:true}),
      laadLedenPerEmail(),
    ]);
    reserveringen = data || [];
  }catch(e){ reserveringen = []; }
  if(!kazMaand){ const n = new Date(); kazMaand = new Date(n.getFullYear(), n.getMonth(), 1); }
  renderKazerne();
}
/* Alle bezettingen op een dag: eigen reserveringen + oefenavonden uit de agenda (niet-voorlopig). */
function bezetOpDag(key){
  const uit = reserveringen.filter(r => r.datum === key).map(r => ({
    bron:'res', id:r.id, hele_dag:r.hele_dag, start:hhmm(r.start_tijd), eind:hhmm(r.eind_tijd),
    titel:r.doel, door:naamVoorWeergave(r.door_naam), door_id:r.door_id, opmerking:r.opmerking||''
  }));
  for(const it of agenda){
    if(it.voorlopig || !it.start_op) continue;
    const d = new Date(it.start_op);
    if(kazKey(d) !== key) continue;
    const eind = it.eind_op ? new Date(it.eind_op) : null;
    uit.push({ bron:'agenda', id:'a'+it.id, hele_dag:!!it.hele_dag,
      start: it.hele_dag?'':d.toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'}),
      eind: eind?eind.toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'}):'',
      titel:it.titel, door:'Uit de agenda', door_id:null, opmerking:it.locatie||'' });
  }
  // Vaste wekelijkse oefenavond: elke donderdag 19:30–23:00. Niet tonen als er die avond al een
  // agenda-item overlapt (dan is dát de oefenavond van die week).
  const vast = vasteOefenavond(key);
  if(vast){
    const alAgenda = uit.some(x=> x.bron==='agenda' && (x.hele_dag || ((x.start||'00:00') < vast.eind && vast.start < (x.eind||'23:59'))));
    if(!alAgenda) uit.push({ bron:'vast', id:'v'+key, hele_dag:false, start:vast.start, eind:vast.eind,
      titel:'Oefenavond', door:'Vaste oefenavond', door_id:null, opmerking:'Standaard donderdagavond' });
  }
  return uit.sort((a,b)=> (a.hele_dag?0:1)-(b.hele_dag?0:1) || (a.start||'').localeCompare(b.start||''));
}
/* Vaste oefenavond: donderdag (getDay()===4), 19:30–23:00. Geeft het tijdvak of null. */
function vasteOefenavond(key){
  const d = new Date(key+'T00:00:00');
  return d.getDay()===4 ? { start:'19:30', eind:'23:00' } : null;
}
function kazWissel(delta){ kazMaand = new Date(kazMaand.getFullYear(), kazMaand.getMonth()+delta, 1); renderKazerne(); }
function renderKazerne(){
  const box = $('#view-kazerne'); if(!box) return;
  const kal = $('#kaz-kal'), lijst = $('#kaz-lijst'); if(!kal||!lijst) return;
  const jaar = kazMaand.getFullYear(), mnd = kazMaand.getMonth();
  $('#kaz-maandnaam').textContent = `${AG_MND[mnd+1].charAt(0).toUpperCase()+AG_MND[mnd+1].slice(1)} ${jaar}`;
  // Grid opbouwen (week begint zondag).
  const eerste = new Date(jaar, mnd, 1);
  let off = eerste.getDay(); // zo=0
  const dagenInMnd = new Date(jaar, mnd+1, 0).getDate();
  const vandaag = kazVandaagKey();
  let cells = KAZ_DAG.map(d=>`<div class="kaz-kop">${d}</div>`).join('');
  for(let i=0;i<off;i++) cells += '<div class="kaz-cel leeg"></div>';
  for(let dag=1; dag<=dagenInMnd; dag++){
    const key = kazKey(new Date(jaar,mnd,dag));
    const items = bezetOpDag(key);
    // Reservering = eigen reservering óf agenda-item (rood). Oefenavond = vaste donderdag (blauw).
    const heeftRes = items.some(x=>x.bron==='res'||x.bron==='agenda');
    const heeftOef = items.some(x=>x.bron==='vast');
    const cls = ['kaz-cel'];
    if(key===vandaag) cls.push('vandaag');
    if(items.length) cls.push('bezet');
    const stip = items.length ? `<span class="kaz-stip">${heeftRes?'<i class="pt res"></i>':''}${heeftOef?'<i class="pt ag"></i>':''}</span>` : '';
    cells += `<button type="button" class="${cls.join(' ')}" data-kazdag="${key}"><span class="kaz-nr">${dag}</span>${stip}</button>`;
  }
  kal.innerHTML = cells;
  kal.querySelectorAll('[data-kazdag]').forEach(b=> b.onclick = ()=> openResForm(null, b.dataset.kazdag));
  // Lijst: reserveringen én agenda-items (beide reserveringen) vanaf vandaag.
  // De vaste oefenavond (donderdag) staat alleen in de kalender, niet in de lijst.
  const komend = [];
  const grens = vandaag;
  const agKeys = agenda.filter(a=>!a.voorlopig&&a.start_op).map(a=>kazKey(new Date(a.start_op)));
  const keys = [...new Set([...reserveringen.map(r=>r.datum), ...agKeys])].filter(k=>k>=grens).sort();
  keys.forEach(k=>{ const items=bezetOpDag(k).filter(x=>x.bron==='res'||x.bron==='agenda'); if(items.length) komend.push([k,items]); });
  if(!komend.length){ lijst.innerHTML = '<div class="kaart" style="color:var(--slate)">Nog geen reserveringen. Tik op een dag of op “+ Reserveren”.</div>'; return; }
  // Compacte lijst: per regel datum + tijd links, wat/wie in het midden, acties rechts (ook op mobiel).
  const rijenHtml = [];
  for(const [k,items] of komend.slice(0,40)){
    const d = new Date(k+'T00:00:00');
    const datum = d.toLocaleDateString('nl-NL',{weekday:'short', day:'numeric', month:'short'}).replace('.', '');
    for(const x of items){
      const tijd = x.hele_dag ? 'Hele dag' : (x.eind?`${x.start}–${x.eind}`:x.start);
      const mag = x.bron==='res' && (String(x.door_id)===String(mijnUserId) || rolHuidig==='beheerder');
      const act = mag ? `<button class="icoon" data-resedit="${x.id}" title="Bewerken" aria-label="Bewerken">✎</button><button class="icoon" data-resdel="${x.id}" title="Verwijderen" aria-label="Verwijderen">🗑</button>` : '';
      const tag = '';   // 'Uit de agenda' staat al in de tweede regel
      const door = x.bron==='res'
        ? 'door '+esc(x.door||'lid') + (x.opmerking?' · '+esc(x.opmerking):'')
        : 'Uit de agenda' + (x.opmerking?' · '+esc(x.opmerking):'');
      rijenHtml.push(`<div class="kaz-rij">
        <div class="kaz-wanneer"><div class="kaz-datum">${esc(datum)}</div><div class="kaz-uur">${esc(tijd)}</div></div>
        <div class="kaz-wat"><div class="kaz-doel"><span>${esc(x.titel)}</span>${tag}</div><div class="kaz-door">${door}</div></div>
        ${act?`<div class="kaz-act">${act}</div>`:''}
      </div>`);
    }
  }
  lijst.innerHTML = `<div class="kaz-lijstkaart">${rijenHtml.join('')}</div>`;
  lijst.querySelectorAll('[data-resedit]').forEach(b=> b.onclick = ()=> openResForm(Number(b.dataset.resedit), null));
  lijst.querySelectorAll('[data-resdel]').forEach(b=> b.onclick = ()=> verwijderReservering(Number(b.dataset.resdel)));
}
function openResForm(id, dateKey){
  resConflictOk = false;
  const r = id ? reserveringen.find(x=>x.id===id) : null;
  $('#res-id').value = r ? r.id : '';
  $('#res-datum').value = r ? r.datum : (dateKey || kazVandaagKey());
  $('#res-heledag').checked = r ? !!r.hele_dag : false;
  $('#res-start').value = r ? hhmm(r.start_tijd) : '';
  $('#res-eind').value = r ? hhmm(r.eind_tijd) : '';
  $('#res-doel').value = r ? (r.doel||'') : '';
  $('#res-opm').value = r ? (r.opmerking||'') : '';
  const ak = $('#res-akkoord'); if(ak) ak.checked = !!r;   // bij bewerken al akkoord; bij nieuw opnieuw aanvinken
  resToggleHeledag();
  $('#res-melding').textContent = '';
  $('#res-vtitel').textContent = r ? 'Reservering bewerken' : 'Kazerne reserveren';
  $('#overlay-res').hidden = false;
  setTimeout(()=>focusAlsMuis('#res-doel'), 50);
}
function resToggleHeledag(){ const v=$('#res-heledag').checked; const t=$('#res-tijden'); if(t) t.hidden=v; }
function resOverlap(datum, start, eind, heledag, negeerId){
  // Telt mee: andere reserveringen, oefenavonden uit de agenda én de vaste donderdagavond.
  return bezetOpDag(datum).some(x=>{
    if(x.bron==='res' && negeerId && x.id===negeerId) return false;
    if(heledag || x.hele_dag) return true;
    const s1=start||'00:00', e1=eind||'23:59', s2=x.start||'00:00', e2=x.eind||'23:59';
    return s1 < e2 && s2 < e1;
  });
}
async function saveReservering(e){
  e.preventDefault();
  if(!mijnUserId){ $('#res-melding').textContent='Niet ingelogd.'; return; }
  const id = $('#res-id').value ? Number($('#res-id').value) : null;
  const datum = $('#res-datum').value;
  const heledag = $('#res-heledag').checked;
  const start = heledag ? null : ($('#res-start').value||null);
  const eind = heledag ? null : ($('#res-eind').value||null);
  const doel = $('#res-doel').value.trim();
  const opm = $('#res-opm').value.trim() || null;
  if(!datum){ $('#res-melding').textContent='Kies een datum.'; return; }
  if(!doel){ $('#res-melding').textContent='Vul in waarvoor je reserveert.'; return; }
  if(!heledag && start && eind && eind<=start){ $('#res-melding').textContent='De eindtijd moet na de begintijd liggen.'; return; }
  if(!$('#res-akkoord').checked){ $('#res-melding').textContent='Zet een vinkje dat je akkoord gaat met het reglement.'; return; }
  // Overlap is niet toegestaan: hard blokkeren (geen dubbele boeking).
  if(resOverlap(datum, start, eind, heledag, id)){
    const bez = bezetOpDag(datum).filter(x=> !(x.bron==='res' && x.id===id)).map(x=>`${x.titel} — ${x.hele_dag?'hele dag':x.start+(x.eind?'–'+x.eind:'')}`).join('; ');
    $('#res-melding').innerHTML = `⚠️ De kazerne is dan al bezet (${esc(bez)}). Kies een andere datum of tijd.`;
    return;
  }
  const rij = { datum, hele_dag:heledag, start_tijd:start, eind_tijd:eind, doel, opmerking:opm };
  $('#res-melding').textContent = 'Opslaan…';
  let error;
  // Bij bewerken blijft de oorspronkelijke reserveerder staan; alleen een nieuwe reservering krijgt jouw naam.
  if(id){ ({ error } = await supabase.from('reserveringen').update(rij).eq('id', id)); }
  else { ({ error } = await supabase.from('reserveringen').insert({ ...rij, door_id:mijnUserId, door_naam:mijnNaam })); }
  if(error){ $('#res-melding').textContent = 'Opslaan mislukt: '+error.message; return; }
  $('#overlay-res').hidden = true;
  await laadReserveringen();
}
function sluitResForm(){ $('#overlay-res').hidden = true; }
bind('#res-toevoegen','click', () => openResForm(null, null));
bind('#res-annuleer','click', sluitResForm);
bind('#res-heledag','change', resToggleHeledag);
bind('#kaz-vorige','click', () => kazWissel(-1));
bind('#kaz-volgende','click', () => kazWissel(1));
bind('#overlay-res','click', e => { if(e.target === $('#overlay-res')) sluitResForm(); });
bind('#res-reglement-link','click', e => { e.preventDefault(); sluitResForm(); const d = $('#kaz-reglement'); if(d){ d.open = true; d.scrollIntoView({behavior:'smooth', block:'start'}); } });
bind('#f-res','submit', saveReservering);
async function verwijderReservering(id){
  const r = reserveringen.find(x=>x.id===id);
  if(!confirm('Deze reservering verwijderen?\n\n'+(r?r.doel:''))) return;
  const { error } = await supabase.from('reserveringen').delete().eq('id', id);
  if(error){ alert('Verwijderen mislukt: '+error.message); return; }
  await laadReserveringen();
}

/* ============ Oefeningen: ploegindeling & beurtvolgorde ============ */
let oefeningen = [], oefIndeling = [], oefLeden = [], magOefen = false, oefInzetAantal = 1;
const OEF_ROL = [['bevelvoerder','Bevelvoerder'],['chauffeur','Chauffeur/pompbediener'],['manschap','Manschap'],['veb','VEB']];
function oefNaam(id){ const l = oefLeden.find(x=>String(x.id)===String(id)); return l ? (l.naam || l.voornaam || ('Lid '+id)) : ('Lid '+id); }
function oefDatumLang(d){ const x=new Date(d+'T00:00:00'); return `${KAZ_DAG[x.getDay()]} ${x.getDate()} ${AG_MND[x.getMonth()+1]} ${x.getFullYear()}`; }
function oefDatumKort(d){ const x=new Date(d+'T00:00:00'); return `${x.getDate()} ${MAAND_KORT[x.getMonth()+1]} ${x.getFullYear()}`; }
function oefEligible(rol){
  return oefLeden.filter(l=>{
    if(rol==='bevelvoerder') return !!l.bevelvoerder;
    if(rol==='chauffeur') return !!l.chauffeur_ts;
    if(rol==='manschap') return !!(l.manschap || l.asp_manschap);
    if(rol==='veb') return !!(l.verkenner_veb || l.chauffeur_veb);
    return false;
  });
}
function oefDatumKlein(d){ const x=new Date(d+'T00:00:00'); return `${x.getDate()}-${x.getMonth()+1}-${String(x.getFullYear()).slice(-2)}`; }
function oefNatRol(f){ return f==='bv'?'bevelvoerder':f==='cp'?'chauffeur':/^v/.test(f)?'veb':'manschap'; } // natuurlijke rol van een plek
function oefRolKort(r){ return r==='bevelvoerder'?'bevelvoerder':r==='chauffeur'?'pompbediener':r==='veb'?'VEB':'manschap'; }
function oefFunctieVan(i){ return i.rol==='bevelvoerder'?'bv':i.rol==='chauffeur'?'cp':i.rol==='veb'?'v'+i.positie:String(i.positie); } // fallback voor oude regels
// Per rol en per lid: laatste inzet-datum én punten (1 punt per oefening waarin het lid die rol deed;
// twee inzetten op dezelfde avond = 1 punt).
function oefStats(){
  const dv={}; oefeningen.forEach(o=> dv[o.id]=o.datum);
  const laatst={bevelvoerder:{},chauffeur:{},manschap:{},veb:{}};
  const gezien={bevelvoerder:{},chauffeur:{},manschap:{},veb:{}};
  oefIndeling.forEach(i=>{ const d=dv[i.oefening_id], t=laatst[i.rol]; if(!d||!t) return;
    if(!t[i.lid_id] || d>t[i.lid_id]) t[i.lid_id]=d;
    const g=gezien[i.rol]; (g[i.lid_id]=g[i.lid_id]||new Set()).add(i.oefening_id);
  });
  const punten={bevelvoerder:{},chauffeur:{},manschap:{},veb:{}};
  for(const rol of ['bevelvoerder','chauffeur','manschap','veb']) for(const lid in gezien[rol]) punten[rol][lid]=gezien[rol][lid].size;
  return {laatst,punten};
}
// Aan de beurt: minste punten eerst (eerlijk), dan wie het langst geleden (of nog nooit) de rol deed.
function oefBeurt(rol){
  const {laatst,punten}=oefStats(); const L=laatst[rol]||{}, P=punten[rol]||{};
  return oefEligible(rol).map(l=>({l, datum:L[l.id]||null, punten:P[l.id]||0}))
    .sort((a,b)=>{
      if(a.punten!==b.punten) return a.punten-b.punten;
      if(a.datum===b.datum) return (a.l.volgorde||0)-(b.l.volgorde||0);
      if(!a.datum) return -1; if(!b.datum) return 1;
      return a.datum<b.datum?-1:1;
    });
}
async function laadOefeningen(){
  try{
    const [{data:oef},{data:ind},{data:ld}] = await Promise.all([
      supabase.from('oefeningen').select('*').order('datum',{ascending:false}),
      supabase.from('oefen_indeling').select('*'),
      supabase.from('leden').select('id,naam,voornaam,volgorde,actief,bevelvoerder,chauffeur_ts,manschap,asp_manschap,verkenner_veb,chauffeur_veb,oefenleider').order('volgorde',{ascending:true}),
    ]);
    oefeningen = oef||[]; oefIndeling = ind||[]; oefLeden = (ld||[]).filter(l=>l.actief!==false);
  }catch(e){ oefeningen=[]; oefIndeling=[]; oefLeden=[]; }
  magOefen = (rolHuidig==='beheerder') || (Array.isArray(mijnKwals) && mijnKwals.includes('oefenleider'));
  renderOefeningen();
}
function renderOefeningen(){
  const bk=$('#oef-beurt');
  if(bk){
    bk.innerHTML = OEF_ROL.map(([rol,lab])=>{
      const lijst=oefBeurt(rol);
      if(!lijst.length) return `<div class="oef-kaart"><h3>${lab}</h3><div class="oef-leeg">Geen gekwalificeerde leden.</div></div>`;
      // Compacte lijst: naam op één regel, daaronder 'laatst' klein; punten rechts. Top 5 zichtbaar, rest uitklapbaar.
      const TOP=5;
      const rijen=lijst.map((x,i)=>{const nm=oefNaam(x.l.id);return `<li class="oef-item${i===0?' nu':''}${i>=TOP?' oef-extra':''}"><span class="oef-rnr">${i+1}</span><span class="oef-wie"><span class="oef-nm" title="${esc(nm)}">${esc(nm)}</span><span class="oef-wanneer">${x.datum?'Laatst '+oefDatumKlein(x.datum):'Nog nooit'}</span></span><span class="oef-pt" title="${x.punten} punt${x.punten===1?'':'en'}">${x.punten}<small>p</small></span></li>`;}).join('');
      const meer=lijst.length>TOP?`<button type="button" class="oef-meer" data-oefmeer>Toon alle ${lijst.length}</button>`:'';
      return `<div class="oef-kaart"><h3><span class="oef-lab">${String(lab).replace('/','/<wbr>')}</span><span class="oef-aantal">${lijst.length}</span></h3><ol class="oef-lijst">${rijen}</ol>${meer}</div>`;
    }).join('');
    if(!bk.dataset.meerBound){ bk.dataset.meerBound='1'; bk.addEventListener('click',e=>{const b=e.target.closest('[data-oefmeer]'); if(!b) return; const k=b.closest('.oef-kaart'); const open=k.classList.toggle('open'); b.textContent=open?'Toon minder':`Toon alle ${k.querySelectorAll('.oef-item').length}`;}); }
  }
  const tk=$('#oef-toevoegen'); if(tk) tk.hidden = !magOefen;
  const hist=$('#oef-historie'); if(!hist) return;
  if(!oefeningen.length){ hist.innerHTML='<div class="kaart" style="color:var(--slate)">Nog geen oefenavonden vastgelegd.</div>'; return; }
  hist.innerHTML = oefeningen.map(o=>{
    const beheer = magOefen ? `<div class="oef-acties"><button class="icoon" data-oefedit="${o.id}" title="Bewerken">✎ Bewerken</button><button class="icoon" data-oefdel="${o.id}" title="Verwijderen">🗑 Verwijderen</button></div>` : '';
    // Avond zonder ploegindeling: platte regel met de reden erbij (telt niet mee voor de punten).
    if(o.vorm==='elementair'){
      const beheerI = magOefen ? `<span class="oef-acties"><button class="icoon" data-oefedit="${o.id}" title="Bewerken">✎</button><button class="icoon" data-oefdel="${o.id}" title="Verwijderen">🗑</button></span>` : '';
      return `<div class="oef-rij oef-plat"><div class="oef-plat-top"><span class="oef-datum">${esc(oefDatumLang(o.datum))}</span><span class="oef-tag">geen inzetvorm</span>${beheerI}</div><div class="oef-reden">${o.opmerking?esc(o.opmerking):'Geen inzetvorm'}</div></div>`;
    }
    let body, tag;
    {
      const inds=oefIndeling.filter(i=>i.oefening_id===o.id);
      const nums=[...new Set(inds.map(i=>i.inzet))].sort();
      const n=nums.length||1; tag=`<span class="oef-tag">${n} inzet${n>1?'ten':''}</span>`;
      body=(nums.length?nums:[1]).map(nz=>{
        const cel=(f)=>{ const x=inds.find(i=>i.inzet===nz && (i.functie? i.functie===f : oefFunctieVan(i)===f)); if(!x) return '—';
          const nat=oefNatRol(f); const extra = (x.rol && x.rol!==nat)?` <span class="oef-telt">(telt als ${oefRolKort(x.rol)})</span>`:'';
          return esc(oefNaam(x.lid_id))+extra; };
        const regels=[['Bevelvoerder','bv'],['Chauffeur/pompbediener','cp'],['Nr. 1','1'],['Nr. 2','2'],['Nr. 3','3'],['Nr. 4','4']]
          .map(([lab,f])=>`<div class="oef-pos"><span class="oef-pos-lab">${lab}</span><span class="oef-pos-nm">${cel(f)}</span></div>`).join('');
        const heeftVeb=inds.some(i=>i.inzet===nz && /^v/.test(i.functie||oefFunctieVan(i)));
        const vebRegels=heeftVeb ? [['VEB 1','v1'],['VEB 2','v2'],['VEB 3','v3']].map(([lab,f])=>`<div class="oef-pos"><span class="oef-pos-lab">${lab}</span><span class="oef-pos-nm">${cel(f)}</span></div>`).join('') : '';
        return `<div class="oef-inzet">${nums.length>1?`<div class="oef-inzet-kop">Inzet ${nz}</div>`:''}${regels}${vebRegels}</div>`;
      }).join('');
    }
    return `<details class="oef-rij"><summary><span class="oef-datum">${esc(oefDatumLang(o.datum))}</span>${tag}<span class="oef-chev">›</span></summary><div class="oef-body">${body}${o.opmerking?`<div class="oef-opm">${esc(o.opmerking)}</div>`:''}${beheer}</div></details>`;
  }).join('');
  hist.querySelectorAll('[data-oefedit]').forEach(b=>b.onclick=(e)=>{ e.preventDefault(); e.stopPropagation(); openOefForm(Number(b.dataset.oefedit)); });
  hist.querySelectorAll('[data-oefdel]').forEach(b=>b.onclick=(e)=>{ e.preventDefault(); e.stopPropagation(); verwijderOefening(Number(b.dataset.oefdel)); });
}
// Dropdown voor manschap-plekken: alleen gekwalificeerde leden, op beurtvolgorde.
function oefSelectOpties(rol,gekozen){
  return ['<option value="">— kies —</option>'].concat(oefBeurt(rol).map(x=>`<option value="${x.l.id}"${String(gekozen)===String(x.l.id)?' selected':''}>${esc(oefNaam(x.l.id))} · ${x.punten}p${x.datum?' · '+oefDatumKlein(x.datum):' · nog nooit'}</option>`)).join('');
}
// Dropdown voor bevelvoerder/chauffeur: gekwalificeerden op beurtvolgorde eerst, daaronder de rest
// (voor invallers/leden in opleiding).
function oefSelectAlle(natRol,gekozen){
  const beurt=oefBeurt(natRol); const inB=new Set(beurt.map(x=>String(x.l.id)));
  let h='<option value="">— kies —</option>';
  h+=beurt.map(x=>`<option value="${x.l.id}"${String(gekozen)===String(x.l.id)?' selected':''}>${esc(oefNaam(x.l.id))} · ${x.punten}p${x.datum?' · '+oefDatumKlein(x.datum):' · nog nooit'}</option>`).join('');
  const rest=oefLeden.filter(l=>!inB.has(String(l.id))).sort((a,b)=>(a.volgorde||0)-(b.volgorde||0));
  if(rest.length){ h+='<option value="" disabled>── overig (invaller/opleiding) ──</option>'; h+=rest.map(l=>`<option value="${l.id}"${String(gekozen)===String(l.id)?' selected':''}>${esc(oefNaam(l.id))}</option>`).join(''); }
  return h;
}
function oefTeltOpties(slot,gekozen){
  const opties = slot==='bv'
    ? [['bevelvoerder','telt als bevelvoerder'],['chauffeur','telt als pompbediener'],['manschap','telt als manschap']]
    : [['chauffeur','telt als pompbediener'],['manschap','telt als manschap']];
  const def = slot==='bv'?'bevelvoerder':'chauffeur'; const g=gekozen||def;
  return opties.map(([v,l])=>`<option value="${v}"${v===g?' selected':''}>${l}</option>`).join('');
}
function oefInzetBlok(nz,d){
  d=d||{};
  return `<div class="oef-inzetvak" data-inzet="${nz}">
    <div class="oef-inzet-titel">Inzet ${nz}</div>
    <label>Bevelvoerder</label>
    <div class="oef-slot"><select data-functie="bv">${oefSelectAlle('bevelvoerder',d.bv)}</select><select class="oef-teltsel" data-teltfor="bv">${oefTeltOpties('bv',d.bvRol)}</select></div>
    <label>Chauffeur/pompbediener</label>
    <div class="oef-slot"><select data-functie="cp">${oefSelectAlle('chauffeur',d.cp)}</select><select class="oef-teltsel" data-teltfor="cp">${oefTeltOpties('cp',d.cpRol)}</select></div>
    <label>Nr. 1</label><select data-functie="1">${oefSelectOpties('manschap',d.m1)}</select>
    <label>Nr. 2</label><select data-functie="2">${oefSelectOpties('manschap',d.m2)}</select>
    <label>Nr. 3</label><select data-functie="3">${oefSelectOpties('manschap',d.m3)}</select>
    <label>Nr. 4</label><select data-functie="4">${oefSelectOpties('manschap',d.m4)}</select>
    <div class="oef-veb-kop">VEB (optioneel)</div>
    <label>VEB 1</label><select data-functie="v1">${oefSelectOpties('veb',d.v1)}</select>
    <label>VEB 2</label><select data-functie="v2">${oefSelectOpties('veb',d.v2)}</select>
    <label>VEB 3</label><select data-functie="v3">${oefSelectOpties('veb',d.v3)}</select>
  </div>`;
}
function oefLeesInzetten(){
  return [...document.querySelectorAll('#oef-inzetten .oef-inzetvak')].map(vak=>{
    const pv=f=>{ const s=[...vak.querySelectorAll('select[data-functie]')].find(s=>s.dataset.functie===f); return s?s.value:''; };
    const tv=f=>{ const s=[...vak.querySelectorAll('select[data-teltfor]')].find(s=>s.dataset.teltfor===f); return s?s.value:''; };
    return { bv:pv('bv'), bvRol:tv('bv')||'bevelvoerder', cp:pv('cp'), cpRol:tv('cp')||'chauffeur', m1:pv('1'), m2:pv('2'), m3:pv('3'), m4:pv('4'), v1:pv('v1'), v2:pv('v2'), v3:pv('v3') };
  });
}
function oefVormHuidig(){ const r=[...$$('input[name="oef-vorm"]')].find(x=>x.checked); return r?r.value:'inzet'; }
function oefVormToggle(){ const w=$('#oef-inzetwrap'); if(w) w.hidden = (oefVormHuidig()!=='inzet'); }
function oefAantalWissel(){
  const n=Number($('#oef-aantal').value)||1; const cur=oefLeesInzetten(); const data=[];
  for(let i=0;i<n;i++) data.push(cur[i]||null);
  $('#oef-inzetten').innerHTML = data.map((d,i)=>oefInzetBlok(i+1,d)).join('');
}
function openOefForm(id){
  const o=id?oefeningen.find(x=>x.id===id):null;
  $('#oef-id').value=o?o.id:''; $('#oef-vtitel').textContent=o?'Oefenavond bewerken':'Oefenavond vastleggen';
  $('#oef-datum').value=o?o.datum:kazVandaagKey();
  const vorm=o?o.vorm:'inzet'; [...$$('input[name="oef-vorm"]')].forEach(r=> r.checked=(r.value===vorm));
  $('#oef-opm2').value=o?(o.opmerking||''):'';
  let inzetData=[null];
  if(o && o.vorm==='inzet'){
    const inds=oefIndeling.filter(i=>i.oefening_id===o.id); const nums=[...new Set(inds.map(i=>i.inzet))].sort();
    inzetData=(nums.length?nums:[1]).map(nz=>{ const gf=f=>{ const x=inds.find(i=>i.inzet===nz && (i.functie?i.functie===f:oefFunctieVan(i)===f)); return x?{lid:x.lid_id,rol:x.rol}:{lid:'',rol:''}; };
      const bv=gf('bv'),cp=gf('cp');
      return { bv:bv.lid, bvRol:bv.rol||'bevelvoerder', cp:cp.lid, cpRol:cp.rol||'chauffeur', m1:gf('1').lid, m2:gf('2').lid, m3:gf('3').lid, m4:gf('4').lid, v1:gf('v1').lid, v2:gf('v2').lid, v3:gf('v3').lid }; });
  }
  oefInzetAantal=inzetData.length; $('#oef-aantal').value=String(oefInzetAantal);
  $('#oef-inzetten').innerHTML = inzetData.map((d,i)=>oefInzetBlok(i+1,d)).join('');
  oefVormToggle(); $('#oef-melding').textContent=''; $('#overlay-oef').hidden=false;
}
async function saveOefening(e){
  e.preventDefault();
  if(!magOefen){ $('#oef-melding').textContent='Je hebt geen rechten om oefeningen vast te leggen.'; return; }
  const id=$('#oef-id').value?Number($('#oef-id').value):null;
  const datum=$('#oef-datum').value; const vorm=oefVormHuidig(); const opm=$('#oef-opm2').value.trim()||null;
  if(!datum){ $('#oef-melding').textContent='Kies een datum.'; return; }
  let rows=[];
  if(vorm==='inzet'){
    oefLeesInzetten().forEach((d,idx)=>{ const nz=idx+1;
      if(d.bv) rows.push({inzet:nz,functie:'bv',rol:d.bvRol||'bevelvoerder',positie:null,lid_id:Number(d.bv)});
      if(d.cp) rows.push({inzet:nz,functie:'cp',rol:d.cpRol||'chauffeur',positie:null,lid_id:Number(d.cp)});
      [d.m1,d.m2,d.m3,d.m4].forEach((v,pi)=>{ if(v) rows.push({inzet:nz,functie:String(pi+1),rol:'manschap',positie:pi+1,lid_id:Number(v)}); });
      [d.v1,d.v2,d.v3].forEach((v,pi)=>{ if(v) rows.push({inzet:nz,functie:'v'+(pi+1),rol:'veb',positie:pi+1,lid_id:Number(v)}); });
    });
    if(!rows.length){ $('#oef-melding').textContent='Vul minstens één rol in, of kies “Elementair”.'; return; }
  }
  $('#oef-melding').textContent='Opslaan…';
  let oefId=id;
  if(id){
    const { error } = await supabase.from('oefeningen').update({datum,vorm,opmerking:opm}).eq('id',id);
    if(error){ $('#oef-melding').textContent='Opslaan mislukt: '+oefFout(error); return; }
    await supabase.from('oefen_indeling').delete().eq('oefening_id',id);
  } else {
    const { data, error } = await supabase.from('oefeningen').insert({datum,vorm,opmerking:opm,door_naam:mijnNaam}).select('id').single();
    if(error){ $('#oef-melding').textContent='Opslaan mislukt: '+oefFout(error); return; }
    oefId=data.id;
  }
  if(vorm==='inzet' && rows.length){
    const { error } = await supabase.from('oefen_indeling').insert(rows.map(r=>({...r, oefening_id:oefId})));
    if(error){ $('#oef-melding').textContent='Indeling opslaan mislukt: '+error.message; return; }
  }
  $('#overlay-oef').hidden=true; await laadOefeningen();
}
function oefFout(error){ const m=(error&&error.message)||''; return /duplicate|unique/i.test(m) ? 'er bestaat al een oefenavond op die datum.' : m; }
async function verwijderOefening(id){
  const o=oefeningen.find(x=>x.id===id);
  if(!confirm('Deze oefenavond verwijderen?\n\n'+(o?oefDatumLang(o.datum):''))) return;
  const { error } = await supabase.from('oefeningen').delete().eq('id',id);
  if(error){ alert('Verwijderen mislukt: '+error.message); return; }
  await laadOefeningen();
}
bind('#oef-toevoegen','click',()=>openOefForm(null));
bind('#oef-annuleer','click',()=>{ $('#overlay-oef').hidden=true; });
bind('#overlay-oef','click', e=>{ if(e.target===$('#overlay-oef')) $('#overlay-oef').hidden=true; });
bind('#f-oef','submit', saveOefening);
bind('#oef-aantal','change', oefAantalWissel);
[...$$('input[name="oef-vorm"]')].forEach(r=> r.addEventListener('change', oefVormToggle));

/* ============ Verjaardagen ============ */
const MAAND_KORT = ['','jan','feb','mrt','apr','mei','jun','jul','aug','sep','okt','nov','dec'];
function voornaamVan(v){ return v.voornaam || (v.naam||'').split(' ')[0] || v.naam || ''; }
function dagenTot(dag, maand){
  const nu = new Date();
  const t0 = new Date(nu.getFullYear(), nu.getMonth(), nu.getDate());
  let next = new Date(nu.getFullYear(), maand-1, dag);
  if(next < t0) next = new Date(nu.getFullYear()+1, maand-1, dag);
  return Math.round((next - t0) / 86400000);
}
async function laadVerjaardagen(){
  try{
    const { data } = await supabase.from('leden')
      .select('naam,voornaam,geboortedag,geboortemaand,actief')
      .not('geboortemaand','is',null).not('geboortedag','is',null);
    verjaardagen = (data || []).filter(v => v.actief !== false);
  }catch(e){ verjaardagen = []; }
  renderVerjaardagen();
}
function renderVerjaardagen(){
  const box = $('#verjaardagen'); const sec = $('#sec-verjaardagen');
  if(!box) return;
  if(!verjaardagen.length){ if(sec) sec.hidden = true; box.innerHTML = ''; return; }
  const rijen = verjaardagen
    .map(v => ({ ...v, dagen: dagenTot(v.geboortedag, v.geboortemaand) }))
    .sort((a,b) => a.dagen - b.dagen);
  // Alle jarigen van vandaag tonen + de eerstvolgende tot er minstens 5 staan.
  const vandaag = rijen.filter(r => r.dagen === 0);
  const rest = rijen.filter(r => r.dagen > 0).slice(0, Math.max(0, 5 - vandaag.length));
  const toon = [...vandaag, ...rest];
  if(sec) sec.hidden = false;
  box.innerHTML = toon.map(r => {
    const datum = r.geboortedag + ' ' + (MAAND_KORT[r.geboortemaand] || '');
    let rel = datum;
    if(r.dagen === 0) rel = 'vandaag jarig 🎉';
    else if(r.dagen === 1) rel = 'morgen · ' + datum;
    else if(r.dagen <= 7) rel = 'over ' + r.dagen + ' dagen · ' + datum;
    else rel = datum;
    return `<div class="verj-rij${r.dagen===0?' jarig':''}">
      <span class="verj-naam">${r.dagen===0?'🎂 ':''}${esc(r.naam)}</span>
      <span class="verj-dat">${esc(rel)}</span>
    </div>`;
  }).join('');
}

/* ============ Wedstrijden (archief uit de database, beheerbaar) ============ */
function wedEindNum(u){ return /^\d+$/.test(String(u==null?'':u)) ? parseInt(u,10) : null; }
function wedMedaille(n){ return n===1?'🥇':n===2?'🥈':n===3?'🥉':''; }

/* Sorteerbare kolomkoppen, zelfde werking/opmaak als tabel Beschikbaarheid. */
let wedSort = { key:'datum', dir:-1 };   // standaard: nieuwste datum eerst
let wedKoppenWired = false;
function wedCmp(a, b){
  const k = wedSort.key, dir = wedSort.dir;
  if(k === 'datum'){ const av=a.datum||'', bv=b.datum||''; return (av<bv?-1:av>bv?1:0)*dir; }
  if(k === 'uitslag'){
    const an=wedEindNum(a.uitslag), bn=wedEindNum(b.uitslag);
    if(an!==null && bn!==null){ if(an!==bn) return (an-bn)*dir; }
    else if(an!==null) return -1;            // numerieke uitslag vóór tekst/leeg
    else if(bn!==null) return 1;
    else { const c=String(a.uitslag||'').localeCompare(String(b.uitslag||''),'nl'); if(c!==0) return c*dir; }
    return (a.datum||'') < (b.datum||'') ? 1 : -1;
  }
  const c = String(a[k]||'').localeCompare(String(b[k]||''),'nl');
  if(c!==0) return c*dir;
  return (a.datum||'') < (b.datum||'') ? 1 : -1;   // secundair: nieuwste eerst
}
function wedUpdateKoppen(){
  const t = $('#wed-tabel'); if(!t) return;
  t.querySelectorAll('th[data-k]').forEach(th=>{
    th.classList.remove('kol-sort');
    const oud = th.querySelector('.pijl'); if(oud) oud.remove();
    if(th.dataset.k === wedSort.key){
      th.classList.add('kol-sort');
      const s = document.createElement('span'); s.className='pijl'; s.textContent = wedSort.dir<0?'▼':'▲';
      th.insertBefore(s, th.firstChild);
    }
  });
}

async function laadWedstrijden(){
  try{
    const { data } = await supabase.from('wedstrijden').select('*').order('datum',{ascending:false, nullsFirst:false});
    wedstrijden = Array.isArray(data) ? data : [];
    await tekenBijlagen(wedstrijden.map(w => w.foto_url));
  }catch(e){ wedstrijden = []; }
  renderWedstrijden();
}

// Ploeg met positie per naam: B = bevelvoerder, C = chauffeur/pompbediener, 1–6 = nummer 1 t/m 6.
// Lege posities vallen weg, maar elke naam houdt zijn eigen positie (dus geen verschuiving).
const WED_POS = ['B','C','1','2','3','4','5','6'];
const WED_POS_NAAM = ['Bevelvoerder','Chauffeur/pompbediener','Nummer 1','Nummer 2','Nummer 3','Nummer 4','Nummer 5','Nummer 6'];
function wedPloegItems(w){
  const pl = Array.isArray(w.ploeg) ? w.ploeg : [];
  return pl.map((naam, i) => naam ? { pos: WED_POS[i] || String(i-1), rol: WED_POS_NAAM[i] || ('Positie '+(i+1)), naam: String(naam) } : null).filter(Boolean);
}
function renderWedstrijden(){
  const data = wedstrijden;
  const sel = $('#wed-jaar'); const body = $('#wed-body');
  if(!body) return;
  const magBeheer = (rolHuidig === 'beheerder') || magWedstrijd;
  const tv = $('#wed-toevoegen');
  if(tv){ tv.hidden = !magBeheer; if(!tv._wired){ tv.onclick = () => openWedForm(null); tv._wired = true; } }

  const jaren = [...new Set(data.map(w => (w.datum||'').slice(0,4)).filter(Boolean))].sort().reverse();
  const eersten = data.filter(w => String(w.uitslag)==='1').length;
  const tweede  = data.filter(w => String(w.uitslag)==='2').length;
  const derde   = data.filter(w => String(w.uitslag)==='3').length;
  const finales   = data.filter(w => String(w.soort||'').trim().toLowerCase()==='landelijk').length;
  const landelijk = data.filter(w => String(w.soort||'').trim().toLowerCase()==='landelijk' && String(w.uitslag)==='1').length;
  // Gemiddeld per jaar: over de jaren waarin het archief wedstrijden bevat. Percentages t.o.v. alle wedstrijden.
  const gemPerJaar = jaren.length ? Math.round(data.length / jaren.length) : '–';
  const pctW = n => data.length ? Math.round(n / data.length * 100) + '%' : '';
  const kpi = $('#wed-kpis');
  if(kpi){
    kpi.innerHTML = [
      ['Wedstrijden', data.length, 'in het archief'],
      ['Gem. per jaar', gemPerJaar, jaren.length ? `${jaren[jaren.length-1]}–${jaren[0]}` : '–', 'jaren'],
      ['1e plaatsen', eersten, 'gewonnen', 'p1', pctW(eersten)],
      ['2e plaatsen', tweede, 'zilver', 'p2', pctW(tweede)],
      ['3e plaatsen', derde, 'brons', 'p3', pctW(derde)],
      ['Finales', finales, 'landelijk', 'finales'],
      ['Landskampioen', landelijk, 'titels', 'titels'],
    ].map(k=>`<div class="kaart kpi${k[3]?' kpi-klik':''}"${k[3]?` data-info="${k[3]}" role="button" tabindex="0"`:''}><div class="label">${esc(k[0])}</div><div class="waarde">${k[1]}${k[4]?`<span class="wed-pct">${k[4]}</span>`:''}</div><div class="sub">${esc(String(k[2]))}${k[3]?' <span class="kpi-meer">details ›</span>':''}</div></div>`).join('');
    kpi.querySelectorAll('[data-info]').forEach(el => {
      el.onclick = () => openWedInfo(el.dataset.info);
      el.onkeydown = e => { if(e.key==='Enter'||e.key===' '){ e.preventDefault(); openWedInfo(el.dataset.info); } };
    });
  }
  // Aantallen per soort wedstrijd (balkjes, grootste eerst)
  const ws = $('#wed-soorten');
  if(ws){
    const tel = {};
    data.forEach(w => { const k = String(w.soort||'').trim() || 'Onbekend'; tel[k] = (tel[k]||0) + 1; });
    const rij = Object.entries(tel).sort((a,b)=>b[1]-a[1]);
    const mx = Math.max(1, ...rij.map(r=>r[1]));
    ws.innerHTML = `<div class="sw-kop"><h3>Per soort wedstrijd</h3><span class="sw-tot">${data.length} totaal</span></div><div class="sw-lijst">` +
      rij.map(([k,n]) => `<div class="sw-rij"><span class="sw-nm">${esc(k)}</span><span class="sw-balk"><i style="width:${(n/mx*100).toFixed(1)}%"></i></span><span class="sw-n">${n}<small>${data.length?Math.round(n/data.length*100):0}%</small></span></div>`).join('') + '</div>';
    ws.hidden = !rij.length;
  }
  const bron = $('#wed-bron'); if(bron) bron.textContent = jaren.length ? `archief ${jaren[jaren.length-1]}–${jaren[0]}` : '';

  // --- Top 3 spelers + meest ingevulde rol ---
  const ROL_LBL = ['Bevelvoerder','Chauffeur/pompbediener','Nummer 1','Nummer 2','Nummer 3','Nummer 4','Nummer 5','Nummer 6'];
  const spelers = {};
  data.forEach(w => {
    const pl = Array.isArray(w.ploeg) ? w.ploeg : [];
    pl.forEach((naam, idx) => {
      const key = naam ? String(naam).trim() : '';
      if(!key) return;
      const s = spelers[key] || (spelers[key] = { count:0, rollen:{} });
      s.count++;
      s.rollen[idx] = (s.rollen[idx]||0) + 1;
    });
  });
  const topSpelers = Object.entries(spelers)
    .sort((a,b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0,3);
  const maakLijst = arr => arr.map((row,i)=>`<li><span class="tr">${i+1}</span><span class="tn">${esc(row[0])}</span><span class="tv">${row[1]}</span></li>`).join('');
  const tops = $('#wed-tops');
  const topsVb = $('#wed-tops-vb');
  // Kaart 3: meest gespeelde klasse, van hoog naar laag (los van de ploegindeling).
  const klassen = {};
  data.forEach(w => {
    const k = String(w.klasse||'').trim(); const key = k ? k.toLowerCase() : '';
    const e = klassen[key] || (klassen[key] = { n:0, spelling:{} });
    e.n++; if(k) e.spelling[k] = (e.spelling[k]||0) + 1;
  });
  const klasseRijen = Object.entries(klassen).map(([key,e]) => ({
    label: key ? Object.entries(e.spelling).sort((a,b)=>b[1]-a[1])[0][0] : 'Geen klasse ingevuld', n: e.n, leeg: !key }))
    .sort((a,b)=> (a.leeg-b.leeg) || b.n-a.n || a.label.localeCompare(b.label,'nl'));
  const kaartKlasse = klasseRijen.length
    ? `<div class="kaart wed-top"><div class="label">Meest gespeelde klasse</div><ol class="wed-toplijst">${klasseRijen.map((r,i)=>`<li${r.leeg?' class="wed-klasse-leeg"':''}><span class="tr">${r.leeg?'–':i+1}</span><span class="tn">${esc(r.label)}</span><span class="tv">${r.n}×</span></li>`).join('')}</ol></div>`
    : '';
  if(tops){
    if(!topSpelers.length){ tops.innerHTML = kaartKlasse; if(topsVb) topsVb.hidden = true; }
    else {
      // Kaart 1: meeste wedstrijden totaal
      const meer = `<div class="wed-top-meer"><span class="kpi-meer">iedereen ›</span></div>`;
      const klik = k => ` wed-top-klik" data-stat="${k}" role="button" tabindex="0`;
      const kaart1 = `<div class="kaart wed-top${klik('spelers')}"><div class="label">Meeste wedstrijden gespeeld</div><ol class="wed-toplijst">${maakLijst(topSpelers.map(s=>[s[0], s[1].count]))}</ol>${meer}</div>`;
      // Kaart 2: top 3 persoon+rol-combinaties (vaakst dezelfde rol gespeeld)
      const combos = [];
      for(const [naam, s] of Object.entries(spelers)){
        for(const idx in s.rollen){ combos.push([naam, +idx, s.rollen[idx]]); }
      }
      combos.sort((a,b)=> b[2]-a[2] || a[0].localeCompare(b[0]));
      const lijstCombo = combos.slice(0,3).map((c,i)=>`<li><span class="tr">${i+1}</span><span class="tn">${esc(c[0])}</span><span class="tv">${esc(ROL_LBL[c[1]]||('Positie '+c[1]))} <small>(${c[2]}×)</small></span></li>`).join('');
      const kaart2 = `<div class="kaart wed-top${klik('rollen')}"><div class="label">Vaakst in dezelfde rol</div><ol class="wed-toplijst">${lijstCombo}</ol>${meer}</div>`;
      tops.innerHTML = kaart1 + kaart2 + kaartKlasse;
      tops.querySelectorAll('[data-stat]').forEach(el => {
        el.onclick = () => openWedStats(el.dataset.stat);
        el.onkeydown = e => { if(e.key==='Enter'||e.key===' '){ e.preventDefault(); openWedStats(el.dataset.stat); } };
      });
      if(topsVb) topsVb.hidden = false;
    }
  }

  if(sel){
    const cur = sel.value;
    sel.innerHTML = '<option value="">Alle jaren</option>' + jaren.map(j=>`<option value="${j}">${j}</option>`).join('');
    if(jaren.includes(cur)) sel.value = cur;
    if(!sel._wired){ sel.onchange = () => renderWedstrijden(); sel._wired = true; }
  }
  if(!wedKoppenWired){
    const thead = $('#wed-tabel') && $('#wed-tabel').querySelector('thead');
    if(thead){
      thead.addEventListener('click', e => {
        const th = e.target.closest('th[data-k]'); if(!th) return;
        const k = th.dataset.k;
        if(wedSort.key === k) wedSort.dir = -wedSort.dir;
        else { wedSort.key = k; wedSort.dir = (k==='datum') ? -1 : 1; }
        renderWedstrijden();
      });
      wedKoppenWired = true;
    }
  }
  wedUpdateKoppen();

  const jaar = sel ? sel.value : '';
  const lijst = (jaar ? data.filter(w => (w.datum||'').slice(0,4)===jaar) : data.slice()).sort(wedCmp);
  const aant = $('#wed-aantal'); if(aant) aant.textContent = `${lijst.length} wedstrijd${lijst.length===1?'':'en'}`;
  if(!lijst.length){ body.innerHTML = `<tr><td colspan="7" style="color:var(--slate)">Nog geen wedstrijden.</td></tr>`; return; }
  body.innerHTML = lijst.map(w => {
    const dt = w.datum ? new Date(w.datum).toLocaleDateString('nl-NL',{day:'numeric',month:'short',year:'numeric'}) : '';
    const n = wedEindNum(w.uitslag); const med = wedMedaille(n);
    const uitslag = (w.uitslag===null || w.uitslag===undefined || w.uitslag==='') ? '–'
      : (n!==null ? `${med?med+' ':''}${n}e` : esc(String(w.uitslag)));
    const pl = Array.isArray(w.ploeg) ? w.ploeg.filter(Boolean) : [];
    // Compact: ploeg als één doorlopende regel, met per naam de positie (B, C, 1, 2 …).
    const pi = wedPloegItems(w);
    const ploeg = pi.length ? `<span class="wed-ploegtekst">${pi.map(x=>`<span class="wed-p" title="${esc(x.rol)}"><span class="wed-pos">${esc(x.pos)}</span>${esc(x.naam)}</span>`).join('<span class="sc"> · </span>')}</span>` : '<span class="dim">–</span>';
    const acties = magBeheer ? `<button class="icoon wed-edit" data-wedit="${w.id}" title="Bewerken" aria-label="Bewerken">✎</button>` : '';
    const kampioen = String(w.soort||'').trim().toLowerCase()==='landelijk' && String(w.uitslag)==='1';
    return `<tr class="${kampioen?'wed-kampioen':''}" title="${kampioen?'Landskampioen':''}">
      <td class="wd-datum">${kampioen?'🏆 ':''}${esc(dt)}</td>
      <td class="wd-plaats">${esc(w.plaats||'')}${w.foto_url?` <button type="button" class="wed-foto-knop" data-beeld="${esc(bijlage(w.foto_url))}" title="Ploegfoto bekijken" aria-label="Ploegfoto bekijken">📷</button>`:''}</td>
      <td class="wd-klasse">${esc(w.klasse||'')}</td>
      <td class="wd-soort">${esc(w.soort||'')}</td>
      <td class="r wd-uitslag">${uitslag}</td>
      <td class="wd-ploeg">${ploeg}</td>
      <td class="r wd-act">${acties}</td>
    </tr>`;
  }).join('');
  body.querySelectorAll('[data-wedit]').forEach(b => b.onclick = () => openWedForm(Number(b.dataset.wedit)));
  body.querySelectorAll('.wed-foto-knop').forEach(b => b.onclick = () => toonBeeld(b.dataset.beeld));
}

/* --- Wedstrijd toevoegen/bewerken (beheerder, schrijft direct via RLS) --- */
function vulWedDatalists(){
  const namen = new Set();
  for(const w of wedstrijden){ if(Array.isArray(w.ploeg)) for(const nm of w.ploeg){ if(nm) namen.add(String(nm)); } }
  for(const l of leden){ const nm = ledNaam(l); if(nm) namen.add(nm); }
  const dl = $('#wm-leden'); if(dl) dl.innerHTML = [...namen].sort((a,b)=>a.localeCompare(b)).map(nm=>`<option value="${esc(nm)}">`).join('');
  const kl = [...new Set(wedstrijden.map(w=>w.klasse).filter(Boolean))].sort();
  const so = [...new Set(wedstrijden.map(w=>w.soort).filter(Boolean))].sort();
  const dk = $('#wm-klasse-opts'); if(dk) dk.innerHTML = kl.map(v=>`<option value="${esc(v)}">`).join('');
  const ds = $('#wm-soort-opts'); if(ds) ds.innerHTML = so.map(v=>`<option value="${esc(v)}">`).join('');
}
function openWedForm(id){
  const w = id ? wedstrijden.find(x => x.id===id) : null;
  $('#wm-id').value = w ? w.id : '';
  $('#wm-titel').textContent = w ? 'Wedstrijd bewerken' : 'Wedstrijd toevoegen';
  $('#wm-datum').value   = w && w.datum ? String(w.datum).slice(0,10) : '';
  $('#wm-plaats').value  = w ? (w.plaats||'') : '';
  $('#wm-klasse').value  = w ? (w.klasse||'') : '';
  $('#wm-soort').value   = w ? (w.soort||'') : '';
  $('#wm-uitslag').value = w ? (w.uitslag||'') : '';
  const pl = (w && Array.isArray(w.ploeg)) ? w.ploeg : [];
  for(let i=0;i<8;i++){ $('#wm-p'+i).value = pl[i] || ''; }
  // Ploegfoto: alleen tonen als de database het veld foto_url al kent.
  wedFotoUrl = w ? (w.foto_url || null) : null; wedFotoNieuw = null;
  const fb = $('#wm-foto-blok'); if(fb) fb.hidden = !wedFotoOndersteund();
  const ff = $('#wm-foto-file'); if(ff) ff.value = '';
  toonWedFoto();
  vulWedDatalists();
  $('#wm-verwijder').hidden = !w;
  melding('#wm-melding','');
  $('#overlay-wed').hidden = false;
  focusAlsMuis('#wm-datum');
}
function sluitWedForm(){ $('#overlay-wed').hidden = true; }
// --- Ploegfoto bij een wedstrijd: verkleind (max 1600 px) opgeslagen in Storage, link in wedstrijden.foto_url ---
let wedFotoUrl = null, wedFotoNieuw = null;   // huidige link / nieuw gekozen foto (data-URL, nog niet geüpload)
function wedFotoOndersteund(){ return wedstrijden.some(w => Object.prototype.hasOwnProperty.call(w, 'foto_url')); }
function toonWedFoto(){
  const src = wedFotoNieuw || bijlage(wedFotoUrl), vb = $('#wm-foto-voorbeeld'), img = $('#wm-foto-img');
  if(vb) vb.hidden = !src;
  if(img){ if(src) img.src = src; else img.removeAttribute('src'); }
  const weg = $('#wm-foto-weg'); if(weg) weg.hidden = !src;
  const kies = $('#wm-foto-kies'); if(kies) kies.textContent = src ? '📷 Andere foto' : '📷 Foto kiezen';
}
bind('#wm-foto-kies','click', () => $('#wm-foto-file').click());
bind('#wm-foto-voorbeeld','click', () => { const src = wedFotoNieuw || bijlage(wedFotoUrl); if(src) toonBeeld(src); });
bind('#wm-foto-weg','click', () => { wedFotoNieuw = null; wedFotoUrl = null; const f = $('#wm-foto-file'); if(f) f.value = ''; toonWedFoto(); });
bind('#wm-foto-file','change', async e => {
  const f = e.target.files && e.target.files[0]; if(!f) return;
  try{ melding('#wm-melding','Foto verwerken…'); wedFotoNieuw = await verkleinAfbeelding(f, 1600, 0.82); toonWedFoto(); melding('#wm-melding',''); }
  catch(err){ melding('#wm-melding','Kon de foto niet verwerken.','fout'); }
});
async function uploadWedFoto(dataUrl){
  const blob = await (await fetch(dataUrl)).blob();
  const pad = `wedstrijden/${Date.now()}-${Math.random().toString(36).slice(2,8)}.jpg`;
  const { error } = await supabase.storage.from('bijlagen').upload(pad, blob, { contentType:'image/jpeg', upsert:false });
  if(error) throw error;
  const pub = supabase.storage.from('bijlagen').getPublicUrl(pad).data.publicUrl;
  await tekenBijlagen([pub]);
  return pub;
}
bind('#wm-annuleer','click', sluitWedForm);
bind('#overlay-wed','click', e => { if(e.target === $('#overlay-wed')) sluitWedForm(); });

/* --- KPI-info: landelijke finales / titels --- */
// Detail achter KPI 'Gem. per jaar': staafjes per jaar + lijst per jaar (nieuwste boven) met podiumplekken.
const WED_CORONA = new Set([2020, 2021]);   // coronajaren: (vrijwel) geen wedstrijden georganiseerd
function openWedJaren(){
  const perJ = {};
  wedstrijden.forEach(w => { const j = (w.datum||'').slice(0,4); if(!j) return; const r = perJ[j] || (perJ[j] = { n:0, p1:0, p2:0, p3:0 }); r.n++; const u = String(w.uitslag); if(u==='1') r.p1++; else if(u==='2') r.p2++; else if(u==='3') r.p3++; });
  const js = Object.keys(perJ).map(Number).sort((a,b)=>a-b);
  if(!js.length) return;
  const van = js[0], tot = js[js.length-1], mx = Math.max(...js.map(j=>perJ[j].n));
  const beste = js.slice().sort((a,b)=> perJ[b].n-perJ[a].n || b-a)[0];
  let bars = '';
  for(let j = van; j <= tot; j++){
    const n = perJ[j] ? perJ[j].n : 0, lab = (j%5===0 || (j===van && j%5<4) || (j===tot && j%5>1));
    const cor = WED_CORONA.has(j);
    bars += `<div class="wj-k${cor?' corona':''}" title="${j}: ${n} wedstrijd${n===1?'':'en'}${cor?' — coronajaar, (vrijwel) geen wedstrijden georganiseerd':''}"><span class="wj-n">${n||''}</span><span class="wj-b" style="height:${n ? `max(3px, calc((100% - 30px) * ${(n/mx).toFixed(3)}))` : '0'}"></span><span class="wj-j">${lab ? "'"+String(j).slice(2) : ''}</span></div>`;
  }
  // Coronajaren zonder wedstrijden toch als regel tonen, zodat het gat verklaard is.
  const lijstJ = [...new Set([...js, ...[...WED_CORONA].filter(j => j>=van && j<=tot)])].sort((a,b)=>b-a);
  const rijen = lijstJ.map(j => { if(!perJ[j]) return `<div class="wj-rij wj-cor"><span class="wj-jaar">${j}</span><span class="wj-aant">Geen wedstrijden</span><span class="wj-pod wj-cortag">corona</span></div>`; const r = perJ[j]; const pod = [r.p1?`🥇${r.p1}`:'', r.p2?`🥈${r.p2}`:'', r.p3?`🥉${r.p3}`:''].filter(Boolean).join(' ');
    return `<div class="wj-rij"><span class="wj-jaar">${j}</span><span class="wj-aant">${r.n} wedstrijd${r.n===1?'':'en'}</span><span class="wj-pod">${WED_CORONA.has(j)?'<span class="wj-cortag">corona</span> ':''}${pod}</span></div>`; }).join('');
  $('#wi-titel').textContent = 'Wedstrijden per jaar';
  $('#wi-sub').textContent = `Gemiddeld ${Math.round(wedstrijden.length/js.length)} per jaar over ${js.length} jaar (${van}–${tot}). Meeste: ${perJ[beste].n} in ${beste}.`;
  $('#wi-body').innerHTML = `<div class="wj-graf">${bars}</div><div class="wj-leg"><span class="wj-legblok"></span>Coronajaren 2020–2021: (vrijwel) geen wedstrijden georganiseerd</div><div class="wj-lijst">${rijen}</div>`;
  $('#overlay-wedinfo').hidden = false;
}
function openWedInfo(key){
  if(key === 'jaren'){ openWedJaren(); return; }
  const isLand = w => String(w.soort||'').trim().toLowerCase()==='landelijk';
  const finales = wedstrijden.filter(isLand);
  const titels = finales.filter(w => String(w.uitslag)==='1');
  const plek = { p1:'1', p2:'2', p3:'3' }[key];
  const lijst = (plek ? wedstrijden.filter(w => String(w.uitslag)===plek) : key === 'titels' ? titels : finales)
    .slice().sort((a,b)=> (b.datum||'').localeCompare(a.datum||''));
  if(plek){
    const med = { '1':'🥇', '2':'🥈', '3':'🥉' }[plek];
    $('#wi-titel').textContent = `${med} ${plek}e plaatsen`;
    // Verdeling naar klasse, meest voorkomend eerst (bijv. "4× Brand · 2× 112").
    const pk = {}; lijst.forEach(w => { const k = String(w.klasse||'').trim(); if(k) pk[k] = (pk[k]||0) + 1; });
    const verdeling = Object.entries(pk).sort((a,b)=> b[1]-a[1] || a[0].localeCompare(b[0],'nl')).map(([k,n])=>`${n}× ${k}`).join(' · ');
    $('#wi-sub').textContent = `${lijst.length}× als ${plek}e geëindigd${verdeling ? ' — '+verdeling : ''}. Nieuwste bovenaan:`;
  } else {
    const isTitel = key === 'titels';
    $('#wi-titel').textContent = isTitel ? 'Landskampioen' : 'Landelijke finale';
    $('#wi-sub').textContent = isTitel
      ? `${titels.length}× landelijke titel gewonnen — de keren dat we de landelijke finale als eerste afsloten.`
      : `${finales.length}× gespeeld, waarvan ${titels.length}× gewonnen. Alle deelnames aan de landelijke finale:`;
  }
  const body = $('#wi-body');
  if(body){
    body.innerHTML = lijst.length ? lijst.map(w => {
      const jaar = (w.datum||'').slice(0,4);
      const n = wedEindNum(w.uitslag); const med = wedMedaille(n);
      const uit = (w.uitslag==null || w.uitslag==='') ? '–' : (n!==null ? `${med?med+' ':''}${n}e` : esc(String(w.uitslag)));
      const kamp = isLand(w) && String(w.uitslag)==='1';
      const pi = wedPloegItems(w);
      const ploeg = pi.length ? `<div class="wi-ploeg">${pi.map(x=>`<span class="wed-naam" title="${esc(x.rol)}"><span class="wed-pos">${esc(x.pos)}</span>${esc(x.naam)}</span>`).join('')}</div>` : '';
      const klasse = w.klasse ? `<span class="wi-klasse">${esc(w.klasse)}</span>` : '';
      const foto = w.foto_url ? `<button type="button" class="wi-foto" data-beeld="${esc(bijlage(w.foto_url))}" title="Ploegfoto vergroten"><img src="${esc(bijlage(w.foto_url))}" alt="Ploegfoto" loading="lazy"></button>` : '';
      return `<div class="wi-rij${kamp?' wed-kampioen':''}"><div class="wi-kop"><span class="wi-jaar">${esc(jaar)}</span><span class="wi-plaats">${kamp?'🏆 ':''}${esc(w.plaats||'')}</span>${klasse}<span class="wi-uit">${uit}</span></div>${ploeg}${foto}</div>`;
    }).join('') : '<p class="sub">Nog geen wedstrijden.</p>';
    body.querySelectorAll('.wi-foto').forEach(b => b.onclick = () => toonBeeld(b.dataset.beeld));
  }
  $('#overlay-wedinfo').hidden = false;
}
// --- Detail: statistiek per persoon / per rol (achter de top-3-kaarten) ---
const WED_ROLLEN = ['Bevelvoerder','Chauffeur/pompbediener','Nummer 1','Nummer 2','Nummer 3','Nummer 4','Nummer 5','Nummer 6'];
function wedSpelerStats(){
  const sp = {};
  for(const w of wedstrijden){
    const pl = Array.isArray(w.ploeg) ? w.ploeg : [];
    const n = wedEindNum(w.uitslag), jaar = (w.datum||'').slice(0,4);
    const titel = String(w.soort||'').trim().toLowerCase()==='landelijk' && String(w.uitslag)==='1';
    pl.forEach((naam, idx) => {
      const key = naam ? String(naam).trim() : ''; if(!key) return;
      const s = sp[key] || (sp[key] = { naam:key, count:0, rollen:{}, jaren:new Set(), podium:{1:0,2:0,3:0}, titels:0 });
      s.count++; s.rollen[idx] = (s.rollen[idx]||0) + 1;
      if(jaar) s.jaren.add(jaar);
      if(n===1||n===2||n===3) s.podium[n]++;
      if(titel) s.titels++;
    });
  }
  return Object.values(sp);
}
// Gedeelde plaatsen bij gelijke stand: 1, 2, 2, 4 …
function wedRang(arr, waarde){ let vorige=null, r=0; return arr.map((x,i)=>{ const v=waarde(x); if(v!==vorige){ r=i+1; vorige=v; } return r; }); }
// Is deze naam (uit de ploeglijst) de ingelogde gebruiker? Volledige naam, of voornaam als die uniek is.
function wedIsIk(naam, alleNamen){
  const ik = String(mijnNaam||'').trim().toLowerCase(), nm = String(naam||'').trim().toLowerCase();
  if(!ik || !nm) return false;
  if(nm === ik) return true;
  if(alleNamen.some(x => String(x).trim().toLowerCase() === ik)) return false;   // volledige naam komt al voor
  const voor = ik.split(/\s+/)[0];
  return nm === voor && alleNamen.filter(x => String(x).trim().toLowerCase() === voor).length === 1;
}
function openWedStats(type){
  const stats = wedSpelerStats();
  const alleNamen = stats.map(s => s.naam);
  const ikTag = nm => wedIsIk(nm, alleNamen) ? ' <span class="ws-ik">jij</span>' : '';
  const body = $('#wi-body'); if(!body) return;
  const zoek = `<input type="search" class="ws-zoek" id="ws-zoek" placeholder="Zoek een naam" autocomplete="off">`;
  if(type === 'spelers'){
    const lijst = stats.slice().sort((a,b)=> b.count-a.count || a.naam.localeCompare(b.naam,'nl'));
    const rang = wedRang(lijst, s => s.count);
    $('#wi-titel').textContent = 'Wedstrijden per persoon';
    $('#wi-sub').textContent = `${lijst.length} personen, op aantal wedstrijden. Tik op een naam voor de eigen statistiek.`;
    body.innerHTML = zoek + lijst.map((s,i) => {
      const jr = [...s.jaren].sort(); const periode = jr.length ? (jr[0]===jr[jr.length-1] ? jr[0] : `${jr[0]}–${jr[jr.length-1]}`) : '';
      const pod = [[1,'🥇'],[2,'🥈'],[3,'🥉']].filter(([k])=>s.podium[k]).map(([k,m])=>`${m} ${s.podium[k]}×`).join(' · ');
      const rollen = Object.entries(s.rollen).sort((a,b)=> b[1]-a[1] || a[0]-b[0]);
      const max = Math.max(1, ...rollen.map(r=>r[1]));
      const ik = wedIsIk(s.naam, alleNamen);
      return `<details class="ws-rij${ik?' ws-mij':''}" data-naam="${esc(s.naam.toLowerCase())}"${ik?' open':''}>
        <summary><span class="tr">${rang[i]}</span><span class="tn">${esc(s.naam)}${ikTag(s.naam)}</span><span class="tv">${s.count} ${s.count===1?'wedstrijd':'wedstrijden'}</span></summary>
        <div class="ws-detail">
          <div class="ws-feiten">${periode?`<span>Actief ${esc(periode)}</span>`:''}${pod?`<span>${pod}</span>`:'<span>Nog geen podiumplaats</span>'}${s.titels?`<span>🏆 ${s.titels}× landskampioen</span>`:''}</div>
          <div class="ws-rollen">${rollen.map(([idx,n])=>`<div class="ws-rol"><span class="ws-rol-nm">${esc(WED_ROLLEN[idx]||('Positie '+idx))}</span><span class="ws-balk"><i style="width:${Math.round(100*n/max)}%"></i></span><b>${n}×</b></div>`).join('')}</div>
        </div></details>`;
    }).join('');
  } else {
    $('#wi-titel').textContent = 'Per rol';
    $('#wi-sub').textContent = 'Wie stond het vaakst op welke plek in de ploeg, per rol.';
    body.innerHTML = zoek + WED_ROLLEN.map((rol, idx) => {
      const lijst = stats.filter(s => s.rollen[idx]).sort((a,b)=> b.rollen[idx]-a.rollen[idx] || a.naam.localeCompare(b.naam,'nl'));
      if(!lijst.length) return '';
      const rang = wedRang(lijst, s => s.rollen[idx]);
      return `<section class="ws-sectie"><h4>${esc(rol)}</h4><ol class="wed-toplijst">${lijst.map((s,i)=>`<li class="ws-r${wedIsIk(s.naam,alleNamen)?' ws-mij':''}" data-naam="${esc(s.naam.toLowerCase())}"><span class="tr">${rang[i]}</span><span class="tn">${esc(s.naam)}${ikTag(s.naam)}</span><span class="tv">${s.rollen[idx]}×</span></li>`).join('')}</ol></section>`;
    }).join('');
  }
  const z = $('#ws-zoek');
  if(z) z.oninput = () => {
    const q = z.value.trim().toLowerCase();
    body.querySelectorAll('[data-naam]').forEach(el => { el.hidden = !!q && !el.dataset.naam.includes(q); });
    body.querySelectorAll('.ws-sectie').forEach(sec => { sec.hidden = ![...sec.querySelectorAll('[data-naam]')].some(el => !el.hidden); });
  };
  $('#overlay-wedinfo').hidden = false;
  body.scrollTop = 0;
  const mij = type === 'spelers' && body.querySelector('.ws-mij');
  // Alleen de lijst zelf scrollen (niet het venster), zodat de titel in beeld blijft.
  if(mij) setTimeout(() => { body.scrollTop += mij.getBoundingClientRect().top - body.getBoundingClientRect().top - 56; }, 30);
}
function sluitWedInfo(){ $('#overlay-wedinfo').hidden = true; }
bind('#wi-sluit','click', sluitWedInfo);
bind('#overlay-wedinfo','click', e => { if(e.target === $('#overlay-wedinfo')) sluitWedInfo(); });

bind('#f-wed','submit', async e => {
  e.preventDefault();
  const ploeg = [0,1,2,3,4,5,6,7].map(i => { const v=$('#wm-p'+i).value.trim(); return v || null; });
  while(ploeg.length && ploeg[ploeg.length-1] == null) ploeg.pop();
  const rij = {
    datum:   $('#wm-datum').value || null,
    plaats:  $('#wm-plaats').value.trim() || null,
    klasse:  $('#wm-klasse').value.trim() || null,
    soort:   $('#wm-soort').value.trim() || null,
    uitslag: $('#wm-uitslag').value.trim() || null,
    ploeg, bijgewerkt_op: new Date().toISOString(),
  };
  const id = $('#wm-id').value;
  $('#wm-opslaan').disabled = true; melding('#wm-melding','Opslaan…');
  if(wedFotoOndersteund()){
    try{
      if(wedFotoNieuw){ melding('#wm-melding','Foto uploaden…'); rij.foto_url = await uploadWedFoto(wedFotoNieuw); }
      else rij.foto_url = wedFotoUrl;
    }catch(err){ $('#wm-opslaan').disabled = false; melding('#wm-melding','Foto uploaden mislukt: '+(err.message||err),'fout'); return; }
  }
  let error;
  if(id){ ({ error } = await supabase.from('wedstrijden').update(rij).eq('id', Number(id))); }
  else  { ({ error } = await supabase.from('wedstrijden').insert(rij)); }
  $('#wm-opslaan').disabled = false;
  if(error){ melding('#wm-melding', vertaalFout(error.message), 'fout'); return; }
  sluitWedForm();
  await laadWedstrijden();
});
bind('#wm-verwijder','click', async () => {
  const id = $('#wm-id').value; if(!id) return;
  const w = wedstrijden.find(x => x.id===Number(id));
  if(!confirm('Deze wedstrijd definitief verwijderen'+(w&&w.plaats?` (${w.plaats})`:'')+'?')) return;
  const { error } = await supabase.from('wedstrijden').delete().eq('id', Number(id));
  if(error){ melding('#wm-melding', vertaalFout(error.message), 'fout'); return; }
  sluitWedForm(); await laadWedstrijden();
});

function updateBadge(){
  const n = mededelingen.filter(m => zichtbaarVoorMij(m) && !gelezenSet.has(m.id)).length;
  const b = $('#nieuws-badge'); if(!b) return;
  b.textContent = n > 9 ? '9+' : String(n);
  b.hidden = n === 0;
}

async function markeerNieuwsGelezen(){
  const teLezen = mededelingen.filter(m => zichtbaarVoorMij(m) && !gelezenSet.has(m.id));
  if(!teLezen.length) return;
  teLezen.forEach(m => gelezenSet.add(m.id));
  updateBadge(); renderNieuws();
  try{
    const rijen = teLezen.map(m => ({ mededeling_id: m.id, user_id: mijnUserId }));
    await supabase.from('mededeling_gelezen').upsert(rijen, { onConflict: 'mededeling_id,user_id', ignoreDuplicates: true });
  }catch(e){}
}

/* --- Like (hartje): iedereen mag liken; eigen like via RLS --- */
async function toggleLike(id){
  if(!mijnUserId) return;
  const liked = likeMijn.has(id);
  if(liked){ likeMijn.delete(id); likeCount[id] = Math.max(0, (likeCount[id]||1) - 1); }
  else { likeMijn.add(id); likeCount[id] = (likeCount[id]||0) + 1; }
  renderNieuws();
  try{
    if(liked) await supabase.from('mededeling_like').delete().eq('mededeling_id', id).eq('user_id', mijnUserId);
    else await supabase.from('mededeling_like').insert({ mededeling_id: id, user_id: mijnUserId });
  }catch(e){ await laadNieuws(); }
}

/* --- Afbeelding in de composer: client-side verkleinen naar een data-URL --- */
function verkleinAfbeelding(file, maxZijde, kwal){
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let w = img.width, h = img.height;
      const s = Math.min(1, maxZijde / Math.max(w, h));
      w = Math.round(w * s); h = Math.round(h * s);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL('image/jpeg', kwal));
    };
    img.onerror = reject;
    const fr = new FileReader();
    fr.onload = () => { img.src = fr.result; };
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}
function toonAfbPreview(){
  const pv = $('#med-afb-preview'); if(!pv) return;
  const img = $('#med-afb-img'), pdf = $('#med-afb-pdf');
  if(afbChosen){
    pv.hidden = false;
    if(afbType === 'pdf'){ if(img){ img.hidden = true; img.removeAttribute('src'); } if(pdf){ pdf.hidden = false; pdf.textContent = '📄 ' + (afbNaam || 'PDF'); } }
    else { if(pdf){ pdf.hidden = true; pdf.textContent = ''; } if(img){ img.hidden = false; img.src = bijlage(afbChosen) || afbChosen; } }
  } else { pv.hidden = true; if(img) img.removeAttribute('src'); if(pdf){ pdf.hidden = true; pdf.textContent = ''; } }
}
bind('#med-afb-kies', 'click', () => $('#med-afb-file').click());
bind('#med-afb-weg', 'click', () => { afbChosen = null; afbType = null; afbNaam = null; const f = $('#med-afb-file'); if(f) f.value = ''; toonAfbPreview(); });
bind('#med-afb-file', 'change', async e => {
  const f = e.target.files && e.target.files[0]; if(!f) return;
  const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  try{
    if(isPdf){
      if(f.size > 10*1024*1024){ melding('#med-status','Pdf is te groot (max 10 MB).','fout'); return; }
      melding('#med-status', 'Pdf uploaden…');
      const pad = `nieuws/${Date.now()}-${f.name.replace(/[^\w.\-]+/g,'_')}`;
      const { error: upErr } = await supabase.storage.from('bijlagen').upload(pad, f, { contentType:'application/pdf', upsert:false });
      if(upErr){ melding('#med-status','Pdf uploaden mislukt: '+upErr.message,'fout'); return; }
      afbChosen = supabase.storage.from('bijlagen').getPublicUrl(pad).data.publicUrl;
      await tekenBijlagen([afbChosen]);
      afbType = 'pdf'; afbNaam = f.name;
    } else {
      melding('#med-status', 'Afbeelding verwerken…');
      afbChosen = await verkleinAfbeelding(f, 1000, 0.8); afbType = 'image'; afbNaam = f.name;
    }
    toonAfbPreview(); melding('#med-status','');
  } catch(err){ melding('#med-status', 'Kon de bijlage niet verwerken.', 'fout'); }
});

/* --- Beheer: bericht plaatsen / bewerken / verwijderen (in een pop-up) --- */
function resetMedForm(){
  $('#med-id').value = ''; $('#med-titel-in').value = ''; $('#med-inhoud').value = '';
  $('#med-belangrijk').checked = false; $('#med-gepind').checked = false;
  doelKeuze = new Set(['iedereen']); tekenDoelChips();
  afbChosen = null; afbType = null; afbNaam = null; const ff = $('#med-afb-file'); if(ff) ff.value = ''; toonAfbPreview();
  $('#med-opslaan').textContent = 'Plaatsen';
  melding('#med-status','');
}
if($('#med-doel')) resetMedForm();

function openMed(){
  resetMedForm();
  $('#med-titel').textContent = 'Bericht plaatsen';
  $('#overlay-nieuws').hidden = false;
  focusAlsMuis('#med-titel-in');
}
function sluitMed(){ $('#overlay-nieuws').hidden = true; }
bind('#nieuw-bericht', 'click', openMed);
bind('#med-annuleer', 'click', sluitMed);
bind('#overlay-nieuws', 'click', e => { if(e.target === $('#overlay-nieuws')) sluitMed(); });

function bewerkMed(id){
  const m = mededelingen.find(x => x.id === id); if(!m) return;
  resetMedForm();
  $('#med-titel').textContent = 'Bericht bewerken';
  $('#med-id').value = m.id;
  $('#med-titel-in').value = m.titel || '';
  $('#med-inhoud').value = m.inhoud || '';
  $('#med-belangrijk').checked = !!m.belangrijk;
  $('#med-gepind').checked = !!m.gepind;
  doelKeuze = new Set((m.doelgroep && m.doelgroep.length) ? m.doelgroep : ['iedereen']); tekenDoelChips();
  afbChosen = m.afbeelding_url || null; afbType = m.bijlage_type || (afbChosen ? 'image' : null); afbNaam = m.bijlage_naam || null; toonAfbPreview();
  $('#med-opslaan').textContent = 'Bijwerken';
  $('#overlay-nieuws').hidden = false;
  focusAlsMuis('#med-titel-in');
}

bind('#f-med', 'submit', async e => {
  e.preventDefault();
  const titel = $('#med-titel-in').value.trim(), inhoud = $('#med-inhoud').value.trim();
  if(!titel){ melding('#med-status','Titel is verplicht.', 'fout'); return; }
  if(!inhoud){ melding('#med-status','Bericht mag niet leeg zijn.', 'fout'); return; }
  const doelgroep = doelKeuze.size ? [...doelKeuze] : ['iedereen'];
  const mededeling = { id: $('#med-id').value || null, titel, inhoud, doelgroep,
    belangrijk: $('#med-belangrijk').checked, gepind: $('#med-gepind').checked,
    afbeelding_url: afbChosen || null, bijlage_type: afbChosen ? (afbType || 'image') : null, bijlage_naam: afbNaam || null };
  $('#med-opslaan').disabled = true; melding('#med-status','Opslaan…');
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'med_save', mededeling } });
  $('#med-opslaan').disabled = false;
  if(error || !data || !data.ok){ melding('#med-status', (data && data.error) || vertaalFout((error && error.message) || 'Opslaan mislukt.'), 'fout'); return; }
  sluitMed();
  await laadNieuws();
});

async function verwijderMed(id){
  if(!confirm('Dit bericht verwijderen?')) return;
  const { data, error } = await supabase.functions.invoke('ploeg_beheer', { body:{ action:'med_del', id } });
  if(error || !data || !data.ok){ melding('#med-status', (data && data.error) || vertaalFout((error && error.message) || 'Verwijderen mislukt.'), 'fout'); return; }
  await laadNieuws();
}

$$('#nieuws-filter button').forEach(b => b.onclick = () => {
  nieuwsFilter = b.dataset.f;
  $$('#nieuws-filter button').forEach(x => x.classList.toggle('aan', x === b));
  renderNieuws();
});

/* ============ Lichtkrant (publiek, volledig scherm, geen login) ============ */
(function(){
  const el = (id) => document.getElementById(id);
  const lk = el('lichtkrant'); if(!lk) return;
  let scope = 'nbl', timer = null, klokTimer = null;
  // Tijd altijd in Nederlandse tijd tonen, ook als de tv op een andere tijdzone staat (bijv. UTC).
  // klokCorrectie: verschil tussen de klok van het apparaat en de servertijd, voor een tv met een verkeerde klok.
  let klokCorrectie = 0;
  const NL_FMT = new Intl.DateTimeFormat('nl-NL', { timeZone:'Europe/Amsterdam', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' });
  function nlDelen(d){ const o = {}; for(const x of NL_FMT.formatToParts(d)) o[x.type] = x.value; if(o.hour === '24') o.hour = '00'; return o; }
  const FUNC = SUPABASE_URL + '/functions/v1/ploeg_beheer';
  const pad = (n) => String(n).padStart(2,'0');
  const lkEsc = (s) => { const d = document.createElement('div'); d.textContent = String(s); return d.innerHTML; };

  // Dienstfilter: kies welke diensten in beeld komen. Per scope verschilt wat beschikbaar is.
  const DIENST_META = { brandweer:{label:'Brandweer', icoon:'🚒'}, ambulance:{label:'Ambulance', icoon:'🚑'}, politie:{label:'Politie', icoon:'🚓'} };
  const dienstSel = { brandweer:true, ambulance:true, politie:true };
  let laatstePayload = null;
  function beschikbareDiensten(sc){ return sc==='zhz' ? ['brandweer','ambulance'] : sc==='rr' ? ['brandweer','ambulance','politie'] : []; }
  function clampDienst(){ const av = beschikbareDiensten(scope); if(av.length && !av.some(d=>dienstSel[d])) av.forEach(d=>{ dienstSel[d]=true; }); }
  function bouwDienstBalk(){
    const bar = el('lk-dienst'); if(!bar) return;
    const av = beschikbareDiensten(scope);
    if(av.length < 2){ bar.hidden = true; bar.innerHTML = ''; return; }      // nbl: enkel brandweer → geen filter
    bar.hidden = false;
    bar.innerHTML = av.map(d => `<button class="lk-dienstknop d-${d}${dienstSel[d]?' aan':''}" type="button" data-dienst="${d}" aria-pressed="${dienstSel[d]?'true':'false'}">${DIENST_META[d].icoon} ${DIENST_META[d].label}</button>`).join('');
    bar.querySelectorAll('.lk-dienstknop').forEach(b => b.onclick = () => toggleDienst(b.dataset.dienst));
  }
  function toggleDienst(d){
    const av = beschikbareDiensten(scope); if(!av.includes(d)) return;
    const aantalAan = av.filter(x=>dienstSel[x]).length;
    if(dienstSel[d] && aantalAan <= 1) return;         // minstens één dienst blijft aan
    dienstSel[d] = !dienstSel[d];
    const b = el('lk-dienst').querySelector(`[data-dienst="${d}"]`);
    if(b){ b.classList.toggle('aan', dienstSel[d]); b.setAttribute('aria-pressed', dienstSel[d]?'true':'false'); }
    herteken();
  }
  function kiesMelding(p){
    if(!p) return null;
    const av = beschikbareDiensten(scope);
    if(!av.length) return p.melding || null;           // nbl: enkel brandweer
    const d = p.diensten || {};
    let best = null;
    for(const k of av){ if(dienstSel[k] && d[k] && (!best || new Date(d[k].ontvangen) > new Date(best.ontvangen))) best = d[k]; }
    return best;
  }
  function herteken(){ render(kiesMelding(laatstePayload)); }
  function lkControls(){ return Array.from(lk.querySelectorAll('.lk-knop, .lk-dienstknop, .lk-sluit')).filter(x => x.offsetParent !== null); }
  function stapFocus(lijst, richting){
    if(!lijst.length) return;
    let i = lijst.indexOf(document.activeElement);
    i = (i < 0) ? (richting > 0 ? 0 : lijst.length - 1) : (i + richting + lijst.length) % lijst.length;
    try{ lijst[i].focus(); }catch(e){}
  }

  // Geluid: alarm bij een nieuwe, echte NBL-melding. Ontgrendeld bij de knopdruk (browservereiste).
  let audioCtx = null, lastNblId = null, nblInit = false;
  function unlockAudio(){ try{ if(!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if(audioCtx.state === 'suspended') audioCtx.resume(); }catch(e){} }
  function alarmGeluid(){
    if(!audioCtx) return;
    const nu = audioCtx.currentTime;
    for(let i=0;i<6;i++){
      const t = nu + i*0.32;
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'square'; o.frequency.value = (i % 2 === 0) ? 880 : 1245;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
      o.connect(g).connect(audioCtx.destination);
      o.start(t); o.stop(t + 0.28);
    }
  }
  function isEchteAlarm(m){
    return !!(m && m.bericht && !/^\s*test\b/i.test(m.bericht) && (m.dienst === 'brandweer' || (m.prioriteit != null && m.prioriteit <= 2)));
  }
  function checkNbl(m){
    const id = m && m.id;
    if(id == null) return;                              // geen data: niets doen (geen reset)
    if(!nblInit){ lastNblId = id; nblInit = true; return; }  // eerste observatie: niet piepen
    if(id !== lastNblId){ const nieuw = isEchteAlarm(m); lastNblId = id; if(nieuw) alarmGeluid(); }
  }

  function tekenKlok(){
    const p = nlDelen(new Date(Date.now() + klokCorrectie));
    const k = el('lk-klok'); if(!k) return;
    const da = k.querySelector('.lk-datum'), ti = k.querySelector('.lk-tijd');
    if(da) da.textContent = `${p.day}-${p.month}-${p.year}`;
    if(ti) ti.textContent = `${p.hour}:${p.minute}:${p.second}`;
  }
  function zetScope(s){
    scope = ['nbl','zhz','rr'].includes(s) ? s : 'nbl';
    lk.querySelectorAll('.lk-knop').forEach(x => x.classList.toggle('aan', x.dataset.scope === scope));
    clampDienst();
    bouwDienstBalk();
  }
  function tijdKort(iso){ try{ const p = nlDelen(new Date(iso)); return `${p.hour}:${p.minute}:${p.second}`; }catch(e){ return ''; } }

  async function fetchScope(sc){
    const r = await fetch(FUNC, { method:'POST', headers:{ 'Content-Type':'application/json', 'apikey':SUPABASE_KEY, 'Authorization':'Bearer '+SUPABASE_KEY }, body: JSON.stringify({ action:'p2000_live', scope: sc }) });
    try{ const sd = Date.parse(r.headers.get('date') || ''); if(isFinite(sd)){ const c = sd - Date.now(); klokCorrectie = Math.abs(c) > 90000 ? c : 0; } }catch(e){}
    const j = await r.json();
    return j || null;
  }
  function render(m){
    const box = el('lk-melding'), voet = el('lk-voet-tekst');
    if(box) box.classList.remove('leeg','dienst-brandweer','dienst-ambulance','dienst-politie');
    if(m && m.bericht){
      const plaats = (m.plaats || '').toUpperCase();
      const prio = (m.prioriteit != null) ? `<span class="lk-prio">PRIO ${m.prioriteit}${plaats ? ' &middot; ' + lkEsc(plaats) : ''}</span>` : '';
      const kleur = ['brandweer','ambulance','politie'].includes(m.dienst) ? m.dienst : 'brandweer';
      if(box){ box.classList.add('dienst-' + kleur); box.innerHTML = prio + lkEsc(m.bericht); }
      if(voet) voet.textContent = m.ontvangen ? ('MELDING ' + tijdKort(m.ontvangen)) : '';
    } else {
      if(box){ box.classList.add('leeg'); box.textContent = 'GEEN RECENTE MELDING'; }
      if(voet) voet.textContent = '';
    }
  }
  async function tick(){
    const st = el('lk-status');
    let nblP = null, ok = true;
    try{ nblP = await fetchScope('nbl'); }catch(e){ ok = false; }
    if(scope === 'nbl'){ laatstePayload = nblP; }
    else { try{ laatstePayload = await fetchScope(scope); }catch(e){ ok = false; } }
    render(kiesMelding(laatstePayload));
    if(st) st.classList.toggle('off', !ok);
    checkNbl(nblP && nblP.melding || null);   // NBL-alarm klinkt ongeacht welke scope/dienst in beeld staat
  }

  function start(initScope){
    unlockAudio();
    zetScope(initScope || 'nbl');
    lk.hidden = false;
    const box = el('lk-melding'); if(box){ box.classList.add('leeg'); box.textContent = 'VERBINDEN…'; }
    tekenKlok(); if(!klokTimer) klokTimer = setInterval(tekenKlok, 1000);
    tick(); if(timer) clearInterval(timer); timer = setInterval(tick, 15000);
    try{ if(document.documentElement.requestFullscreen){ const p = document.documentElement.requestFullscreen(); if(p && p.catch) p.catch(() => {}); } }catch(e){}
    const act = lk.querySelector('.lk-knop.aan'); if(act){ try{ act.focus(); }catch(e){} }   // zodat de afstandsbediening meteen kan navigeren
  }
  function stop(){
    lk.hidden = true;
    if(timer){ clearInterval(timer); timer = null; }
    try{ if(document.fullscreenElement) document.exitFullscreen(); }catch(e){}
  }
  document.querySelectorAll('[data-lk]').forEach(b => b.onclick = () => start(b.dataset.lk));
  const sb = el('lk-sluit'); if(sb) sb.onclick = stop;
  // Directe link (bijv. als live bureaubladachtergrond): ?lk=nbl | zhz | rr opent meteen de lichtkrant.
  try{ const dl = new URLSearchParams(location.search).get('lk'); if(dl!=null) start(['nbl','zhz','rr'].includes(dl) ? dl : 'nbl'); }catch(e){}
  // Bediening met afstandsbediening/toetsenbord: pijltjes = focus verplaatsen, OK/Enter = kiezen,
  // 1/2/3 = brandweer/ambulance/politie aan-uit, Esc = sluiten.
  document.addEventListener('keydown', (e) => {
    if(lk.hidden) return;
    if(e.key === 'Escape'){ stop(); return; }
    if(e.key === 'ArrowRight' || e.key === 'ArrowDown'){ e.preventDefault(); stapFocus(lkControls(), 1); }
    else if(e.key === 'ArrowLeft' || e.key === 'ArrowUp'){ e.preventDefault(); stapFocus(lkControls(), -1); }
    else if(e.key === '1' || e.key === '2' || e.key === '3'){ const d = beschikbareDiensten(scope)[parseInt(e.key,10)-1]; if(d){ e.preventDefault(); toggleDienst(d); } }
  });
  lk.querySelectorAll('.lk-knop').forEach(b => b.onclick = () => { unlockAudio(); zetScope(b.dataset.scope); tick(); });
})();
