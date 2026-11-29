"""Read-only access to the Kelmarsh Task 1 knowledge graph, through SPARQL.

The graph, the checks and the queries belong to the course project `kelmarsh_kg`
(default: the sibling folder ../kelmarsh_kg, or the folder in KELMARSH_KG_DIR).
This module never changes that project. It loads the project's RDF version of the graph
(output/rdf/kelmarsh_task1.nt.gz + rdf/ontology.ttl) into an in-memory Oxigraph store and
answers every data request with a SPARQL query; Q1-Q3 run the project's own query files
(rdf/queries/*.rq). It also reads the project's check reports and source CSV files.
"""
from __future__ import annotations

import csv
import importlib
import json
import math
import os
import re
import sys
import threading
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path

from app.paths import BASE_DIR

def _find_kg_dir() -> Path:
    """KELMARSH_KG_DIR, or the course project next to this folder: the local folder name
    `kelmarsh_kg` or the name of a fresh clone, `kelmarsh-wind-farm-kg`."""
    if os.environ.get("KELMARSH_KG_DIR"):
        return Path(os.environ["KELMARSH_KG_DIR"])
    for name in ("kelmarsh_kg", "kelmarsh-wind-farm-kg"):
        if (BASE_DIR.parent / name / "queries.py").exists():
            return BASE_DIR.parent / name
    return BASE_DIR.parent / "kelmarsh-wind-farm-kg"


KG_DIR = _find_kg_dir().resolve()

_lock = threading.Lock()
_store = None
_modules = None
_rdf_modules = None


class KGUnavailable(RuntimeError):
    """The kelmarsh_kg project or its saved graph cannot be found."""


# ---------------------------------------------------------------- loading
def modules():
    """Import kg_common and queries from the kelmarsh_kg project (once)."""
    global _modules
    if _modules is None:
        if not (KG_DIR / "queries.py").exists():
            raise KGUnavailable(f"kelmarsh_kg not found at {KG_DIR}; set KELMARSH_KG_DIR")
        if str(KG_DIR) not in sys.path:
            sys.path.insert(0, str(KG_DIR))
        _modules = (importlib.import_module("kg_common"), importlib.import_module("queries"))
    return _modules


def rdf_modules():
    """Import kg_rdf (namespaces, store, query files) and sparql_queries from kelmarsh_kg (once)."""
    global _rdf_modules
    if _rdf_modules is None:
        modules()
        if not (KG_DIR / "kg_rdf.py").exists():
            raise KGUnavailable(f"{KG_DIR} has no RDF version (kg_rdf.py); update the kelmarsh-wind-farm-kg clone")
        _rdf_modules = (importlib.import_module("kg_rdf"), importlib.import_module("sparql_queries"))
    return _rdf_modules


def rdf_store():
    """The RDF graph in an in-memory Oxigraph SPARQL store, loaded on first use (about 6 s).
    Without the RDF file (an older clone), it is exported once from the saved graph."""
    global _store
    if _store is None:
        with _lock:
            if _store is None:
                kg_rdf, _ = rdf_modules()
                if not kg_rdf.NT_EXPORT.exists():
                    kg_common, _ = modules()
                    try:
                        kg_rdf.write_ntriples(kg_common.load_graph())
                    except FileNotFoundError as exc:
                        raise KGUnavailable(f"{exc}. Run `python build.py` in {KG_DIR}.") from exc
                _store = kg_rdf.open_store()
    return _store


def sparql(query: str) -> list[dict]:
    """Run a SELECT query (the standard prefixes are added) and return rows of Python values."""
    kg_rdf, _ = rdf_modules()
    return kg_rdf.select(rdf_store(), query)


def lit(value) -> str:
    """A Python value as a SPARQL literal (strings are escaped)."""
    kg_rdf, _ = rdf_modules()
    return kg_rdf.sparql_literal(value)


def _dt(value: str) -> str:
    """xsd:dateTime of the RDF graph ('2021-02-05T08:33:07Z') -> '2021-02-05 08:33:07' (UTC)."""
    return value.replace("T", " ").rstrip("Z")


