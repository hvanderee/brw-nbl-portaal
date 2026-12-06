"""
Haalt de actuele bezetting van post Nieuw-Beijerland op uit Pre-Com
en schrijft geaggregeerde cijfers (aantallen per functie) naar bezetting.js.
Daarnaast — met akkoord van de ploeg — de namen van wie op dít moment per functie
beschikbaar staat ("Status nu"): nu_namen. Geen historie van namen, alleen de actuele stand.
 
Inloggegevens komen uit omgevingsvariabelen (in GitHub: Settings > Secrets):
  PRECOM_USER, PRECOM_PASS
Optioneel: PRECOM_GROUP_ID (standaard 4915), PRECOM_DAGEN (standaard 28)
"""
import json, os, sys, re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from html.parser import HTMLParser
import requests
 
BASIS = "https://portal.pre-com.nl/PreCom/"
TZ = ZoneInfo("Europe/Amsterdam")
GROEP = int(os.environ.get("PRECOM_GROUP_ID", "4915"))
NODE = os.environ.get("PRECOM_NODE_ID", "2123")      # post Nieuw-Beijerland in de Pre-Com-boom
MODULE = os.environ.get("PRECOM_MODULE_ID", "79")    # module 'Bezetting'
DAGEN = int(os.environ.get("PRECOM_DAGEN", "7"))   # heatmap-voorspeller: max een week vooruit
UIT = os.environ.get("PRECOM_OUTPUT", "bezetting.js")
 
 
class LoginForm(HTMLParser):
    """Verzamelt verborgen velden (zoals een verificatietoken) uit het loginformulier."""
    def __init__(self):
        super().__init__(); self.velden = {}; self.in_form = False
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "form" and "Login" in (a.get("action") or "") or a.get("id") == "frmLogin":
            self.in_form = True
        if tag == "input" and a.get("type") == "hidden" and a.get("name"):
            if self.in_form or a["name"] == "__RequestVerificationToken":
                self.velden.setdefault(a["name"], a.get("value", ""))
    def handle_endtag(self, tag):
        if tag == "form": self.in_form = False
 
 
def fout(msg):
    print("FOUT:", msg); sys.exit(1)
 
 
def inloggen(s):
    gebruiker, wachtwoord = os.environ.get("PRECOM_USER"), os.environ.get("PRECOM_PASS")
    if not gebruiker or not wachtwoord:
        fout("PRECOM_USER en/of PRECOM_PASS ontbreken (zet ze in GitHub Secrets).")
    r = s.get(BASIS + "Account/Login", timeout=30); r.raise_for_status()
    p = LoginForm(); p.feed(r.text)
    data = dict(p.velden); data.update({"UserName": gebruiker, "Password": wachtwoord})
    r = s.post(BASIS + "Account/PostLogin", data=data, timeout=30,
               headers={"X-Requested-With": "XMLHttpRequest", "Referer": BASIS + "Account/Login"})
    r.raise_for_status()
    try:
        j = r.json()
    except ValueError:
        fout(f"Onverwacht antwoord bij inloggen (HTTP {r.status_code}).")
    if not (j.get("Succesfully") or j.get("Successfully")):
        fout("Inloggen mislukt: " + str(j.get("Message") or "controleer gebruikersnaam/wachtwoord."))
    # Pre-Com onthoudt per sessie welke post en module geselecteerd zijn; zonder deze stap geeft
    # het bezettingsoverzicht 403.
    xhr = {"X-Requested-With": "XMLHttpRequest", "Referer": BASIS}
    s.get(BASIS, timeout=30)
    for pad in (f"Navigation/NavigateToNode?nodeId={NODE}", f"Navigation/NavigateToModule?moduleId={MODULE}",
                "Occupancy/Overview", f"Occupancy/GetVehicles?groupId={GROEP}"):
        r = s.get(BASIS + pad, headers=xhr, timeout=30)
        if r.status_code >= 400:
            fout(f"Stap {pad.split('?')[0]} gaf HTTP {r.status_code}.")
 
 
