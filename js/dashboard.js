/* Dashboard-rendering: paraatheid, kerncijfers, beschikbaarheid en uitrukken.
   Leest window.NBL_DATA, window.NBL_BEZETTING en window.NBL_BESCHIKBAARHEID.
   Aangeroepen na inloggen via window.NBLDash.teken(); grafieken via .tekenGrafieken(). */
(function(){
const $ = s => document.querySelector(s);
const D = window.NBL_DATA;
const MND = ["jan","feb","mrt","apr","mei","jun","jul","aug","sep","okt","nov","dec"];
const DAG = ["ma","di","wo","do","vr","za","zo"];
// Bezettingsgraad — 5 niveaus (rood → oranje → amber/krap → groen → donkergroen).
// Krap is géén positieve situatie, dus amber i.p.v. groen: alleen Volwaardig en Volledig zijn groen.
const TIERKLEUR = ["#CF311B","#E8820E","#D9A50D","#2F7D4F","#13482C"];
const TIERNAAM  = ["Onvoldoende","Ondergrens · 4","Krap · 5","Volwaardig · 6","Volledig · 6 + aspirant"];
const TIERKORT  = ["Onvoldoende","Ondergrens","Krap","Volwaardig","Volledig"];
function _hx(h){ return [1,3,5].map(i=>parseInt(h.slice(i,i+2),16)); }
function tierKleur(v){
  if(v==null) return "#EDEFF0";
  const x=Math.max(0,Math.min(4,v)), lo=Math.floor(x), hi=Math.ceil(x), t=x-lo;
  const a=_hx(TIERKLEUR[lo]), b=_hx(TIERKLEUR[hi]);
  return `rgb(${a.map((c,i)=>Math.round(c+(b[i]-c)*t)).join(",")})`;
}
const fmtMin = m => { const s = Math.round(m*60); return Math.floor(s/60)+":"+String(s%60).padStart(2,"0"); };
const fmtN   = n => Number(n).toLocaleString('nl-NL');
const nlDat  = s => new Date(s).toLocaleDateString('nl-NL',{day:'numeric',month:'long',year:'numeric'});
const nlDatTijd = s => new Date(s).toLocaleString('nl-NL',{day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'});
const esc = s => String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
// Kalenderjaar in Amsterdamse tijd (net als de server). VP slaat tijden in UTC op, dus een incident
// op 31-12 23:58 UTC = 01-01 00:58 Amsterdam hoort in het Amsterdamse jaar — anders telt het een jaar te vroeg.
const jaarAms = d => Number(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Amsterdam',year:'numeric'}).format(d instanceof Date ? d : new Date(d)));

const tip = $("#tip");
// Op touchscreens bestaat geen 'muis verlaat het element': een tik toont de tip, die verdwijnt
// vanzelf na 2,5 s, bij een volgende tik ergens anders of zodra je scrollt.
let tipTimer = null, laatsteTouch = 0;
function toonTip(e,t){ if(!tip)return; tip.textContent=t; tip.hidden=false; tip.style.left=Math.max(8,Math.min(e.clientX+12,innerWidth-tip.offsetWidth-8))+"px"; tip.style.top=(e.clientY-38)+"px";
  clearTimeout(tipTimer); if(Date.now()-laatsteTouch < 1500) tipTimer=setTimeout(()=>verberg(true),2500); }
// verberg(true) = altijd; zonder true (muis verlaat/beweegt weg) wordt het vlak na een tik genegeerd,
// omdat touchscreens die muis-signalen onbetrouwbaar (of helemaal niet) sturen.
const verberg = (force) => { if(force!==true && Date.now()-laatsteTouch < 1500) return; clearTimeout(tipTimer); if(tip) tip.hidden=true; };
document.addEventListener("touchstart",()=>{ laatsteTouch=Date.now(); verberg(true); },{passive:true,capture:true});
addEventListener("scroll",()=>verberg(true),{passive:true});
const NS = "http://www.w3.org/2000/svg";
function el(t,a,p){ const n=document.createElementNS(NS,t); for(const k in a) n.setAttribute(k,a[k]); if(p) p.appendChild(n); return n; }
function klok(){ const k=$("#klok"),dd=$("#datum"); if(!k||!dd)return; const n=new Date(); k.textContent=n.toLocaleTimeString("nl-NL",{hour:"2-digit",minute:"2-digit"}); dd.textContent=n.toLocaleDateString("nl-NL",{weekday:"long",day:"numeric",month:"long"}); }
const ICOON_OK   = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ICOON_NIET = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 7v6M12 17h.01"/></svg>';

let klaar = false;
function teken(){
  if(klaar || !D) return; klaar = true; klok(); setInterval(klok,15000);
  const _b = $("#banier"); if(_b) _b.hidden = true;
  if(D.bijgewerkt) $("#bijgewerkt").textContent = "Bijgewerkt "+nlDatTijd(D.bijgewerkt);
  $("#jaarlabel").textContent = D.jaar+" tot en met vandaag";

  const B = window.NBL_BEZETTING && window.NBL_BEZETTING.functies ? window.NBL_BEZETTING : null;
  if(B){
    const tb = new Date(B.bijgewerkt), oud = (Date.now()-tb) > 60*60*1000;
    $("#bijgewerkt").innerHTML = (oud?'<span class="oud">Niet actueel · </span>':'')+"Pre-Com · bijgewerkt "+tb.toLocaleString("nl-NL",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
    $("#hmBron").textContent = "Komende "+B.periode_dagen+" dagen · bron Pre-Com";
  }
  const fl = B ? B.functies.filter(x=>x.nodig>0).map(x=>({nm:x.label,n:x.beschikbaar,nodig:x.nodig}))
              : Object.keys(D.norm.bezetting).map(k=>({nm:k,n:D.nu[k]||0,nodig:D.norm.bezetting[k]}));
  // Namen bij "Status nu": de server-parser reproduceert exact de Pre-Com-telling, dus namen en
  // aantal kloppen altijd met elkaar. Daarom tonen we de namen altijd wanneer ze beschikbaar zijn.
  const namenVan = x => (B && B.nu_namen && Array.isArray(B.nu_namen[x.nm])) ? B.nu_namen[x.nm] : null;
  let vol=true, f="";
  for(const x of fl){ const ok=x.n>=x.nodig; if(!ok) vol=false;
    const nn = namenVan(x);
    const wie = nn==null ? "" : (nn.length ? `<div class="wie">${nn.map(esc).join("<span class='sc'>·</span>")}</div>` : `<div class="wie leeg">niemand beschikbaar</div>`);
    f += `<div class="functie ${ok?"":"tekort"}"><div class="nm">${x.nm}</div><div class="vl">${x.n} <span>/ ${x.nodig} nodig</span></div><div class="balk"><i style="width:${Math.min(100,x.n/x.nodig*100)}%"></i></div>${wie}</div>`; }
  const overig = B ? B.functies.filter(x=>x.nodig===0).map(x=>`${x.label} <b>${x.beschikbaar}</b>`).join(" · ") : "";
  const nt = B && B.nu_tier;
  const stK = nt ? TIERKLEUR[nt.tier] : null;
  const stTitel = nt ? "TS nu: "+nt.label : (vol?"TS volledig bezet":"TS niet volledig bezet");
  const stIco = nt ? (nt.tier>=1?ICOON_OK:ICOON_NIET) : (vol?ICOON_OK:ICOON_NIET);
  const stKop = nt ? `<div class="st-icoon" style="background:${stK}22;color:${stK}">${stIco}</div>` : `<div class="st-icoon ${vol?"ok":"niet"}">${stIco}</div>`;
  $("#status").innerHTML = `<div class="st-kop">${stKop}<div><b>${stTitel}</b><small>Beschikbaarheid volgens Pre-Com · vandaag</small></div></div><div class="functies">${f}</div>${overig?`<div class="overig">Ook beschikbaar: ${overig}</div>`:""}`;

  const dj=D.uitrukken_per_maand.dit_jaar, vj=D.uitrukken_per_maand.vorig_jaar, n=dj.filter(v=>v!=null).length;
  const tot=dj.reduce((a,v)=>a+(v||0),0), vtot=vj.slice(0,n).reduce((a,v)=>a+v,0);
  const tijden=D.uitruktijd_per_maand.filter(v=>v!=null), gem=tijden.length?tijden.reduce((a,v)=>a+v,0)/tijden.length:null;
  // Vergelijking met vorig jaar: absoluut verschil + percentage. Met D.vorig_tot_vandaag (server) exact
  // t/m dezelfde kalenderdag; anders op hele maanden (dan staat er "zelfde maanden").
  function vergelijkTekst(nu, vorigMaanden){
    const exact = typeof D.vorig_tot_vandaag==='number';
    const v = exact ? D.vorig_tot_vandaag : vorigMaanden, vj = D.jaar-1, d = nu - v;
    const pct = v>0 ? ` (${d>=0?"+":"−"}${Math.abs(Math.round(d/v*100))}%)` : "";
    const nuD = new Date(); const dag = nuD.toLocaleDateString('nl-NL',{day:'numeric',month:'short'}).replace('.','');
    const periode = exact ? `1 jan – ${dag} ${vj}` : `zelfde maanden ${vj}`;
    return `${d>=0?"+":"−"}${Math.abs(d)}${pct} t.o.v. ${periode}`;
  }
  const kpis=[
    ["Uitrukken "+D.jaar, tot, vergelijkTekst(tot, vtot)
      + ((D.te_synchroniseren||[]).length ? `<br><span class="sync-label">${D.te_synchroniseren.length} nog te synchroniseren</span>` : "")],
    ["Gem. uitruktijd (P1)", gem==null?"–":fmtMin(gem), `P1-streefwaarde ${fmtMin(D.norm.uitruktijd_min)} · excl. reanimatie`],
    (nt
      ? ["Bezetting vandaag", `<span style="color:${TIERKLEUR[nt.tier]}">${TIERKORT[nt.tier]}</span>`, `${nt.koppen}${nt.aspirant?` + ${nt.aspirant} asp`:""}`]
      : ["TS bezet", (B?B.ts_bezet_pct:D.beschikbaarheid_30d_pct)+"%", B?`Van de tijd, afgelopen ${B.periode_dagen} dagen`:"Van de tijd, afgelopen 30 dagen"]),
    ["Maanden binnen norm", tijden.filter(v=>v<=D.norm.uitruktijd_min).length+" van "+tijden.length, "Gemiddelde uitruktijd ≤ streefwaarde"],
  ];
  $("#kpis").innerHTML = kpis.map(k=>`<div class="kaart kpi"><div class="label">${k[0]}</div><div class="waarde">${k[1]}</div><div class="sub">${k[2]}</div></div>`).join("");

  renderBeschikbaarheid();
  renderSterkte();

  // Weekweergave toont per uur het LAAGSTE niveau (het slechtste kwartier), zodat één dip onder de
  // ondergrens niet wordt weggemiddeld. Val terug op het uurgemiddelde zolang heatmap_min nog ontbreekt.
  const tierMode = !!(B && (B.heatmap_min || B.heatmap_tier));
  const minMode  = !!(B && B.heatmap_min);
  const HM = tierMode ? (B.heatmap_min || B.heatmap_tier) : (B&&(B.heatmap_streef||B.heatmap)?(B.heatmap_streef||B.heatmap):D.heatmap);
  const lo = Math.min(99, ...HM.flat().filter(v=>v!=null), 99);
  const grijs = v => { const t=(v-lo)/(100-lo||1); const a=[237,239,240], b=[17,24,32]; return `rgb(${a.map((x,i)=>Math.round(x+(b[i]-x)*t)).join(",")})`; };
  const cel = v => tierMode ? tierKleur(v) : grijs(v);
  const uur = u => `${String(u).padStart(2,"0")}:00–${String(u+1).padStart(2,"0")}:00`;
  const celTip = (d,u,v) => tierMode ? `${DAG[d]} ${uur(u)} · ${minMode?'laagste: ':''}${TIERNAAM[Math.round(v)]}` : `${DAG[d]} ${uur(u)} · ${v}% volledige TS`;
  let h='<div></div>'; for(let u=0;u<24;u++) h+=`<div class="u">${u}</div>`;
  // Week begint op zondag: toon de rijen in de volgorde zo, ma … za (data blijft ma=0 … zo=6).
  const WEEK=[6,0,1,2,3,4,5];
  WEEK.forEach(d=>{ const rij=HM[d]; if(!rij) return; h+=`<div class="d">${DAG[d]}</div>`;
    rij.forEach((v,u)=>h+=v==null?`<div class="c" style="background:#EDEFF0"></div>`:`<div class="c" style="background:${cel(v)}" data-t="${celTip(d,u,v)}"></div>`); });
  const hm=$("#heatmap"); if(hm){ hm.innerHTML=h;
    hm.addEventListener("mousemove",e=>{const c=e.target.closest(".c"); c?toonTip(e,c.dataset.t):verberg();}); hm.addEventListener("mouseleave",verberg); }
  const sch=$("#hmSchaal"); if(sch) sch.innerHTML = tierMode
    ? TIERNAAM.map((nm,i)=>`<span class="tlegend"><i style="background:${TIERKLEUR[i]}"></i>${nm}</span>`).join("")
    : `<span>${lo}%</span><div class="grad"></div><span>100% volledige TS</span>`;

  $("#lgJaar").textContent=D.jaar; $("#lgVorig").textContent=D.jaar-1;

  const SYNCLABEL = '<span class="sync-label" title="Wordt aangevuld zodra de gegevens uit Veiligheidspaspoort binnen zijn">nog te synchroniseren</span>';
  $("#recent").innerHTML = D.recente_uitrukken.map(([dt,tijd,prio,mld,ut,bez,sync])=>{
    const datum = `<td>${new Date(dt).toLocaleDateString("nl-NL",{day:"numeric",month:"short"}).replace(" ","&nbsp;")}<span class="pct">${tijd}</span></td>`;
    if(sync) return `<tr class="sync-rij">${datum}<td><span class="prio ${prio}">${prio}</span></td><td>${esc(mld)}</td><td class="r">${SYNCLABEL}</td><td class="r">${SYNCLABEL}</td></tr>`;
    const [m,sc]=String(ut).split(":").map(Number);
    const boven = prio==="P1" && (m+sc/60)>D.norm.uitruktijd_min;
    return `<tr>${datum}<td><span class="prio ${prio}">${prio}</span></td><td>${mld}</td><td class="r ${boven?"boven":""}">${ut}</td><td class="r">${bez}</td></tr>`; }).join("");
  // Melding boven de tabel zolang er alarmeringen op synchronisatie wachten.
  const TS = Array.isArray(D.te_synchroniseren) ? D.te_synchroniseren : [];
  const rk = $("#recent") && $("#recent").closest(".kaart");
  if(rk){
    let nb = rk.querySelector(".sync-noot");
    if(TS.length){
      if(!nb){ nb = document.createElement("p"); nb.className = "sync-noot"; rk.querySelector(".tabelwrap").before(nb); }
      nb.innerHTML = `<b>${TS.length} ${TS.length===1?"uitruk wacht":"uitrukken wachten"} op synchronisatie.</b> Automatisch binnengekomen via P2000; uitruktijd, bezetting en opkomst volgen zodra de gegevens uit Veiligheidspaspoort binnen zijn. Ze tellen al wel mee in de aantallen.`;
    } else if(nb) nb.remove();
  }

  if(D.meldingstypen_groepen && D.meldingstypen_groepen.length){
    // 2 niveaus: hoofdcategorie als kop, daaronder het specifieke subtype.
    const G=D.meldingstypen_groepen, mxs=Math.max(1,...G.flatMap(g=>g.subs.map(s=>s.n)));
    $("#typen").innerHTML = G.map(g=>`<div class="mt-groep"><div class="mt-hdr"><span>${g.hoofd}</span><b>${g.totaal}</b></div>`
      + g.subs.map(s=>`<div class="mt-sub"><span class="mt-nm">${s.label}</span><span class="mt-bl"><i style="width:${Math.max(4,s.n/mxs*100)}%"></i></span><b>${s.n}</b></div>`).join("")
      + `</div>`).join("");
  } else if(D.meldingstypen && D.meldingstypen.length){
    const ty=[...D.meldingstypen].sort((a,b)=>b[1]-a[1]), mx=ty[0][1];
    $("#typen").innerHTML = ty.map(([t,v])=>`<div class="type"><div class="rij"><span>${t}</span><b>${v}</b></div><div class="balk"><i style="width:${v/mx*100}%"></i></div></div>`).join("");
  }

  widgets();
  let t; addEventListener("resize",()=>{ clearTimeout(t); t=setTimeout(tekenGrafieken,120); });
}

// Sorteerstatus per tabel. Standaard = zoals voorheen: op beschikbare uren overdag-werkdag,
// aflopend (dir -1). De data-volgorde in het bestand is al deze sortering, dus de standaard
// komt exact overeen met hoe de pagina er eerst uitzag.
let beschSort = { t1:{ key:'uren_odw', dir:-1 }, t2:{ key:null, dir:-1 } };
function beschCmp(key, dir){
  return (a,b)=>{
    if(key==='naam') return dir * String(a.naam).localeCompare(String(b.naam),'nl');
    const av = a[key]==null?-Infinity:a[key], bv = b[key]==null?-Infinity:b[key];
    if(av===bv) return String(a.naam).localeCompare(String(b.naam),'nl');  // stabiele secundaire sortering
    return dir * (av-bv);
  };
}
function beschSorteer(leden, st){ return st.key==null ? leden.slice() : leden.slice().sort(beschCmp(st.key, st.dir)); }

// Namenfilter: toon alleen leden waarvan de naam een van de ingevulde termen bevat (1 of meer).
let beschNaamFilter = [];
function beschFilterLeden(leden){
  if(!beschNaamFilter.length) return leden;
  return leden.filter(l => { const nm=(l.naam||'').toLowerCase(); return beschNaamFilter.some(t => nm.includes(t)); });
}

let beschWired = false;
function beschWireKoppen(){
  if(beschWired) return; beschWired = true;
  const wire = (id, stKey) => {
    const t = document.getElementById(id); if(!t) return;
    const thead = t.querySelector('thead'); if(!thead) return;
    thead.addEventListener('click', e=>{
      const th = e.target.closest('th[data-k]'); if(!th) return;
      const k = th.dataset.k, st = beschSort[stKey];
      if(st.key===k) st.dir = -st.dir;                 // zelfde kolom: volgorde omkeren
      else { st.key = k; st.dir = (k==='naam') ? 1 : -1; }  // andere kolom: naam oplopend, getallen aflopend
      renderBeschikbaarheid();
    });
  };
  wire('besch-tabel','t1');
  wire('besch-kruis-tabel','t2');
  // Namenfilter: termen uit het invoerveld (komma-gescheiden), toepassen/wissen.
  const inp = document.getElementById('besch-naam');
  const pasToe = () => {
    beschNaamFilter = (inp && inp.value || '').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
    renderBeschikbaarheid();
  };
  const wis = () => { if(inp) inp.value=''; beschNaamFilter=[]; renderBeschikbaarheid(); };
  const bAan = document.getElementById('besch-filter-aan'); if(bAan) bAan.addEventListener('click', pasToe);
  const bUit = document.getElementById('besch-filter-uit'); if(bUit) bUit.addEventListener('click', wis);
  if(inp) inp.addEventListener('keydown', e=>{ if(e.key==='Enter'){ e.preventDefault(); pasToe(); } });
}
function beschUpdateKoppen(){
  const upd = (id, st) => {
    const t = document.getElementById(id); if(!t) return;
    t.querySelectorAll('th[data-k]').forEach(th=>{
      th.classList.remove('kol-sort');
      const oud = th.querySelector('.pijl'); if(oud) oud.remove();
      if(st.key && th.dataset.k===st.key){
        th.classList.add('kol-sort');
        const s = document.createElement('span'); s.className='pijl'; s.textContent = st.dir<0?'▼':'▲';
        th.insertBefore(s, th.firstChild);
      }
    });
  };
  upd('besch-tabel', beschSort.t1);
  upd('besch-kruis-tabel', beschSort.t2);
}

function renderBeschikbaarheid(){
  const B = window.NBL_BESCHIKBAARHEID; if(!B) return;
  const m = B.meta, g = m.gem, mt = $("#besch-meta");
  // Kolomnoemers ("van N") live uit de meta zetten i.p.v. de hardcoded HTML-waarden.
  document.querySelectorAll('[data-noemer]').forEach(sp=>{
    const v = m[sp.dataset.noemer];
    if(v!=null) sp.textContent = sp.dataset.paren ? `(van ${v})` : `van ${v}`;
  });
  if(mt) mt.textContent = `Periode ${nlDat(m.periode_start)} t/m ${nlDat(m.periode_eind)} · ${m.n_uitrukken} uitrukken (${m.n_prio1}× P1, ${m.n_prio2}× P2), waarvan ${m.n_odw} overdag op een werkdag (${m.pct_odw}%) · beschikbare uren rechtstreeks uit Pre-Com, 1× per dag bijgewerkt${m.uren_bijgewerkt?` (${nlDatTijd(m.uren_bijgewerkt)})`:""} · uitrukken uit de opkomstdatabase`;
  const dec = n => Number(n).toLocaleString('nl-NL');
  // Kleur Overig-kolommen naar afwijking t.o.v. het gemiddelde.
  // Warm (oranje→rood) = gaat veel mee (mag minder); koel (lichtblauw→blauw) = gaat weinig mee (mag meer).
  const _lerp = (a,b,t) => a.map((x,i)=>Math.round(x+(b[i]-x)*t));
  const bgDev = (ct, gem) => {
    if(gem==null || ct==null) return "";
    const band = Math.max(1.5, gem*0.25), d = ct - gem, ad = Math.abs(d);
    if(ad <= band) return "";
    const t = Math.min(1, (ad-band)/Math.max(gem*0.7, 2));
    const a = (0.15 + t*0.26).toFixed(2);
    const c = d>0 ? _lerp([232,130,14],[207,49,27],t) : _lerp([125,178,232],[37,99,235],t);
    return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  };
  const gemOverig = g ? (g.overig_p1||0)+(g.overig_p2||0) : null;
  const bgOverig  = l => bgDev((l.overig_p1||0)+(l.overig_p2||0), gemOverig);
  // Cel-bouwers. `act` = actieve sorteerkolom → krijgt de kol-sort-arcering.
  const meeCell = (ct,pct,o={}) => {
    const cls = `r${o.sep?' sep':''}${o.act?' kol-sort':''}`;
    return ct==null ? `<td class="${cls}"><span class="dim">–</span></td>`
      : `<td class="${cls}"${o.bg?` style="background:${o.bg}"`:""}><b>${ct}<span class="eh">×</span></b><span class="pct">${pct}%</span></td>`;
  };
  const urenCell = (html, act) => `<td class="r${act?' kol-sort':''}">${html}</td>`;

  const K1 = beschSort.t1.key;
  const body = $("#besch-body");
  if(body){
    const C1 = [
      l=>`<td><span class="nm">${l.naam}</span></td>`,
      l=>urenCell(`${fmtN(l.uren_totaal)}<span class="eh">u</span>`, K1==='uren_totaal'),
      l=>urenCell(`<b>${fmtN(l.uren_odw)}<span class="eh">u</span></b><span class="pct">${l.pct_uren_odw}%</span>`, K1==='uren_odw'),
      l=>meeCell(l.mee_totaal,l.pct_mee_totaal,{sep:true,act:K1==='mee_totaal'}),
      l=>meeCell(l.mee_p1,l.pct_mee_p1,{act:K1==='mee_p1'}),
      l=>meeCell(l.mee_p2,l.pct_mee_p2,{act:K1==='mee_p2'}),
      l=>meeCell(l.mee_odw,l.pct_mee_odw,{act:K1==='mee_odw'}),
      l=>meeCell(l.mee_overig,l.pct_mee_overig,{bg:bgOverig(l),act:K1==='mee_overig'}),
    ];
    const rijen = beschSorteer(beschFilterLeden(B.leden), beschSort.t1).map(l=>`<tr>${C1.map(f=>f(l)).join("")}</tr>`).join("");
    const kl = k => K1===k ? ' kol-sort' : '';
    const tot = `<tr class="totaal"><td><b>Totaal ploeg</b></td>${urenCell(`${fmtN(m.ploeg_uren_totaal)}<span class="eh">u</span>`,K1==='uren_totaal')}${urenCell(`<b>${fmtN(m.ploeg_uren_odw)}<span class="eh">u</span></b><span class="pct">${m.ploeg_pct_odw}%</span>`,K1==='uren_odw')}<td class="r sep${kl('mee_totaal')}"></td><td class="r${kl('mee_p1')}"></td><td class="r${kl('mee_p2')}"></td><td class="r${kl('mee_odw')}"></td><td class="r${kl('mee_overig')}"></td></tr>`;
    const gem = g?`<tr class="gem"><td>Gemiddelde p.p.</td>${urenCell('',K1==='uren_totaal')}${urenCell('',K1==='uren_odw')}${meeCell(dec(g.mee_totaal),g.pct_totaal,{sep:true,act:K1==='mee_totaal'})}${meeCell(dec(g.mee_p1),g.pct_p1,{act:K1==='mee_p1'})}${meeCell(dec(g.mee_p2),g.pct_p2,{act:K1==='mee_p2'})}${meeCell(dec(g.mee_odw),g.pct_odw,{act:K1==='mee_odw'})}${meeCell(dec(g.mee_overig),g.pct_overig,{act:K1==='mee_overig'})}</tr>`:"";
    body.innerHTML = rijen + tot + gem;
  }

  const K2 = beschSort.t2.key;
  const kb = $("#besch-kruis-body");
  if(kb && B.leden[0] && B.leden[0].odw_p1!=null){
    const C2 = [
      l=>`<td><span class="nm">${l.naam}</span></td>`,
      l=>meeCell(l.odw_p1,l.pct_odw_p1,{act:K2==='odw_p1'}),
      l=>meeCell(l.odw_p2,l.pct_odw_p2,{act:K2==='odw_p2'}),
      l=>meeCell(l.overig_p1,l.pct_overig_p1,{sep:true,bg:bgOverig(l),act:K2==='overig_p1'}),
      l=>meeCell(l.overig_p2,l.pct_overig_p2,{bg:bgOverig(l),act:K2==='overig_p2'}),
    ];
    const rijen = beschSorteer(beschFilterLeden(B.leden), beschSort.t2).map(l=>`<tr>${C2.map(f=>f(l)).join("")}</tr>`).join("");
    const gem = g?`<tr class="gem"><td>Gemiddelde p.p.</td>${meeCell(dec(g.odw_p1),g.pct_odw_p1,{act:K2==='odw_p1'})}${meeCell(dec(g.odw_p2),g.pct_odw_p2,{act:K2==='odw_p2'})}${meeCell(dec(g.overig_p1),g.pct_overig_p1,{sep:true,act:K2==='overig_p1'})}${meeCell(dec(g.overig_p2),g.pct_overig_p2,{act:K2==='overig_p2'})}</tr>`:"";
    kb.innerHTML = rijen + gem;
  }

  beschWireKoppen();
  beschUpdateKoppen();
}

function renderSterkte(){
  const B = window.NBL_BEZETTING, box = $("#sterkte"); if(!box) return;
  const sb = $("#sterkteBron"); if(sb && B) sb.textContent = "Vandaag · bron Pre-Com";
  const tv = B && B.tier_verdeling;
  if(tv && tv.length){
    box.innerHTML = tv.slice().reverse().map(r=>{ const p = r.pct==null?0:r.pct, kl = TIERKLEUR[r.tier];
      return `<div class="tier-rij"><div class="tier-kop"><span class="tier-naam"><i style="background:${kl}"></i>${r.label}</span><b>${r.pct==null?"–":p+"%"}</b></div><div class="balk"><i style="width:${p}%;background:${kl}"></i></div></div>`;
    }).join("")
      + `<p class="uitleg" style="margin:14px 0 0">Aandeel van vandaag dat de post op dat niveau kan uitrukken, volgens Pre-Com-beschikbaarheid. Elk kwartier telt mee op het hoogste niveau dat haalbaar is.</p>`;
    return;
  }
  const dgn = (B && B.periode_dagen) || 7;
  const s = B && B.sterkte;
  if(!s){ box.innerHTML = '<p class="geen">Vooruitblik op sterkte wordt bij de volgende Pre-Com-verversing toegevoegd.</p>'; return; }
  const items = [
    ["Ondergrens · 4 leden","Bevelvoerder, chauffeur, 2 manschappen", s.ondergrens],
    ["Streefsterkte · 6 leden","Bevelvoerder, chauffeur, 4 manschappen", s.streef],
    ["Volledig · 6 + aspirant","Streefsterkte plus 1 aspirant", s.streef_asp],
  ];
  box.innerHTML = items.map(([t,sub,o])=>{ const p = o && o.pct!=null ? o.pct : null;
    const kleur = p==null?"var(--ink)":(p>=90?"var(--groen)":p>=60?"var(--gold)":"var(--red-accessible)");
    return `<div class="tegel"><div class="nm"><b>${t}</b><br>${sub}</div><div class="vl" style="color:${kleur}">${p==null?"–":p+"%"}</div><div class="balk"><i style="width:${p||0}%;background:${kleur}"></i></div></div>`;
  }).join("");
}
function balken(id,rows,opt){
  const box=$("#"+id); if(!box||!rows||!rows.length) return;
  const mx=Math.max(...rows.map(r=>r[1]))||1, suf=(opt&&opt.suffix)||"";
  box.innerHTML = rows.map(([t,v],i)=>{ const smal=opt&&opt.smalIndex===i;
    return `<div class="type"><div class="rij"><span>${t}${smal?'<span class="vlag">smalste schakel</span>':''}</span><b>${v}${suf}</b></div><div class="balk"><i style="width:${Math.max(2,v/mx*100)}%${smal?';background:var(--red-accessible)':''}"></i></div></div>`;
  }).join("");
}
function widgets(){
  const B=window.NBL_BEZETTING||null;
  const tierMode = !!(B && B.heatmap_tier);
  const HMW = B ? (tierMode ? B.heatmap_tier : (B.heatmap_streef||B.heatmap)) : null;
  // --- Paraatheid onder (1): Eerstvolgende tekort ---
  // Het eerstvolgende tijdvak (in dag/uur-volgorde) dat de post onder de ondergrens (tier < 2) zakt,
  // plus welke functie(s) daar tekortkomen t.o.v. hun streefsterkte.
  const et=$("#eerstTekort");
  if(et){
    if(B && ('eerst_tekort' in B)){
      // Per-kwartier bepaald in het genererende script (nauwkeuriger dan de uur-heatmap).
      // Alle tekorten komende week (nieuw) — anders alleen het eerste (oudere data).
      const lijst = Array.isArray(B.tekorten) ? B.tekorten : (B.eerst_tekort ? [B.eerst_tekort] : []);
      const VOLG = ['Bevelvoerder','Chauffeur TS','Manschap'];
      const chips = (fs, klein) => (fs&&fs.length) ? `<div class="et-funcs${klein?' klein':''}">`
        + fs.slice().sort((a,b)=>VOLG.indexOf(a.lab)-VOLG.indexOf(b.lab))
            .map(f=>`<span class="et-func${f.kort?' kort':''}">${esc(f.lab)} <b>${f.mn==null?'–':String(f.mn).replace('.',',')}/${f.eis}</b></span>`).join('')
        + `</div>` : '';
      const wanneer = e => `${DAG[e.wd]} ${esc(e.van)}–${esc(e.tot)}`;
      if(!lijst.length){
        et.innerHTML=`<p class="geen"><b>Geen tekort in zicht.</b> De post blijft de hele komende week op of boven de ondergrens.</p>`;
      }else{
        const [e, ...rest] = lijst, MAX = 8;
        et.innerHTML = `<div class="et-groep${rest.length?' met-vervolg':''}">`
          + `<div class="et-eerst"><div class="et-kop-in"><div><div class="et-wanneer">${wanneer(e)}</div><div class="et-sub">onder de ondergrens — kan niet uitrukken</div></div><span class="et-niveau">${esc(e.label||TIERNAAM[e.tier]||'')}</span></div>${chips(e.functies,false)}</div>`
          + (rest.length ? `<div class="et-vervolg"><div class="et-vervolg-kop">Daarna deze week · ${rest.length} ${rest.length===1?'tekort':'tekorten'}</div><ol class="et-lijn">`
              + rest.slice(0,MAX).map(r=>`<li class="et-item"><div class="et-item-kop"><span class="et-item-wanneer">${wanneer(r)}</span><span class="et-item-niv">${esc(r.label||TIERNAAM[r.tier]||'')}</span></div>${chips(r.functies,true)}</li>`).join('')
              + `</ol>` + (rest.length>MAX?`<p class="et-meer">+ nog ${rest.length-MAX} — zie de weekweergave hierboven</p>`:'') + `</div>` : '')
          + `</div>`;
      }
    } else if(B&&HMW){
      const RH = B.heatmap_rol || null;
      // Beschikbaar per functie in het venster (laagste waarde), altijd alle functies — met markering
      // van de functie(s) die onder hun eis zakken (de knelpunt-functie).
      const rolCijfers=(d,a,b)=>{
        if(!RH) return [];
        return Object.keys(RH).map(lab=>{ const gr=RH[lab].grid, eis=RH[lab].eis; let mn=Infinity;
          for(let u=a;u<b;u++){ const x=gr&&gr[d]&&gr[d][u]; if(x!=null && x<mn) mn=x; }
          return { lab, mn: mn===Infinity?null:mn, eis, kort: mn!==Infinity && mn<eis };
        });
      };
      let g=null;
      for(let d=0; d<HMW.length && !g; d++){ const rij=HMW[d]; let st=null;
        for(let u=0;u<=24;u++){ const v=u<24?rij[u]:null; const bad = tierMode ? (v!=null&&v<2) : (v!=null&&v<100);
          if(bad&&st==null) st=u;
          else if(!bad&&st!=null){ const seg=rij.slice(st,u).filter(x=>x!=null); g={d,a:st,b:u,lo:Math.min(...seg)}; break; } } }
      if(!g){
        et.innerHTML=`<p class="geen"><b>Geen tekort in zicht.</b> De post blijft de hele komende periode boven de ondergrens.</p>`;
      }else{
        const funcs=rolCijfers(g.d,g.a,g.b);
        // Werkelijk laagste niveau in het venster (floor), zodat een dip naar Onvoldoende niet als
        // "Ondergrens · 4" wordt weggerond.
        const lvl = tierMode ? Math.max(0, Math.floor(g.lo)) : null;
        const niveau = tierMode ? TIERNAAM[lvl] : g.lo+"%";
        const sub = tierMode ? (lvl<=0 ? 'onder de ondergrens — kan niet uitrukken' : 'op de ondergrens — minimale bezetting') : 'onder de streefsterkte';
        et.innerHTML=`<div class="et-kop"><div><div class="et-wanneer">${DAG[g.d]} ${String(g.a).padStart(2,"0")}:00–${String(g.b).padStart(2,"0")}:00</div><div class="et-sub">${sub}</div></div><span class="et-niveau">${niveau}</span></div>`
          + (funcs.length?`<div class="et-funcs">`+funcs.map(f=>`<span class="et-func${f.kort?' kort':''}">${esc(f.lab)} <b>${f.mn==null?'–':String(f.mn).replace('.',',')}/${f.eis}</b></span>`).join('')+`</div>`:'');
      }
    } else et.innerHTML='';
  }

  // --- Paraatheid onder (2): Opleidingsbehoefte (buitendienst per functie, cumulatief uit de log) ---
  // Per functie het aantal minuten onder het minimum (bev 1, chauffeur 1, manschap 4), opgeteld
  // over alle gelogde dagen. De functie met de meeste buitendienst-uren = grootste opleidingsbehoefte.
  const ob=$("#opleidingsbehoefte");
  if(ob){
    const log = Array.isArray(window.NBL_BUITENDIENST) ? window.NBL_BUITENDIENST : [];
    const vast = ['Bevelvoerder','Chauffeur TS','Manschap'];
    const korteNaam = { 'Bevelvoerder':'Bevelvoerder', 'Chauffeur TS':'Chauffeur', 'Manschap':'Manschap' };
    if(!log.length){
      ob.innerHTML = `<p class="geen"><b>Meting is gestart.</b> Deze widget vult zich vanaf nu: elke dag wordt bijgehouden hoe vaak de post per functie onder het minimum zit. Over een paar weken geeft dit een betrouwbaar beeld van de opleidingsbehoefte.</p>`;
    }else{
      const som = {}; let dagen = new Set();
      for(const r of log){ const f=r.functie; if(!som[f]) som[f]={onder:0,totaal:0}; som[f].onder += (r.minuten_onder_min||0); som[f].totaal += (r.minuten_gemeten||0); if(r.datum) dagen.add(r.datum); }
      const rijen = vast.filter(f=>som[f]).map(f=>({ label: korteNaam[f]||f, uren: Math.round((som[f].onder/60)*10)/10, onder: som[f].onder }));
      if(!rijen.length){ ob.innerHTML = `<p class="geen"><b>Nog geen buitendienst-momenten gelogd.</b> De post zat sinds de start van de meting niet onder het minimum.</p>`; }
      else{
        rijen.sort((a,b)=>b.onder-a.onder);
        const maxU = Math.max(1, ...rijen.map(r=>r.uren));
        const top = rijen[0];
        const bars = rijen.map(r=>{ const kl = r.onder>0 ? (r===top?'var(--red-accessible)':'var(--gold)') : 'var(--groen)';
          return `<div class="ss-rij"><span class="ss-lab">${esc(r.label)}</span><div class="ss-balk"><i style="width:${Math.max(2,Math.round(100*r.uren/maxU))}%;background:${kl}"></i></div><span class="ss-pct">${String(r.uren).replace('.',',')} u</span></div>`; }).join('');
        const kop = top.onder>0
          ? `<div class="ss-kop"><div class="ss-kop-lab">Grootste opleidingsbehoefte: <b>${esc(top.label)}</b></div><div class="ss-kop-pct">${String(top.uren).replace('.',',')} uur buitendienst</div></div>`
          : `<p class="geen"><b>Geen buitendienst.</b> De post zat voor geen enkele functie onder het minimum.</p>`;
        ob.innerHTML = kop + `<div class="ss-balken">${bars}</div>`
          + `<p class="uitleg" style="margin:12px 0 0">Gemeten over ${dagen.size} dag${dagen.size===1?'':'en'}.</p>`;
      }
    }
  }
  if(D.dagdeel) balken("dagdeel",D.dagdeel);
  if(D.prioriteit) balken("prioriteit",D.prioriteit);
  if(D.opkomst){ const o=D.opkomst, box=$("#opkomst");
    if(box){ const mx=Math.max(1,...o.verdeling.map(r=>r[1]));
      box.innerHTML=`<div class="tegel" style="margin-bottom:16px"><div class="nm">Gemiddelde opkomst op de TS</div><div class="vl">${String(o.gemiddeld).replace(".",",")} <span>/ ${o.norm} norm</span></div><div class="balk"><i style="width:${Math.min(100,o.gemiddeld/o.norm*100)}%"></i></div></div>`
        +`<p class="uitleg" style="margin:0 0 8px">Aantal man op de TS per uitruk</p>`
        +o.verdeling.map(([k,v])=>`<div class="type"><div class="rij"><span>${k} man</span><b>${v}×</b></div><div class="balk"><i style="width:${Math.max(2,v/mx*100)}%"></i></div></div>`).join(""); } }
  if(D.uitruktijd_spreiding){ const sp=D.uitruktijd_spreiding, box=$("#spreiding");
    if(box){ const mx=Math.max(1,...sp.histogram.map(r=>r[1]));
      box.innerHTML=`<div class="duo" style="margin-bottom:16px"><div class="tegel"><div class="nm">Helft binnen (mediaan)</div><div class="vl">${sp.mediaan_tekst}</div></div><div class="tegel"><div class="nm">9 op 10 binnen (p90)</div><div class="vl">${sp.p90_tekst}</div></div></div>`
        +`<p class="uitleg" style="margin:0 0 8px">Verdeling van ${sp.n} uitrukken · ${sp.binnen_streef_pct}% binnen de streefwaarde (${fmtMin(sp.streef)})</p>`
        +sp.histogram.map(([k,v])=>{ const goed=k==="< 4 min"; return `<div class="type"><div class="rij"><span>${k}</span><b>${v}×</b></div><div class="balk"><i style="width:${Math.max(2,v/mx*100)}%${goed?';background:var(--ink)':''}"></i></div></div>`; }).join(""); } }
  renderVoertuig();
  renderPlaatsen();
}

// Aantal uitrukken per voertuig, als verdeling die optelt tot het totaal: alleen TS, alleen VEB,
// of beide samen. Afgeleid uit de plaatsen-data.
function renderVoertuig(){
  const box=$("#voertuig"); if(!box) return;
  const P=(D && D.plaatsen) || [];
  const tsOnly=P.reduce((a,p)=>a+p.ts,0);
  const vebOnly=P.reduce((a,p)=>a+p.veb,0);
  const combi=P.reduce((a,p)=>a+(p.combi||0),0);
  const tot=tsOnly+vebOnly+combi;
  if(!tot){ box.innerHTML='<p class="geen">Nog geen gegevens.</p>'; return; }
  const mx=Math.max(tsOnly,vebOnly,combi)||1;
  const rij=(nm,n,c)=> n ? `<div class="type"><div class="rij"><span>${nm}</span><b>${n}×</b></div><div class="balk"><i style="width:${Math.max(2,n/mx*100)}%;background:${c}"></i></div></div>` : '';
  box.innerHTML=rij('Alleen TS (5231)',tsOnly,'var(--ink)')+rij('Alleen VEB (5221)',vebOnly,'var(--red-accessible)')+rij('TS + VEB samen',combi,'var(--gold)')
    +`<p class="uitleg" style="margin:10px 0 0">Samen <b>${tot}</b> uitrukken.</p>`;
}

// #3 — Uitrukken naar plaats, gesplitst TS (donker) / VEB (accent).
function renderPlaatsen(){
  const box=$("#plaatsen"); if(!box) return;
  const P=(D && D.plaatsen) || [];
  if(!P.length){ box.innerHTML='<p class="geen">Nog geen plaatsgegevens beschikbaar.</p>'; return; }
  const top=P.slice(0,12), mx=Math.max(...top.map(p=>p.totaal))||1;
  const CTS='var(--ink)', CVEB='var(--red-accessible)', CCOMBI='var(--gold)';
  const chip=(c,t)=>`<span style="display:inline-flex;align-items:center;gap:6px"><i style="width:11px;height:11px;border-radius:3px;background:${c};display:inline-block"></i>${t}</span>`;
  const heeftCombi=top.some(p=>p.combi);
  const leg=`<div style="display:flex;gap:18px;flex-wrap:wrap;font-size:12px;color:var(--slate);margin:0 0 12px">${chip(CTS,'TS (5231)')}${chip(CVEB,'VEB (5221)')}${heeftCombi?chip(CCOMBI,'TS + VEB'):''}</div>`;
  box.innerHTML=leg+top.map(p=>{
    const combi=p.combi||0;
    const seg=(w,c)=>w?`<div style="width:${w/mx*100}%;background:${c}"></div>`:'';
    const sub=[]; if(p.ts) sub.push(`TS ${p.ts}×`); if(p.veb) sub.push(`VEB ${p.veb}×`); if(combi) sub.push(`TS + VEB ${combi}×`);
    return `<div class="type"><div class="rij"><span>${esc(p.plaats)}</span><b>${p.totaal}×</b></div>`
      +`<div style="display:flex;height:9px;border-radius:5px;overflow:hidden;background:var(--line);margin:5px 0 3px">`
      +seg(p.ts,CTS)+seg(p.veb,CVEB)+seg(combi,CCOMBI)+`</div>`
      +`<div style="font-size:12px;color:var(--slate)">${sub.join('  ·  ')}</div></div>`;
  }).join("");
}

function grafJaar(){
  const svg=$("#grafJaar"); if(!svg||!D.uitrukken_per_jaar) return; svg.innerHTML="";
  const W=svg.clientWidth||400,H=svg.clientHeight||220,m={t:18,r:8,b:28,l:28};
  // Kop boven de hoogste balk vrijhouden (anders botst het waarde-label tegen de bovenrand) en nette
  // ronde as-stappen kiezen i.p.v. max/4 (dat gaf rare tussenwaarden).
  const J=D.uitrukken_per_jaar, dataMax=Math.max(1,...J.map(x=>x[1])), step=dataMax<=40?10:20, max=Math.ceil((dataMax+step*0.6)/step)*step;
  const nuMnd = MND[new Date().getMonth()];
  for(let v=0;v<=max;v+=step){ const y=m.t+(H-m.t-m.b)*(1-v/max);
    el("line",{x1:m.l,x2:W-m.r,y1:y,y2:y,stroke:v===0?"#D6D3CD":"#EEF0F0"},svg);
    el("text",{x:m.l-8,y:y+4,"text-anchor":"end"},svg).textContent=v; }
  const bw=(W-m.l-m.r)/J.length, y=v=>m.t+(H-m.t-m.b)*(1-v/max);
  J.forEach(([jr,n],i)=>{ const w=Math.min(70,bw*0.5), x=m.l+bw*i+(bw-w)/2, huidig=i===J.length-1;
    const r=el("rect",{x,y:y(n),width:w,height:y(0)-y(n),rx:3,fill:huidig?"var(--red-accessible)":"var(--ink)"},svg);
    el("text",{x:x+w/2,y:y(n)-8,"text-anchor":"middle",style:"fill:var(--ink);font-weight:700;font-family:var(--font-display);font-size:16px"},svg).textContent=n;
    el("text",{x:x+w/2,y:H-8,"text-anchor":"middle",style:huidig?"fill:var(--red-accessible);font-weight:600":""},svg).textContent=jr+(huidig?" · t/m "+nuMnd:"");
    r.addEventListener("mousemove",e=>toonTip(e,jr+": "+n+" uitrukken"+(huidig?" (t/m "+nuMnd+")":""))); r.addEventListener("mouseleave",verberg); });
}
function assen(svg,W,H,m,max,stap,fmt){
  for(let v=0;v<=max;v+=stap){ const y=m.t+(H-m.t-m.b)*(1-v/max);
    el("line",{x1:m.l,x2:W-m.r,y1:y,y2:y,stroke:v===0?"#D6D3CD":"#EEF0F0"},svg); el("text",{x:m.l-8,y:y+4,"text-anchor":"end"},svg).textContent=fmt?fmt(v):v; }
  const bw=(W-m.l-m.r)/12; MND.forEach((mn,i)=>el("text",{x:m.l+bw*i+bw/2,y:H-4,"text-anchor":"middle"},svg).textContent=mn); return bw;
}
function grafUitrukTijd(){
  let svg=$("#grafUitruk"); if(!svg)return; svg.innerHTML=""; let W=svg.clientWidth||500, H=220, m={t:8,r:4,b:22,l:26};
  const dj=D.uitrukken_per_maand.dit_jaar, vj=D.uitrukken_per_maand.vorig_jaar;
  let max=Math.ceil(Math.max(...vj,...dj.filter(v=>v!=null))/4)*4;
  let bw=assen(svg,W,H,m,max,4), y=v=>m.t+(H-m.t-m.b)*(1-v/max), b=Math.min(14,bw*.3);
  dj.forEach((v,i)=>{ const cx=m.l+bw*i+bw/2;
    el("rect",{x:cx+1,y:y(vj[i]),width:b,height:y(0)-y(vj[i]),rx:2,fill:"#D6D3CD"},svg);
    if(v!=null) el("rect",{x:cx-b-1,y:y(v),width:b,height:y(0)-y(v),rx:2,fill:"var(--ink)"},svg);
    const hit=el("rect",{x:m.l+bw*i,y:m.t,width:bw,height:H-m.t-m.b,fill:"transparent"},svg);
    hit.addEventListener("mousemove",e=>toonTip(e,`${MND[i]}: ${v==null?"–":v} (${D.jaar}) · ${vj[i]} (${D.jaar-1})`)); hit.addEventListener("mouseleave",verberg); });

  svg=$("#grafTijd"); if(!svg)return; svg.innerHTML=""; W=svg.clientWidth||500; m={t:8,r:4,b:22,l:34};
  const vals=D.uitruktijd_per_maand, nm=D.norm.uitruktijd_min; max=Math.ceil(Math.max(nm,...vals.filter(v=>v!=null))+1);
  bw=assen(svg,W,H,m,max,1,v=>v+":00"); y=v=>m.t+(H-m.t-m.b)*(1-v/max);
  el("line",{x1:m.l,x2:W-m.r,y1:y(nm),y2:y(nm),stroke:"var(--red-accessible)","stroke-width":1,"stroke-dasharray":"4 4"},svg);
  el("text",{x:W-m.r,y:y(nm)-6,"text-anchor":"end",style:"fill:var(--red-accessible)"},svg).textContent="P1-streefwaarde "+fmtMin(nm);
  const pts=vals.map((v,i)=>v==null?null:[m.l+bw*i+bw/2,y(v),v,i]).filter(Boolean);
  el("polyline",{points:pts.map(p=>p[0]+","+p[1]).join(" "),fill:"none",stroke:"var(--ink)","stroke-width":2,"stroke-linejoin":"round"},svg);
  pts.forEach(([x,yy,v,i])=>{ const bo=v>nm;
    el("circle",{cx:x,cy:yy,r:bo?4.5:3.5,fill:bo?"var(--red-accessible)":"var(--white)",stroke:bo?"var(--red-accessible)":"var(--ink)","stroke-width":2},svg);
    const hit=el("circle",{cx:x,cy:yy,r:12,fill:"transparent"},svg);
    hit.addEventListener("mousemove",e=>toonTip(e,`${MND[i]}: ${fmtMin(v)} min${bo?" · boven streefwaarde":""}`)); hit.addEventListener("mouseleave",verberg); });
}
function tekenGrafieken(){ if(!D) return; grafUitrukTijd(); grafJaar(); }

/* ===== Mijn uitrukken (Veiligheidspaspoort) ===== */
// Opkomst-codes uit VP: 1 = niet opgekomen, 3 = uitgerukt (met de TS mee), 4 = kazerne
// (wel opgekomen, niet uitgerukt). "Mee" op een uitruk = uitgerukt (3).
const OPKOMST_LABEL = { 1:"Niet opgekomen", 3:"Uitgerukt", 4:"Kazerne" };
const OPKOMST_MEE   = new Set([3]);
const nlDatKort = s => new Date(s).toLocaleDateString("nl-NL",{day:"numeric",month:"short",year:"numeric"});
const kortRol = r => !r ? "–" : r.replace(/vrijwillig\s*/i,"").replace(/\s*\(.*?\)\s*/g," ").replace(/\s+/g," ").trim().replace(/^./,c=>c.toUpperCase());
// Korte melding: haakjes (VE: n, buiten, …) weg, locatie na ' - ' weg, en afkappen zodat de tabel
// op één scherm past. De volledige locatie staat al in de kolom Locatie.
const kortMelding = s => {
  let t = String(s||"Melding").replace(/\s*\([^)]*\)/g," ").split(" - ")[0].replace(/\s+/g," ").trim();
  if(t.length > 30) t = t.slice(0,28).replace(/[\s,.-]+$/,"")+"…";
  return t || "Melding";
};

function renderMijn(rows, corr){
  const jaar = jaarAms(new Date());
  // Alarmeringen die nog op synchronisatie wachten (automatisch uit P2000): staan als regel in de tabel,
  // met "Nog te synchroniseren" bij Mijn functie en Opkomst. Tellen niet mee in je eigen cijfers.
  const ms = $("#mijn-sync"); if(ms) ms.hidden = true;
  const SYNC = ((window.NBL_DATA && Array.isArray(window.NBL_DATA.te_synchroniseren)) ? window.NBL_DATA.te_synchroniseren : [])
    .filter(c => c.datum && Number(String(c.datum).slice(0,4)) === jaar);
  const SYNCPIL = '<span class="opk opk-sync" title="Volgt zodra de gegevens uit Veiligheidspaspoort binnen zijn">Nog te synchroniseren</span>';
  const syncRijen = SYNC.map(c => `<tr class="syncrow" title="Automatisch binnengekomen via P2000; jouw functie en opkomst volgen na synchronisatie met Veiligheidspaspoort">
      <td>${nlDatKort(c.datum)}<span class="pct">${esc(c.tijd||"")}</span></td>
      <td><span class="prio ${esc(c.prio)}">${esc(c.prio)}</span></td>
      <td>${esc(c.melding||"Alarmering")}${c.ts&&c.veb?' <span class="kw">TS + VEB</span>':c.veb?' <span class="kw">VEB</span>':''}</td>
      <td>${c.straat?esc(c.straat):(c.plaats?"":'<span class="dim">–</span>')}${c.straat&&c.plaats?`<span class="pct">${esc(c.plaats)}</span>`:(c.plaats?esc(c.plaats):"")}</td>
      <td>${SYNCPIL}</td>
      <td class="r">${SYNCPIL}</td>
    </tr>`).join("");
  corr = corr || { toevoegen:[], verwijderen:[] };
  // Handmatige correcties (Excel-leidend):
  //  - verwijderen: VP-regels die niet in de NBL-Excel horen (OBL/buurpost) of een afwijkende status
  //    hebben. Zonder eenheid_id = het hele incident; mét eenheid_id = alleen die ene eenheid-regel.
  //  - toevoegen: Excel-uitrukken die in VP ontbreken, als synthetische regel erbij.
  const wegGid = new Set(), wegKey = new Set();
  for(const v of (corr.verwijderen||[])){
    if(v.eenheid_id!=null) wegKey.add(String(v.gebeurtenis_id)+'|'+String(v.eenheid_id));
    else wegGid.add(String(v.gebeurtenis_id));
  }
  rows = (rows||[]).filter(r=>{
    if(!r.incident) return true;
    const gid = String(r.incident.gebeurtenis_id);
    if(wegGid.has(gid)) return false;
    if(r.eenheid_id!=null && wegKey.has(gid+"|"+String(r.eenheid_id))) return false;
    return true;
  });
  const extra = (corr.toevoegen||[]).map(t=>({
    opkomst:(t.opkomst!=null?t.opkomst:3), rol:t.rol, _handmatig:true, _geentijd:(t.tijd_bekend===false),
    incident:{ gebeurtenis_id:null, begin_op:t.begin_op,
      prioriteit:(t.prioriteit!=null?t.prioriteit:null),
      city_name:t.plaats, street_full:t.straat, object_functie:t.melding, classificatie:null }
  }));
  rows = rows.concat(extra);
  // Dedupliceer alleen ÉCHTE dubbele VP-regels: zelfde incident én zelfde eenheid (voertuig).
  // Een incident dat met twee eenheden uitrukt (bv. 5231 én 5221) geeft twee opkomstregels met
  // verschillende eenheid_id — dat zijn twee uitrukken en blijven dus beide staan. Alleen een
  // exacte herhaling (zelfde incident+eenheid) valt weg, met de hoogste code (uitgerukt>kazerne>niet).
  const RANG = {3:3, 4:2, 1:1};
  const perKey = new Map(); const losse = [];
  for(const r of rows){
    const gid = r.incident && r.incident.gebeurtenis_id;
    if(gid==null || r.eenheid_id==null){ losse.push(r); continue; }  // handmatig of geen eenheid: niet dedupliceren
    const key = gid + "|" + r.eenheid_id;
    const best = perKey.get(key);
    if(!best || (RANG[r.opkomst]||0) > (RANG[best.opkomst]||0)) perKey.set(key, r);
  }
  rows = [...perKey.values(), ...losse];
  // Alleen het lopende jaar, nieuwste eerst.
  rows = rows.filter(r=>r.incident && jaarAms(r.incident.begin_op)===jaar).slice()
    .sort((a,b)=> new Date(b.incident.begin_op||0) - new Date(a.incident.begin_op||0));
  const uitgerukt = rows.filter(r=> r.opkomst===3);
  const opgekomen = rows.filter(r=> r.opkomst===3 || r.opkomst===4);
  const laatste = uitgerukt[0] || opgekomen[0] || rows[0];
  const rolTel = {}; uitgerukt.forEach(r=>{ if(r.rol) rolTel[r.rol]=(rolTel[r.rol]||0)+1; });
  const vaak = Object.entries(rolTel).sort((a,b)=>b[1]-a[1])[0];
  const kpis = [
    ["Uitgerukt "+jaar, uitgerukt.length, "met de TS mee"],
    ["Opgekomen "+jaar, opgekomen.length, "uitgerukt of kazerne"],
    ["Laatste uitruk", laatste?nlDatKort(laatste.incident.begin_op):"–", laatste&&laatste.incident.city_name||""],
    ["Vaakste functie", vaak?kortRol(vaak[0]):"–", vaak?vaak[1]+"×":""],
  ];
  const kp = $("#mijn-kpis"); if(kp) kp.innerHTML = kpis.map(k=>`<div class="kaart kpi"><div class="label">${k[0]}</div><div class="waarde">${k[1]}</div><div class="sub">${k[2]}</div></div>`).join("");
  const bron = $("#mijn-bron"); const body = $("#mijn-body"); if(!body) return;
  if(!rows.length){
    if(bron) bron.textContent = SYNC.length ? SYNC.length+" nog te synchroniseren" : "";
    body.innerHTML = syncRijen || `<tr><td colspan="6" style="color:var(--slate)">Nog geen uitrukken in ${jaar} gekoppeld. Draai de VP-sync, of controleer of je account-mailadres aan je ploeglid (met VP-id) gekoppeld is.</td></tr>`;
    return;
  }
  if(bron) bron.textContent = rows.length+" uitrukken in "+jaar+" · "+uitgerukt.length+" uitgerukt"+(SYNC.length?" · "+SYNC.length+" nog te synchroniseren":"");
  // Incidenten die met meerdere voertuigen uitrukten: markeer per regel het voertuig (TS/VEB),
  // zodat de twee aparte uitrukken van hetzelfde incident niet als dubbeling ogen.
  const perGid = new Map(); rows.forEach(r=>{ const g=r.incident&&r.incident.gebeurtenis_id; if(g!=null) perGid.set(g,(perGid.get(g)||0)+1); });
  const voertuig = r=>{ const i=r.incident, arr=i&&Array.isArray(i.eenheden)?i.eenheden:null; if(!arr||r.eenheid_id==null) return "";
    const u=arr.find(e=>String(e.id)===String(r.eenheid_id)); const nm=u&&String(u.eenheid_naam||""); if(!nm) return "";
    if(/5231$/.test(nm)) return "TS"; if(/5221$/.test(nm)) return "VEB"; return ""; };
  body.innerHTML = syncRijen + rows.map(r=>{ const i=r.incident, dt=new Date(i.begin_op), isUit = r.opkomst===3, hm = !!r._handmatig;
    const g=i&&i.gebeurtenis_id; const vt=(g!=null&&perGid.get(g)>1)?voertuig(r):"";
    const mld = (i.object_functie && i.object_functie!=="Onbekend") ? i.object_functie : (i.classificatie || "Melding");
    const loc = `${esc(i.street_full||"–")}${i.city_name?`<span class="pct">${esc(i.city_name)}</span>`:""}`;
    const tijd = (hm && r._geentijd) ? "" : `<span class="pct">${dt.toLocaleTimeString("nl-NL",{hour:"2-digit",minute:"2-digit"})}</span>`;
    const prio = (i.prioriteit!=null && i.prioriteit!=="") ? `<span class="prio P${i.prioriteit}">P${i.prioriteit}</span>` : '<span class="dim">–</span>';
    return `<tr class="${isUit?"":"nietmee"}${hm?" hmrow":""}"${hm?' title="Handmatig aangevuld uit de opkomstdatabase (zie toelichting onderaan)"':""}>
      <td>${nlDatKort(i.begin_op)}${tijd}</td>
      <td>${prio}</td>
      <td>${esc(kortMelding(mld))}${vt?` <span class="kw">${vt}</span>`:""}</td>
      <td>${loc}</td>
      <td>${isUit ? esc(kortRol(r.rol)) : '<span class="dim">–</span>'}</td>
      <td class="r"><span class="opk opk${r.opkomst}">${OPKOMST_LABEL[r.opkomst]||("code "+r.opkomst)}</span></td>
    </tr>`; }).join("");
}

window.NBLDash = { teken, tekenGrafieken, renderMijn, renderBeschikbaarheid };
})();