def warm_up():
    """Load the RDF store in a background thread so the first page is fast."""
    def _load():
        try:
            rdf_store()
            for n in scope_turbines():
                loaded_days(n)
        except Exception:      # reported by the API on the first request
            pass
    threading.Thread(target=_load, daemon=True).start()


def is_loaded() -> bool:
    return _store is not None


def _out(*parts) -> Path:
    return KG_DIR.joinpath("output", *parts)


def _clean(value):
    """JSON-safe value (NaN -> None)."""
    if isinstance(value, float) and math.isnan(value):
        return None
    return value


def _records(df):
    return [{k: _clean(v) for k, v in row.items()} for row in df.to_dict("records")]


# ---------------------------------------------------------------- overview
@lru_cache(maxsize=1)
def build_summary() -> dict:
    return json.loads(_out("build_summary.json").read_text(encoding="utf-8"))


def scope_turbines() -> list[int]:
    """Turbine numbers of the built graph, from build_summary.json (no need to load the graph)."""
    try:
        keys = build_summary().get("alarm_days", {})
    except FileNotFoundError:
        return []
    return sorted(int(k.rsplit("_", 1)[1]) for k in keys)


def meta() -> dict:
    """What the built graph contains (turbines, years, alarm days) and sensible query defaults.
    Everything is read from the graph, so new turbines or years appear without code changes."""
    tlist = turbines()
    days = {t["number"]: sorted(loaded_days(t["number"])) for t in tlist}
    years = sorted({d[:4] for ds in days.values() for d in ds})
    evs = events()
    in_scope = [e for e in evs if e["starts_in_scope"]]
    code_list = codes()
    # defaults: the Task 1 report examples when they exist in this graph, otherwise the first available values
    report_event = next((e for e in in_scope if e["turbine"] == "Kelmarsh 6" and e["start"] == "2021-02-05 08:33:07"), None)
    first_event = report_event or (in_scope[0] if in_scope else None)
    first_turbine = 6 if 6 in days else (tlist[0]["number"] if tlist else None)
    q1_day = "2021-02-05" if "2021-02-05" in days.get(first_turbine, []) else (days.get(first_turbine) or [None])[0]
    q2_code = 1050 if any(c["code"] == 1050 for c in code_list) else (code_list[0]["code"] if code_list else None)
    return {
        "turbines": [{"number": t["number"], "name": t["name"], "source_file": t["source_file"]} for t in tlist],
        "years": years,
        "loaded_days": {str(n): ds for n, ds in days.items()},
        "defaults": {
            "q1": {"turbine": first_turbine, "day": q1_day, "component": "gearbox"},
            "q2": {"code": q2_code},
            "q3": {"turbine": int(first_event["turbine"].split()[-1]) if first_event else None,
                   "event_start": first_event["start"] if first_event else None,
                   "event_id": first_event["event_id"] if first_event else None},
        },
    }


def check_results() -> dict:
    """Integrity results from check_report.md and the manual verdicts from the sample sheet."""
    text = _out("checks", "check_report.md").read_text(encoding="utf-8")

    def num(pattern):
        m = re.search(pattern, text)
        return int(m.group(1)) if m else None

    rebuild = re.search(r"```\n(\{.*?\})\n```", text, flags=re.S)
    rebuild = json.loads(rebuild.group(1)) if rebuild else {}
    sample = fact_sample()
    verdicts = Counter((r["human_verdict"] or "").strip().lower() for r in sample)
    return {
        "node_problems": num(r"Node problems[^:]*: (\d+)"),
        "edge_problems": num(r"Edge problems[^:]*: (\d+)"),
        "rejected_edges": num(r"Edges rejected during build: (\d+)"),
        "cardinality_ok": "Cardinality violations: none" in text,
        "conflicts": num(r"conflicting re-inserts of an existing id: (\d+)"),
        "duplicate_rows_skipped": num(r"Exact duplicate Stop/Warning rows skipped: (\d+)"),
        "identical_reinserts": num(r"Identical repeated inserts absorbed: \{'nodes': (\d+)"),
        "rebuild": rebuild,
        "auto_match": sum(1 for r in sample if str(r["auto_match"]).lower() == "true"),
        "sample_size": len(sample),
        "manual_filled": sum(v for k, v in verdicts.items() if k),
        "manual_correct": verdicts.get("correct", 0),
        "manual_wrong": verdicts.get("wrong", 0),
    }