def bezetting(s, datums):
    data = [("groupId", str(GROEP))] + [("selectedDates[]", d.strftime("%Y-%m-%d")) for d in datums]
    r = s.post(BASIS + "Occupancy/GetOccupancy", data=data, timeout=60,
               headers={"X-Requested-With": "XMLHttpRequest", "Referer": BASIS})
    if r.status_code == 403:
        fout("Pre-Com weigert het bezettingsoverzicht (403). Controleer PRECOM_NODE_ID/PRECOM_MODULE_ID.")
    r.raise_for_status()
    if "json" not in r.headers.get("Content-Type", ""):
        fout("Geen JSON terug van Pre-Com (sessie verlopen of geen rechten op deze groep?).")
    return r.json()
 
 
def slot_index(k):
    k = k.rjust(4, "0"); return int(k[:2]) * 4 + int(k[2:]) // 15
 
 
# DetailsOccupancy is HTML met per functie (<li class="staffing-item" data-function-id=..>) een
# lijst roosterleden (<ul class='stuff'> met per lid een <li>). Per lid markeren
# .marked-line.red/.orange de vensters (left%/width%) waarin iemand afgemeld staat. Iemand telt NU
# als beschikbaar wanneer de huidige tijd (now_pct, % van het etmaal) in géén van die vensters valt.
# Dit reproduceert exact de tellingen uit AvailablePeople/DayCounters en levert de namen erbij.
_DETAIL_FUNCS = {1: "Bevelvoerder", 333: "Chauffeur TS", 219: "Manschap", 100: "Asp. Manschap"}
 
def parse_namen_nu(html, now_pct):
    out = {}
    if not html:
        return out
    funcs = [(m.start(), int(m.group(1))) for m in re.finditer(r'data-function-id=["\']?(\d+)', html)]
    for idx, (pos, fid) in enumerate(funcs):
        label = _DETAIL_FUNCS.get(fid)
        if not label:
            continue
        end = funcs[idx + 1][0] if idx + 1 < len(funcs) else len(html)
        block = html[pos:end]
        persons = [(pm.start(), pm.group(1))
                   for pm in re.finditer(r"stuff-title['\"]\s+title=['\"]([^'\"]+)['\"]", block)]
        namen = []
        for k, (ppos, naam) in enumerate(persons):
            pend = persons[k + 1][0] if k + 1 < len(persons) else len(block)
            seg = block[ppos:pend]
            # Beschikbaarheid nu. De basisbalk bepaalt de standaard:
            #   stuff-line green  -> standaard beschikbaar (met rode/oranje vensters = afgemeld)
            #   stuff-line red    -> standaard niet beschikbaar (met groene vensters = juist wél beschikbaar)
            # Elk markeer-venster (green/red/orange) dat NU loopt overschrijft de stand voor dat moment.
            # Dit reproduceert exact Pre-Com's eigen telling (AvailablePeople/TotalsOccupancy).
            bm = re.search(r"stuff-line([^'\"]*)['\"]", seg)
            avail = bool(bm) and ("green" in bm.group(1))
            for sm in re.finditer(r"marked-line\s+(green|red|orange)[^'\"]*['\"][^>]*style=['\"]([^'\"]+)['\"]", seg):
                kleur, style = sm.group(1), sm.group(2)
                lm = re.search(r"left:\s*([\d.]+)%", style)
                wm = re.search(r"width:\s*([\d.]+)%", style)
                if lm and wm:
                    L, W = float(lm.group(1)), float(wm.group(1))
                    if L <= now_pct < L + W:
                        avail = (kleur == "green")
            if avail:
                namen.append(re.sub(r"\s+", " ", naam).strip())
        out[label] = namen
    return out
 
 
