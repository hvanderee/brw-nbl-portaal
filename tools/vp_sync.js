/* === Veiligheidspaspoort -> Ploegportaal sync ===
   Plak dit in de Console (F12) terwijl je in VP bent ingelogd, en Enter.
   Klik daarna even naar een ander menu en terug (zodat de token wordt opgevangen).
   De token blijft in je browser; alleen incident- en opkomstgegevens gaan naar het portaal. */
const CFG = {
  CONC: 6,     // gelijktijdige detail-ophalingen
};
(() => {
  if (window.__vpsync) return alert('Sync draait al.');
  window.__vpsync = true;
  const C = { h: null };
  const ov = document.createElement('div');
  ov.style.cssText = 'position:fixed;top:10px;right:10px;z-index:99999;background:#111;color:#fff;padding:12px 16px;border-radius:8px;font:13px/1.4 sans-serif;max-width:340px';
  document.body.appendChild(ov);
  const log = t => { ov.textContent = t; };

  const of = window.fetch;
  const take = get => {
    const a = get('authorization');
    if (a) { C.h = { Authorization: a, Accept: 'application/json' };
      for (const k of ['x-client-id', 'x-client-version', 'content-language']) { const v = get(k); if (v) C.h[k] = v; } }
  };
  window.fetch = function (u, o) {
    try { const hs = o && o.headers; if (hs) { let g;
      if (typeof hs.get === 'function') g = k => hs.get(k);
      else { const l = {}; for (const k in hs) l[k.toLowerCase()] = hs[k]; g = k => l[k]; }
      take(g); } } catch (e) {}
    return of.apply(this, arguments);
  };
  const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function () { this.__h = {}; return oo.apply(this, arguments); };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) { try { this.__h[k.toLowerCase()] = v; take(kk => this.__h[kk]); } catch (e) {} return os.apply(this, arguments); };
  const restore = () => { window.fetch = of; XMLHttpRequest.prototype.open = oo; XMLHttpRequest.prototype.setRequestHeader = os; };

  log('Klik nu naar een ander menu en terug…');
  let n = 0;
  const t = setInterval(() => { n++;
    if (C.h) { clearInterval(t); restore(); run(); }
    else if (n >= 75) { clearInterval(t); restore(); window.__vpsync = false; log('Geen aanroep gezien. Klik een menu aan en start opnieuw.'); }
  }, 400);

  async function run() {
    try {
      const g = u => of(u, { headers: C.h }).then(r => r.json());
      const lijst = R => Array.isArray(R) ? R : (R.data || R.items || R.results || R.value || []);
      const totaal = R => {
        for (const k of ['total', 'totalCount', 'totaal', 'count', 'recordsTotal', 'totalRecords']) {
          if (R && typeof R[k] === 'number') return R[k];
          if (R && R.paging && typeof R.paging[k] === 'number') return R.paging[k];
        }
        return null;
      };
      log('Incidenten ophalen…');
      // gebeurtenis_id in de lijst IS het interne id; nummer is het volgnummer. De lijst is recent-eerst
      // gesorteerd, dus we stoppen zodra we een ouder jaar bereiken. VP accepteert niet overal 'skip',
      // dus we ontdekken zelf welke paginering werkt (skip / page / offset).
      const HUIDIG = new Date().getFullYear();
      // Ondergrens: 1 januari van dit jaar, maar altijd minstens de laatste 60 dagen. Zo komen
      // uitrukken van eind december na de jaarwisseling ook nog mee (dubbele worden in de database overgeslagen).
      const GRENS = new Date(Math.min(new Date(HUIDIG, 0, 1).getTime(), Date.now() - 60 * 864e5));
      const seen = new Set();
      const ids = [];
      let klaar = false, paginatie_dbg = null;
      const firstOf = arr => (arr && arr[0]) ? (arr[0].gebeurtenis_id || arr[0].id) : null;
      // voegt een pagina toe; returnt aantal nieuwe ids; zet klaar=true bij een ouder jaar
      const voegToe = arr => { let n = 0; for (const x of arr) {
          if (x.begin_op && new Date(x.begin_op) < GRENS) { klaar = true; continue; }
          const gid = x.gebeurtenis_id || x.id; if (gid && !seen.has(gid)) { seen.add(gid); ids.push(gid); n++; } }
        return n; };
      const sz = 25;
      const strategieen = [
        sk => '?take=' + sz + '&skip=' + sk,
        sk => '?take=' + sz + '&page=' + (Math.floor(sk / sz) + 1),
        sk => '?pageSize=' + sz + '&page=' + (Math.floor(sk / sz) + 1),
        sk => '?limit=' + sz + '&offset=' + sk,
      ];
      // pagina 1
      let R = await g('/api/incidenten/incidenten?take=' + sz + '&skip=0');
      let arr = lijst(R); const eerste1 = firstOf(arr);
      voegToe(arr); log('Incidenten sinds ' + GRENS.toLocaleDateString('nl-NL') + '… ' + ids.length);
      // werkende strategie zoeken (pagina 2 moet ánder eerste id geven)
      let strat = null;
      if (!klaar && arr.length >= sz) {
        for (const s of strategieen) {
          try { const R2 = await g('/api/incidenten/incidenten' + s(sz)); const a2 = lijst(R2);
            if (a2.length && firstOf(a2) !== eerste1) { strat = s; paginatie_dbg = s(sz); voegToe(a2); log('Incidenten sinds ' + GRENS.toLocaleDateString('nl-NL') + '… ' + ids.length); break; }
          } catch (e) {}
        }
      }
      // doorpagineren met de gevonden strategie
      if (strat && !klaar) {
        let sk = sz * 2, rondes = 0;
        while (!klaar && rondes++ < 200) {
          const Rn = await g('/api/incidenten/incidenten' + strat(sk)); const an = lijst(Rn);
          if (!an.length) break;
          const voor = ids.length; voegToe(an);
          log('Incidenten sinds ' + GRENS.toLocaleDateString('nl-NL') + '… ' + ids.length);
          if (ids.length === voor) break;        // niets nieuws meer
          if (an.length < sz) break;             // laatste pagina
          sk += sz;
        }
      }
      if (!ids.length) { log('Geen incidenten gevonden.'); window.__vpsync = false; return; }
      const details = []; let done = 0, eenhDebug = null, winBouwer = null;
      // Haal de ingezette eenheden uit een respons (plural: obj.ingezette_eenheden; singular: result.ingezette_eenheden).
      const haalEenh = (ej) => { if (!ej) return null; const r = ej.result || ej.data || ej; const o = Array.isArray(r) ? r[0] : r; return o && o.ingezette_eenheden; };
      // Mogelijke manieren om de eenheden op te vragen — we gebruiken de eerste die werkt.
      const bouwers = [
        id => '/api/incidenten/incidenten/' + id + '?columns=ingezette_users,ingezette_eenheden',
        id => '/api/incidenten/incidenten/' + id + '?columns=ingezette_eenheden',
        id => '/api/incidenten/incident/' + id + '?columns[]=ingezette_eenheden&columns[]=ingezette_users&columns[]=ingezette_ploegen&columns[]=opkomst_status&columns[]=modified_on',
      ];
      const queue = ids.slice();
      const worker = async () => { while (queue.length) { const id = queue.shift();
        try { const d = await g('/api/incidenten/incidenten/' + id + '?columns=ingezette_users');
          const inc = (d && d.data) ? d.data : d; const obj = Array.isArray(inc) ? inc[0] : inc;
          if (obj) {
            obj.__eenheden = [];
            const teProberen = winBouwer ? [winBouwer] : bouwers;
            const dbg = [];
            for (const b of teProberen) {
              const url = b(id);
              try {
                const resp = await of(url, { headers: C.h });
                const raw = await resp.text(); let ej = null; try { ej = JSON.parse(raw); } catch (pe) {}
                const got = haalEenh(ej);
                dbg.push({ url: url.replace(/\?.*/, '?' + url.split('?')[1].slice(0, 45)), status: resp.status, eenheden: Array.isArray(got) ? got.length : 'geen', raw: Array.isArray(got) ? undefined : raw.slice(0, 160) });
                if (Array.isArray(got) && got.length) { obj.__eenheden = got; winBouwer = b; break; }
              } catch (e2) { dbg.push({ url, error: String(e2) }); }
            }
            if (!eenhDebug) eenhDebug = dbg;
            details.push(obj);
          }
        } catch (e) {} done++; if (done % 10 === 0) log('Details ' + done + '/' + ids.length + '…'); } };
      await Promise.all(Array.from({ length: CFG.CONC }, worker));

      const incidenten = details.map(d => ({
        gebeurtenis_id: d.gebeurtenis_id, nummer: d.nummer, begin_op: d.begin_op, einde_op: d.einde_op,
        prioriteit: d.prioriteit != null ? String(d.prioriteit) : null, street_full: d.street_full, zip_code: d.zip_code,
        city_name: d.city_name, object_functie: d.object_functie_name, classificatie: d.meldings_classificatie_1,
        sub_classificatie: d.meldings_classificatie_2 || null,
        afsluitstatus: d.afsluitstatus_brw, soort_afsluiting: d.brw_soort_afsluiting, vak_nummer: d.vak_nummer,
        opkomst_status: d.opkomst_status,
        eenheden: (d.__eenheden || []).map(e => ({
          id: e.id, eenheid_naam: e.eenheid_naam, soort: e.soort, inzet_rol: e.inzet_rol, kazerne_naam: e.kazerne_naam,
          alarm: e.alarm, uitgerukt: e.uitgerukt, ter_plaatse: e.ter_plaatse, ingerukt: e.ingerukt, beschikbaar: e.beschikbaar, terug: e.terug,
        })),
      }));
      const opkomst = [];
      for (const d of details) for (const u of (d.ingezette_users || [])) opkomst.push({
        id: u.id, gebeurtenis_id: d.gebeurtenis_id, user_id: u.user_id, user_name: u.user_name, opkomst: u.opkomst,
        rol: u.repressieve_functie_name, eenheid_id: u.eenheid_id, uitgerukt_op: u.uitgerukt_op, terug_op: u.terug_op,
      });

      // Verdeling van de subtypen (hoofd › sub) — handig om te controleren dat het Meldingstypen-overzicht klopt.
      const __sub_counts = {};
      for (const d of details) { const k = (d.meldings_classificatie_1 || '?') + ' › ' + (d.meldings_classificatie_2 || '(leeg)'); __sub_counts[k] = (__sub_counts[k] || 0) + 1; }

      // VP blokkeert een directe verbinding met het portaal (CSP), dus we schrijven het resultaat
      // naar een bestand. Dat bestand upload je daarna in het portaal onder Beheer → VP-import.
      const blob = new Blob([JSON.stringify({ incidenten, opkomst, __version: 'v6-subtype', __eenheden_debug: eenhDebug, __paginatie: paginatie_dbg, __sub_counts })], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'vp_sync.json'; a.click();
      log('Klaar! ' + incidenten.length + ' incidenten, ' + opkomst.length + ' opkomst-regels. Bestand vp_sync.json gedownload — upload dit in het portaal onder Beheer → VP-import.');
    } catch (e) { log('Fout: ' + e); }
    window.__vpsync = false;
  }
})();