def fact_sample() -> list[dict]:
    path = _out("checks", "fact_verification_sample.csv")
    with open(path, encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))


@lru_cache(maxsize=16)
def loaded_days(turbine: int) -> frozenset:
    """Days for which SCADA rows of this turbine are in the graph (the alarm days of the build)."""
    rows = sparql(f"""
        SELECT DISTINCT (SUBSTR(STR(?time), 1, 10) AS ?day) WHERE {{
          ?t dcterms:identifier {lit(f"turbine:Kelmarsh_{int(turbine)}")} .
          ?o sosa:hasFeatureOfInterest ?t ; sosa:resultTime ?time .
        }}""")
    return frozenset(r["day"] for r in rows)


def turbines() -> list[dict]:
    rows = sparql("""
        SELECT ?id ?name ?model ?tz ?file ?line
               (COUNT(?e) AS ?events)
               (SUM(IF(COALESCE(?status, "") = "Stop", 1, 0)) AS ?stop)
               (SUM(IF(COALESCE(?status, "") = "Warning", 1, 0)) AS ?warning)
        WHERE {
          ?t a km:Turbine ; dcterms:identifier ?id ; rdfs:label ?name ; km:model ?model ;
             prov:wasDerivedFrom ?row .
          ?row km:sourceFile ?file ; km:sourceLine ?line .
          OPTIONAL { ?t km:timeZone ?tz }
          OPTIONAL { ?t km:hasEvent ?e . ?e km:status ?status }
        }
        GROUP BY ?id ?name ?model ?tz ?file ?line""")
    out = []
    for r in rows:
        n = int(r["name"].split()[-1])
        out.append({"id": r["id"], "name": r["name"], "number": n, "model": r["model"],
                    "time_zone": r["tz"], "source_file": r["file"], "source_line": r["line"],
                    "events": r["events"], "stop": r["stop"], "warning": r["warning"],
                    "alarm_days": len(loaded_days(n))})
    return sorted(out, key=lambda t: t["number"])


def overview() -> dict:
    s = build_summary()
    return {"nodes": s["nodes"], "edges": s["edges"], "nodes_by_type": s["nodes_by_type"],
            "edges_by_type": s["edges_by_type"], "built_at_utc": s["built_at_utc"],
            "missing_values": s["log_counts"].get("missing_values"),
            "turbines": turbines(), "checks": check_results(), "kg_dir": str(KG_DIR)}


# ---------------------------------------------------------------- lists
def events(turbine: int | None = None, code: int | None = None, status: str | None = None,
           day: str | None = None) -> list[dict]:
    filters = []
    if turbine is not None:
        filters.append(f"FILTER(?turbine = {lit(f'Kelmarsh {int(turbine)}')})")
    if code is not None:
        filters.append(f"FILTER(?code = {int(code)})")
    if status:
        filters.append(f"FILTER(?status = {lit(status)})")
    if day:
        filters.append(f"FILTER(STRSTARTS(STR(?start), {lit(day)}))")
    rows = sparql(f"""
        SELECT ?event_id ?turbine ?status ?start ?end ?duration ?code ?message ?starts_in_scope
               ?source_file ?source_line
        WHERE {{
          ?t km:hasEvent ?e ; rdfs:label ?turbine .
          ?e dcterms:identifier ?event_id ; km:status ?status ; km:start ?start ; km:end ?end ;
             km:hasCode ?c ; prov:wasDerivedFrom ?row .
          ?row km:sourceFile ?source_file ; km:sourceLine ?source_line .
          OPTIONAL {{ ?e km:duration ?duration }}
          OPTIONAL {{ ?e km:startsInScope ?starts_in_scope }}
          ?c km:code ?code ; skos:prefLabel ?message .
          {" ".join(filters)}
        }}""")
    for r in rows:
        r["start"], r["end"] = _dt(r["start"]), _dt(r["end"])
        if r["starts_in_scope"] is None:
            r["starts_in_scope"] = True
    return sorted(rows, key=lambda r: (r["turbine"], r["start"], r["source_line"]))