def main():
    nu = datetime.now(TZ); vandaag = nu.date()
    s = requests.Session(); s.headers["User-Agent"] = "NBL-portaal/1.0 (bezettingsoverzicht)"
    inloggen(s)
 
    # 1. Actuele stand
    j = bezetting(s, [vandaag])
    totals = sorted(j.get("TotalsOccupancy") or [], key=lambda t: t.get("OrderBy", 0))
    if not totals:
        fout("Geen functies gevonden in Pre-Com-antwoord.")
    functies = [{"id": t["ServiceFunctionID"], "label": t["Label"], "beschikbaar": t["Available"],
                 "nodig": t["Necessary"], "totaal": t["Configured"]} for t in totals]
    ts = {f["id"]: f["nodig"] for f in functies if f["nodig"] > 0}
 
    # Streefsterkte (volwaardige TS) en aspirant, op functielabel — los van Pre-Com's 'nodig' (= ondergrens).
    # Ondergrens = 4 (bevelvoerder, chauffeur, 2 manschappen), komt uit Pre-Com (nodig).
    # Streefsterkte = 6 (bevelvoerder, chauffeur, 4 manschappen); volledig = streefsterkte + 1 aspirant.
    STREEF = {"Bevelvoerder": 1, "Chauffeur TS": 1, "Manschap": 4}
    ASP = {"Asp. Manschap": 1, "Asp. manschap": 1}
    labels = {f["id"]: f["label"] for f in functies}
    streef = {fid: STREEF[labels[fid]] for fid in labels if labels[fid] in STREEF}
    asp = {fid: ASP[labels[fid]] for fid in labels if labels[fid] in ASP}
    for f in functies:
        f["streef"] = STREEF.get(f["label"], ASP.get(f["label"], 0))
    volg = set(ts) | set(streef) | set(asp)
 
    # functie-id's voor de bezettingsgraad (5 niveaus)
    id_bev = next((f["id"] for f in functies if f["label"] == "Bevelvoerder"), None)
    id_chf = next((f["id"] for f in functies if f["label"] == "Chauffeur TS"), None)
    id_man = next((f["id"] for f in functies if f["label"] == "Manschap"), None)
    id_asp = next((f["id"] for f in functies if f["label"] in ("Asp. Manschap", "Asp. manschap")), None)
    # m = aantal beschikbare koppen (manschap-telling ≈ totaal, want iedereen is manschap);
    # b/c = of er minstens 1 bevelvoerder resp. chauffeur tussen zit.
    # 0 onvoldoende 1 ondergrens(4) 2 krap(5) 3 volwaardig(6) 4 volledig(6+asp)
    def tier_van(b, c, m, a):
        return 0 if (b < 1 or c < 1 or m < 4) else 1 if m == 4 else 2 if m == 5 else (4 if a >= 1 else 3)
    _tlab = ["Onvoldoende", "Ondergrens · 4", "Krap · 5", "Volwaardig · 6", "Volledig · 6 + aspirant"]
    # Huidige bezettingsgraad uit de actuele stand (vandaag-snapshot)
    _besch = {f["id"]: f["beschikbaar"] for f in functies}
    _av_nu = lambda fid: _besch.get(fid, 0) if fid else 0
    _nu_t = tier_van(_av_nu(id_bev), _av_nu(id_chf), _av_nu(id_man), _av_nu(id_asp))
    nu_tier = {"tier": _nu_t, "label": _tlab[_nu_t], "koppen": _av_nu(id_man), "aspirant": _av_nu(id_asp)}
    # Wie staat er nú per functie beschikbaar (Status nu) — uit DetailsOccupancy.
    _now_pct = (nu.hour * 60 + nu.minute) / 1440 * 100
    # De naam-parse hierboven reproduceert exact Pre-Com's eigen telling (gevalideerd tegen de
    # live DetailsOccupancy/TotalsOccupancy), dus namen en aantallen kloppen per definitie met elkaar.
    nu_namen = parse_namen_nu(j.get("DetailsOccupancy") or "", _now_pct)
 
    # 2. Vooruitblik: per kwartier of de TS de komende periode op ondergrens én op streefsterkte kan uitrukken
    toekomst = [vandaag + timedelta(days=i) for i in range(0, DAGEN)]
    ok = [[0] * 24 for _ in range(7)]; tot = [[0] * 24 for _ in range(7)]   # ondergrens
    ok_s = [[0] * 24 for _ in range(7)]                                      # streefsterkte
    ok_f = {fid: 0 for fid in streef}; n_slots = 0        # dekking per rol: t.o.v. de STREEFSTERKTE
    som_f = {fid: [[0] * 24 for _ in range(7)] for fid in streef}   # gem. beschikbaar per rol, per weekdag/uur
    n_ond = n_str = n_sas = 0                                                # kwartieren die elke sterkte halen
    tier_tot = [0, 0, 0, 0, 0]                                               # kwartieren per niveau (komende week)
    tier_tot_vandaag = [0, 0, 0, 0, 0]                                       # kwartieren per niveau (vandaag)
    tier_som = [[0] * 24 for _ in range(7)]                                  # som van niveaus per weekdag/uur
    tier_min = [[9] * 24 for _ in range(7)]                                  # laagste niveau per weekdag/uur (slechtste kwartier)
    kw_reeks = []                                                            # per kwartier: (datum, weekdag, slot, tier, bezet, {fid:beschikbaar}) — voor 'eerstvolgende tekort'
    _vandaag_yy = vandaag.strftime("%y%m%d")
    for i in range(0, len(toekomst), 7):
        blok = bezetting(s, toekomst[i:i + 7])
        per_dag = {}
        for item in blok.get("AvailablePeople") or []:
            fid, dag = item.get("ServiceFunctionID"), item.get("DateOfDay")
            if fid in volg and dag:
                per_dag.setdefault(dag, {})[fid] = {slot_index(c["K"]): c["V"] for c in item.get("DayCounters", [])}
        for dag, fcounts in per_dag.items():
            d = datetime.strptime(dag, "%y%m%d"); wd = d.weekday()
            for slot in range(96):
                av = lambda fid: fcounts.get(fid, {}).get(slot, 0)
                # Ondergrens = 4 koppen met minstens 1 bevelvoerder en 1 chauffeur (= niveau >= 1).
                # Niet Pre-Com's 'nodig' (Manschap 2): daar telt iedereen als manschap, dus 3 man zou al 'genoeg' zijn.
                t = tier_van(av(id_bev) if id_bev else 0, av(id_chf) if id_chf else 0,
                             av(id_man) if id_man else 0, av(id_asp) if id_asp else 0)
                bezet   = t >= 1
                bezet_s = bool(streef) and all(av(fid) >= n for fid, n in streef.items())
                bezet_a = bezet_s and all(av(fid) >= n for fid, n in asp.items())
                tot[wd][slot // 4] += 1
                ok[wd][slot // 4] += bezet
                ok_s[wd][slot // 4] += bezet_s
                n_slots += 1; n_ond += bezet; n_str += bezet_s; n_sas += bezet_a
                for fid, n in streef.items():
                    if av(fid) >= n:
                        ok_f[fid] += 1
                    som_f[fid][wd][slot // 4] += av(fid)
                tier_tot[t] += 1; tier_som[wd][slot // 4] += t
                if t < tier_min[wd][slot // 4]: tier_min[wd][slot // 4] = t
                if dag == _vandaag_yy: tier_tot_vandaag[t] += 1
                kw_reeks.append((d.date(), wd, slot, t, bezet, {fid: av(fid) for fid in streef}))
    heatmap        = [[round(100 * ok[d][u] / tot[d][u]) if tot[d][u] else None for u in range(24)] for d in range(7)]
    heatmap_streef = [[round(100 * ok_s[d][u] / tot[d][u]) if tot[d][u] else None for u in range(24)] for d in range(7)]
    heatmap_tier   = [[round(10 * tier_som[d][u] / tot[d][u]) / 10 if tot[d][u] else None for u in range(24)] for d in range(7)]
    heatmap_min    = [[tier_min[d][u] if tot[d][u] else None for u in range(24)] for d in range(7)]   # slechtste kwartier per uur: één dip onder de ondergrens kleurt het hele uur
    alle_ok = sum(map(sum, ok)); alle = sum(map(sum, tot))
    # Dekking per functie over de hele periode t.o.v. de STREEFSTERKTE (vol: 1 bevelvoerder,
    # 1 chauffeur, 4 manschappen); de laagste is de 'smalste schakel' — zo zie je welke rol de
    # volwaardige bezetting tegenhoudt (meestal Manschap, i.p.v. altijd 100% op de ondergrens).
    dekking_per_rol = sorted(
        ({"label": labels.get(fid, str(fid)), "pct": round(100 * ok_f[fid] / n_slots), "eis": streef[fid]} for fid in streef),
        key=lambda r: r["pct"]) if n_slots else []
    # Gemiddeld aantal beschikbaar per rol, per weekdag/uur — om bij de krapste momenten te tonen
    # welke functie(s) dan tekortkomen t.o.v. de streefsterkte.
    heatmap_rol = {labels[fid]: {"eis": streef[fid],
                   "grid": [[round(som_f[fid][d][u] / tot[d][u], 1) if tot[d][u] else None for u in range(24)] for d in range(7)]}
                   for fid in streef}
    pct = lambda x: round(100 * x / n_slots) if n_slots else None
    sterkte = {
        "ondergrens": {"eis": 4, "pct": pct(n_ond)},
        "streef":     {"eis": 6, "pct": pct(n_str)},
        "streef_asp": {"eis": 7, "pct": pct(n_sas)},
    }
    _nv = sum(tier_tot_vandaag)
    _pctv = lambda x: round(100 * x / _nv) if _nv else None
    tier_verdeling = [{"tier": i, "label": _tlab[i], "pct": _pctv(n)} for i, n in enumerate(tier_tot_vandaag)]
 
    # Eerstvolgende moment (per KWARTIER) dat de post ONDER de ondergrens zakt (niet 'op' de ondergrens).
    # Per uur middelt een dip weg ("precies ondergrens"); per kwartier pakken we hem wel.
    ONDER = {fid: n for fid, n in ((id_bev, 1), (id_chf, 1), (id_man, 4)) if fid}   # eigen ondergrens: 4 koppen incl. bev + chf
    kw_reeks.sort(key=lambda r: (r[0], r[2]))
    # Alleen vanaf nu: kwartieren van vandaag die al voorbij zijn tellen niet mee.
    _nu_slot = (nu.hour * 60 + nu.minute) // 15
    kw_reeks = [r for r in kw_reeks if not (r[0] == vandaag and r[2] < _nu_slot)]
    _hhmm = lambda sl: f"{sl // 4:02d}:{(sl % 4) * 15:02d}"
    # Alle tekort-vensters komende week: aaneengesloten kwartieren onder de ondergrens, per dag.
    tekorten = []
    _k = 0
    while _k < len(kw_reeks):
        if kw_reeks[_k][4]:
            _k += 1; continue
        _d0 = kw_reeks[_k][0]; _j = _k
        while _j < len(kw_reeks) and (not kw_reeks[_j][4]) and kw_reeks[_j][0] == _d0:
            _j += 1
        _win = kw_reeks[_k:_j]
        _func = []
        for fid in ONDER:
            _mn = min(w[5].get(fid, 0) for w in _win)
            _eis = ONDER[fid]
            _func.append({"lab": labels.get(fid, str(fid)), "mn": _mn, "eis": _eis, "kort": _mn < _eis})
        _tier = min(w[3] for w in _win)
        tekorten.append({"datum": _d0.isoformat(), "wd": _win[0][1], "van": _hhmm(_win[0][2]), "tot": _hhmm(_win[-1][2] + 1),
                         "tier": _tier, "label": _tlab[_tier], "functies": _func})
        _k = _j
    eerst_tekort = tekorten[0] if tekorten else None

    uit = {
        "bron": "Pre-Com",
        "bijgewerkt": nu.strftime("%Y-%m-%dT%H:%M"),
        "functies": functies,
        "ts_bezet_pct": round(100 * alle_ok / alle) if alle else None,
        "periode_dagen": DAGEN,
        "nu_tier": nu_tier,
        "nu_namen": nu_namen,
        "heatmap": heatmap,
        "heatmap_streef": heatmap_streef,
        "heatmap_tier": heatmap_tier,
        "heatmap_min": heatmap_min,
        "tier_verdeling": tier_verdeling,
        "sterkte": sterkte,
        "dekking_per_rol": dekking_per_rol,
        "heatmap_rol": heatmap_rol,
        "eerst_tekort": eerst_tekort,
        "tekorten": tekorten,
    }
    with open(UIT, "w", encoding="utf-8") as fh:
        fh.write("/* Automatisch gegenereerd uit Pre-Com. Niet handmatig bewerken. */\n")
        fh.write("window.NBL_BEZETTING = " + json.dumps(uit, ensure_ascii=False) + ";\n")
    print("OK:", ", ".join(f"{f['label']} {f['beschikbaar']}/{f['nodig']}" for f in functies),
          f"| ondergrens {sterkte['ondergrens']['pct']}% · streefsterkte {sterkte['streef']['pct']}%"
          f" · +asp {sterkte['streef_asp']['pct']}% over {DAGEN} dagen")
 
 
if __name__ == "__main__":
    main()
 