def codes() -> list[dict]:
    per = defaultdict(Counter)
    for e in events():
        per[(e["code"], e["message"])][(e["turbine"], e["status"])] += 1
    out = []
    for (code, msg), cnt in per.items():
        out.append({"code": code, "message": msg, "total": sum(cnt.values()),
                    "by_turbine": {t: sum(v for (tt, _), v in cnt.items() if tt == t) for t in {t for t, _ in cnt}},
                    "stop": sum(v for (_, s), v in cnt.items() if s == "Stop"),
                    "warning": sum(v for (_, s), v in cnt.items() if s == "Warning")})
    return sorted(out, key=lambda r: (-r["total"], r["code"]))


@lru_cache(maxsize=1)
def missing_by_signal() -> dict:
    counts = Counter()
    with open(_out("build_log", "missing_values.csv"), encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            counts[row.get("signal", "")] += 1
    return dict(counts)


@lru_cache(maxsize=8)
def _observations_per_signal(turbine: int | None = None) -> dict:
    """Observations per signal, for all turbines or for one turbine."""
    only = (f"?o sosa:hasFeatureOfInterest [ dcterms:identifier {lit(f'turbine:Kelmarsh_{int(turbine)}')} ] ."
            if turbine is not None else "")
    rows = sparql(f"""SELECT ?id (COUNT(?o) AS ?n) WHERE {{
                       ?o sosa:observedProperty ?s . ?s dcterms:identifier ?id . {only} }} GROUP BY ?id""")
    return {r["id"]: r["n"] for r in rows}


@lru_cache(maxsize=8)
def _missing_per_signal(turbine: int | None = None) -> dict:
    counts = Counter()
    with open(_out("build_log", "missing_values.csv"), encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            if turbine is None or row.get("turbine") in (f"turbine:Kelmarsh_{turbine}", f"Kelmarsh {turbine}"):
                counts[row.get("signal", "")] += 1
    return dict(counts)


def signals(turbine: int | None = None) -> list[dict]:
    """The selected signals; `observations` and `missing` count all turbines, or only `turbine`."""
    rows = sparql("""
        SELECT ?id ?name ?unit ?scada_column ?column_index ?component ?component_name ?source_file ?source_line
        WHERE {
          ?s a km:Signal ; dcterms:identifier ?id ; rdfs:label ?name ; km:unit ?unit ;
             prov:wasDerivedFrom ?row .
          ?row km:sourceFile ?source_file ; km:sourceLine ?source_line .
          OPTIONAL { ?s km:scadaColumn ?scada_column }
          OPTIONAL { ?s km:columnIndex ?column_index }
          OPTIONAL { ?s km:measuresOn ?c . ?c dcterms:identifier ?component ; rdfs:label ?component_name }
        }""")
    obs, missing = _observations_per_signal(turbine), _missing_per_signal(turbine)
    for r in rows:
        r["observations"] = obs.get(r["id"], 0)
        r["missing"] = missing.get(r["id"], 0)
    return sorted(rows, key=lambda r: r["name"])


def components() -> list[dict]:
    """Components with the signals linked to them; the evidence of each MEASURES_ON link is read
    from its reified statement (source row, evidence type, justification)."""
    rows = sparql("""
        SELECT ?cid ?cname ?sid ?sname ?unit ?evidence ?justification ?source_file ?source_line
        WHERE {
          ?c a km:Component ; dcterms:identifier ?cid ; rdfs:label ?cname .
          OPTIONAL {
            ?s km:measuresOn ?c ; dcterms:identifier ?sid ; rdfs:label ?sname ; km:unit ?unit .
            ?st rdf:subject ?s ; rdf:predicate km:measuresOn ; rdf:object ?c ;
                km:evidence ?evidence ; prov:wasDerivedFrom ?row .
            ?row km:sourceFile ?source_file ; km:sourceLine ?source_line .
            OPTIONAL { ?st km:justification ?justification }
          }
        }""")
    comps = {}
    for r in rows:
        c = comps.setdefault(r["cid"], {"id": r["cid"], "name": r["cname"], "signals": []})
        if r["sid"]:
            c["signals"].append({"id": r["sid"], "name": r["sname"], "unit": r["unit"],
                                 "evidence": r["evidence"], "justification": r["justification"],
                                 "source_file": r["source_file"], "source_line": r["source_line"]})
    for c in comps.values():
        c["signals"].sort(key=lambda x: x["name"])
    return sorted(comps.values(), key=lambda c: c["id"])


def alarm_days(turbine: int) -> list[dict]:
    """Days on which Stop/Warning events start; `loaded` = SCADA rows of that day are in the graph
    (only alarm days inside the scope of the build are loaded)."""
    loaded = loaded_days(turbine)
    per = defaultdict(Counter)
    for e in events(turbine=turbine):
        per[e["start"][:10]][e["status"]] += 1
    return [{"day": d, "stop": c.get("Stop", 0), "warning": c.get("Warning", 0), "loaded": d in loaded}
            for d, c in sorted(per.items())]


def statistics() -> dict:
    evs = events()
    by_month = defaultdict(Counter)
    for e in evs:
        if e["starts_in_scope"]:  # events that start inside the scope of the build (not the one open since 2020)
            by_month[e["start"][:7]][e["turbine"]] += 1
    return {"turbines": turbines(), "codes": codes()[:15], "signals": signals(),
            "events_by_month": [{"month": m, **dict(c)} for m, c in sorted(by_month.items())],
            "rejected_records": _read_csv(_out("build_log", "rejected_records.csv"))}


def _read_csv(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with open(path, encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


# ---------------------------------------------------------------- queries
PATHS = {
    "q1": ["Component", "Signal", "Observation", "Turbine"],
    "q2": ["EventCode", "Event", "Turbine"],
    "q3": ["Turbine", "Event", "Observation", "Signal"],
}


def _q1_note(turbine, day, component, df) -> str:
    n_sig = sparql(f"""SELECT (COUNT(?s) AS ?n) WHERE {{
        ?c dcterms:identifier {lit(f"component:{component}")} . ?s km:measuresOn ?c }}""")[0]["n"]
    if not n_sig:
        return f"No selected signal is linked to component:{component}; no measurements to return."
    if day not in loaded_days(turbine):
        return (f"{day} was not loaded for turbine:Kelmarsh_{turbine}: only days on which a Stop/Warning "
                "event starts in 2021 are imported. This is not a missing value in SCADA.")
    expected = 144 * n_sig
    return (f"{n_sig} signals linked to component:{component} via MEASURES_ON (manual starter table); "
            f"{len(df)} of {expected} ten-minute values present, {expected - len(df)} missing (NaN in SCADA).")


def _q3_note(turbine, event_start, before_min, after_min, wide, long, same_second=()) -> str:
    from datetime import datetime, timedelta
    t0 = datetime.strptime(event_start, "%Y-%m-%d %H:%M:%S")
    lo = (t0 - timedelta(minutes=before_min)).strftime("%Y-%m-%d %H:%M:%S")
    hi = (t0 + timedelta(minutes=after_min)).strftime("%Y-%m-%d %H:%M:%S")
    not_loaded = [d for d in sorted({lo[:10], hi[:10]}) if d not in loaded_days(turbine)]
    if not len(long):
        if not any(e["start"] == event_start for e in events(turbine=turbine, day=event_start[:10])):
            return f"No Stop/Warning event of turbine:Kelmarsh_{turbine} starts at {event_start}."
        why = (f"day(s) {not_loaded} not loaded (only alarm days starting in 2021 are imported)"
               if not_loaded else "all values in the window are NaN in SCADA")
        return f"No observations of turbine:Kelmarsh_{turbine} between {lo} and {hi}: {why}."
    e = long.iloc[0]
    return (f"Event {e['event_id']} ({e['status']}, {e['code']} '{e['message']}', status line {e['event_line']}). "
            f"Window {lo} to {hi}; {len(wide)} SCADA timestamps x {wide.shape[1] - 2} signals. "
            "Timestamps are the Greenbyte 10-minute stamps as exported; this is a time association only, "
            "not a cause." + (f" Part of the window falls on day(s) not loaded: {not_loaded}." if not_loaded else "")
            + (" Other alarms starting in the same second (same window): "
               + ", ".join(f"{x['event_id']} ({x['code']} {x['message']})" for x in same_second) + "."
               if same_second else ""))


def run_query(name: str, **params) -> dict:
    """Run Q1-Q3 with the SPARQL query files of kelmarsh_kg (rdf/queries/*.rq). The response
    includes the exact SPARQL text that was run."""
    _, sq = rdf_modules()
    st = rdf_store()
    extra = {}
    if name == "q1":
        turbine, day = int(params.get("turbine", 6)), params.get("day", "2021-02-05")
        component = params.get("component", "gearbox")
        df, text = sq.sq1(st, turbine, day, component)
        note = _q1_note(turbine, day, component, df)
        files = ["q1.rq"]
    elif name == "q2":
        code = int(params.get("code", 1050))
        df, text, counts = sq.sq2(st, code)
        per = {c["turbine"]: c["events"] for c in counts}
        if not len(df):
            note = f"code:{code} does not occur in the selected Stop/Warning records."
        else:
            seen = {k: v for k, v in per.items() if v}
            none = [k for k, v in per.items() if not v]
            note = f"Events per turbine: {seen}." + (f" No events for: {none}." if none else "")
        files = ["q2.rq", "q2_counts.rq"]
    elif name == "q3":
        before_min, after_min = int(params.get("before_min", 60)), int(params.get("after_min", 30))
        event_id = params.get("event_id")
        if event_id:
            found = sparql(f"""SELECT ?turbine ?start WHERE {{ ?e dcterms:identifier {lit(event_id)} ;
                                 km:start ?start . ?t km:hasEvent ?e ; rdfs:label ?turbine }}""")
            if not found:
                raise ValueError(f"unknown event {event_id}")
            turbine, event_start = int(found[0]["turbine"].split()[-1]), _dt(found[0]["start"])
        else:
            turbine = int(params.get("turbine", 6))
            event_start = params.get("event_start", "2021-02-05 08:33:07")
            at = sq.events_at(st, turbine, event_start)
            event_id = at[0]["event_id"] if at else None
        if event_id:
            df, text, long = sq.sq3(st, turbine, event_start, before_min, after_min, event_id=event_id)
        else:
            df, text, long = sq.sq3(st, turbine, event_start, before_min, after_min)
        same = [x for x in sq.events_at(st, turbine, event_start) if x["event_id"] != event_id]
        note = _q3_note(turbine, event_start, before_min, after_min, df, long, same)
        files = ["q3.rq"]
        extra = {"event_id": event_id, "event_start": event_start, "turbine": turbine,
                 "same_second": same}
    else:
        raise ValueError(f"unknown query {name}")
    return {"query": name, "params": params, "note": note, "columns": list(df.columns),
            "rows": _records(df), "count": len(df), "path": PATHS[name],
            "sparql": text, "sparql_files": [f"rdf/queries/{f}" for f in files], **extra}


_FORBIDDEN = re.compile(r"\b(INSERT|DELETE|LOAD|CLEAR|DROP|CREATE|ADD|MOVE|COPY|SERVICE)\b", re.I)


def run_sparql(query: str, limit: int = 500) -> dict:
    """Run a SELECT query typed by the user. Store.query() cannot change the store (updates need
    Store.update()); SERVICE is refused so that no other server is contacted. Only the first
    `limit` rows are returned."""
    kg_rdf, _ = rdf_modules()
    text = query.strip()
    if not re.search(r"\bSELECT\b", text, re.I) or _FORBIDDEN.search(text):
        raise ValueError("Only SELECT queries over this graph are allowed here.")
    if not re.search(r"\bPREFIX\b", text, re.I):
        text = kg_rdf.SPARQL_PREFIXES + text
    try:
        res = rdf_store().query(text)
        names = [v.value for v in res.variables]
        rows, more = [], False
        for i, sol in enumerate(res):
            if i >= limit:
                more = True
                break
            rows.append({n: _clean(kg_rdf.term_value(sol[n])) for n in names})
    except (SyntaxError, OSError, RuntimeError) as exc:
        raise ValueError(f"SPARQL error: {exc}") from exc
    return {"columns": names, "rows": rows, "count": len(rows), "truncated": more, "limit": limit}


def shacl_results() -> dict:
    """SHACL validation summary written by kelmarsh_kg/validate_shacl.py ({} if not run)."""
    path = _out("checks", "shacl_report.md")
    if not path.exists():
        return {}
    text = path.read_text(encoding="utf-8")
    viol = re.search(r"SHACL violations: \*\*(\d+)\*\*", text)
    triples = re.search(r"([\d,]+) triples", text)
    extra = re.findall(r"^\| ([^|]+?) \| (\d+) \|$", text, flags=re.M)
    return {"violations": int(viol.group(1)) if viol else None,
            "triples": int(triples.group(1).replace(",", "")) if triples else None,
            "extra_checks": [{"check": c, "problems": int(n)} for c, n in extra]}


# ---------------------------------------------------------------- evidence
def _allowed_source(file_name: str) -> Path:
    """Only the four Kelmarsh source files and the manual table may be opened."""
    kg_common, _ = modules()
    if file_name == kg_common.MANUAL_TABLE.name:
        return kg_common.MANUAL_TABLE
    if not re.fullmatch(r"(Turbine_Data|Status)_Kelmarsh_\d+_[0-9_\-]+\.csv", file_name):
        raise ValueError("not a Kelmarsh source file")
    path = (Path(kg_common.DATA_DIR) / file_name).resolve()
    if path.parent != Path(kg_common.DATA_DIR).resolve():
        raise ValueError("not a Kelmarsh source file")
    if not path.exists():
        raise FileNotFoundError(
            f"RAW_DATA_MISSING: {file_name} is not in {kg_common.DATA_DIR}. The raw data are not in the "
            "repository; download Kelmarsh_SCADA_2021_4456.zip from https://zenodo.org/records/16807551 "
            "and unzip it there (see the README of kelmarsh-wind-farm-kg).")
    return path


@lru_cache(maxsize=256)
def source_line(file_name: str, line: int) -> dict:
    """The cited line of a source file, split into fields and paired with the header."""
    path = _allowed_source(file_name)
    kg_common, _ = modules()
    if path == kg_common.MANUAL_TABLE:
        header_line, header = 1, None
    else:
        _, header_line, header = kg_common.read_header(path)
    text = None
    with open(path, encoding="utf-8") as fh:
        for i, raw in enumerate(fh, start=1):
            if header is None and i == header_line:
                header = next(csv.reader([raw.rstrip("\n")]))
            if i == line:
                text = raw.rstrip("\n")
                break
    if text is None:
        raise ValueError(f"{file_name} has fewer than {line} lines")
    values = next(csv.reader([text]))
    return {"file": file_name, "line": line, "header_line": header_line, "header": header,
            "values": values, "raw": text[:400]}
