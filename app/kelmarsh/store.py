"""Read-only access to the Kelmarsh Task 1 knowledge graph, through SPARQL.

The graph, the checks and the queries belong to the course project `kelmarsh_kg`
(default: the sibling folder ../kelmarsh_kg, or the folder in KELMARSH_KG_DIR).
This module never changes that project. It loads the project's RDF version of the graph
(output/rdf/kelmarsh_task1.nt.gz + rdf/ontology.ttl) into an in-memory Oxigraph store and
answers every data request with a SPARQL query; Q1-Q3 run the project's own query files
(rdf/queries/*.rq). It also reads the project's check reports and source CSV files.

通过 SPARQL 只读访问课程项目的 Task 1 图谱。默认读取相邻课程仓库，也可用 KELMARSH_KG_DIR 指定。

Data flow for one browser request / 一次浏览器请求的数据流：
  page JS (kg.api)  ->  GET /api/kg/...  (app/routers/kg_api.py)
  -> a function here  ->  SPARQL text  ->  Oxigraph store (RDF loaded once into memory)
  -> rows of Python values  ->  JSON  ->  table / chart / evidence drawer in the page
  页面 JS（kg.api）-> GET /api/kg/...（app/routers/kg_api.py）-> 本模块的函数 -> SPARQL 文本
  -> Oxigraph 存储（RDF 只载入一次，常驻内存）-> Python 值组成的结果行 -> JSON -> 页面上的表格、图表或原文抽屉。

Why the web app reads the course project instead of keeping its own copy: there is one graph,
one set of query files and one set of check reports. What the web shows is exactly what the
report describes, and a rebuild of the course project is picked up on the next start.
为什么网页读取课程项目而不是保留自己的副本：只有一个图谱、一套查询文件、一套检查报告。
网页显示的就是报告描述的内容；课程项目重新构建后，网页下次启动即可读到新结果。

Every row that reaches the page keeps source_file and source_line, so the page can open the
cited CSV line (source_line() at the end of this module).
到达页面的每一行都保留 source_file 和 source_line，页面因此可以打开所引用的 CSV 行（见本模块末尾的 source_line()）。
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
    `kelmarsh_kg` or the name of a fresh clone, `kelmarsh-wind-farm-kg`.

    按环境变量或相邻的两个候选文件夹名定位课程项目。
    """
    if os.environ.get("KELMARSH_KG_DIR"):
        return Path(os.environ["KELMARSH_KG_DIR"])
    for name in ("kelmarsh_kg", "kelmarsh-wind-farm-kg"):
        if (BASE_DIR.parent / name / "queries.py").exists():
            return BASE_DIR.parent / name
    return BASE_DIR.parent / "kelmarsh-wind-farm-kg"


# Resolved once at import time; /api/kg/status reports it so a wrong folder is easy to see.
# 导入时解析一次；/api/kg/status 会返回这个路径，目录配置错误时容易发现。
KG_DIR = _find_kg_dir().resolve()

# Module-level singletons: the course modules and the store are created on first use and shared
# by all requests. The lock makes sure two simultaneous first requests do not load the 3 million
# triples twice (double-checked locking in rdf_store).
# 模块级单例：课程模块和存储在第一次使用时创建，所有请求共享。锁保证两个同时到达的首个请求
# 不会把 300 万个三元组载入两次（rdf_store 中的双重检查加锁）。
_lock = threading.Lock()
_store = None
_modules = None
_rdf_modules = None


class KGUnavailable(RuntimeError):
    """The kelmarsh_kg project or its saved graph cannot be found. / 找不到课程项目或其保存的图谱。"""


# ---------------------------------------------------------------- loading
# 加载
def modules():
    """Import kg_common and queries from the kelmarsh_kg project (once). / 首次使用时从课程项目导入 kg_common 和 queries。"""
    # The course project is imported, not copied: KG_DIR goes on sys.path once, so kg_common.py
    # and queries.py run exactly as in the course repository (same paths, same scope constants).
    # 导入而不是复制课程项目：把 KG_DIR 加入 sys.path 一次，kg_common.py 和 queries.py 就与在课程
    # 仓库中运行时完全相同（同样的路径和范围常量）。
    global _modules
    if _modules is None:
        if not (KG_DIR / "queries.py").exists():
            raise KGUnavailable(f"kelmarsh_kg not found at {KG_DIR}; set KELMARSH_KG_DIR")
        if str(KG_DIR) not in sys.path:
            sys.path.insert(0, str(KG_DIR))
        _modules = (importlib.import_module("kg_common"), importlib.import_module("queries"))
    return _modules


def rdf_modules():
    """Import kg_rdf (namespaces, store, query files) and sparql_queries from kelmarsh_kg (once). / 首次使用时导入 RDF 模块及 SPARQL 查询包装函数。"""
    global _rdf_modules
    if _rdf_modules is None:
        modules()
        if not (KG_DIR / "kg_rdf.py").exists():
            raise KGUnavailable(f"{KG_DIR} has no RDF version (kg_rdf.py); update the kelmarsh-wind-farm-kg clone")
        _rdf_modules = (importlib.import_module("kg_rdf"), importlib.import_module("sparql_queries"))
    return _rdf_modules


def rdf_store():
    """The RDF graph in an in-memory Oxigraph SPARQL store, loaded on first use (about 6 s).
    Without the RDF file (an older clone), it is exported once from the saved graph.

    首次使用时将 RDF 载入内存 Oxigraph 存储；旧版本若没有 RDF，则从保存的图谱导出一次。
    """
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
                # Record which export file is loaded, by content, just before loading it, so the
                # page can show the exact file behind every answer (see provenance()).
                # 在载入前按内容记录要载入的导出文件，页面据此显示每个答案背后的确切文件（见 provenance()）。
                _loaded_export.update(_file_sha256(kg_rdf.NT_EXPORT))
                _store = kg_rdf.open_store()
    return _store


# ---------------------------------------------------------------- provenance of the running app
# 运行中网页的来源：读取的是课程仓库哪个提交、载入的是哪个 RDF 导出文件。
# provenance() answers "which version of the graph is this page showing?": the commit of the
# kelmarsh_kg clone it reads (git rev-parse HEAD; None if the clone has no .git, e.g. a zip
# download), whether tracked files differ from that commit, and the SHA-256 of the
# kelmarsh_task1.nt.gz that was actually loaded. Compare with `git log` and `sha256sum` in a
# fresh clone to show that the demo is the published version. The commit is read once per
# process (restart the app after pulling).
# provenance() 回答“这个页面显示的是哪个版本的图谱”：它读取的 kelmarsh_kg 仓库的提交号（git rev-parse HEAD；
# 没有 .git 时为 None，例如下载的 zip）、受版本控制的文件是否与该提交不同，以及实际载入的 kelmarsh_task1.nt.gz
# 的 SHA-256。在全新克隆中用 `git log` 和 `sha256sum` 对照，即可说明演示的就是公开版本。提交号每个进程只读一次
# （拉取新版本后重启网页）。
_loaded_export: dict = {}


def _file_sha256(path: Path) -> dict:
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return {"export_file": path.relative_to(KG_DIR).as_posix() if path.is_relative_to(KG_DIR) else str(path),
            "export_sha256": h.hexdigest(), "export_bytes": path.stat().st_size}


def _git(*args) -> str | None:
    import subprocess
    try:
        out = subprocess.run(["git", "-C", str(KG_DIR), *args], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    return out.stdout.strip() if out.returncode == 0 else None


@lru_cache(maxsize=1)
def _kg_commit() -> dict:
    commit = _git("rev-parse", "HEAD")
    dirty = _git("status", "--porcelain", "--untracked-files=no")
    return {"kg_commit": commit, "kg_commit_short": commit[:7] if commit else None,
            "kg_dirty": bool(dirty) if dirty is not None else None}


def provenance() -> dict:
    """Commit of the kelmarsh_kg clone and SHA-256 of the loaded RDF export (empty until loaded). / 课程仓库提交号与已载入 RDF 导出文件的 SHA-256（载入前为空）。"""
    return {**_kg_commit(), **_loaded_export}


def sparql(query: str) -> list[dict]:
    """Run a SELECT query (the standard prefixes are added) and return rows of Python values. / 添加标准前缀后执行 SELECT，并将结果转为 Python 值。"""
    kg_rdf, _ = rdf_modules()
    return kg_rdf.select(rdf_store(), query)


def lit(value) -> str:
    """A Python value as a SPARQL literal (strings are escaped). / 将 Python 值转换为 SPARQL 字面量，并转义字符串。"""
    kg_rdf, _ = rdf_modules()
    return kg_rdf.sparql_literal(value)


# All times in the graph are UTC (xsd:dateTime with "Z"). The API sends them as
# "YYYY-MM-DD hh:mm:ss" without a zone letter, the same text as in the source CSV, and the pages
# label them "UTC" and draw them on a UTC axis; no time-zone conversion happens anywhere.
# 图谱中的时间都是 UTC（带 "Z" 的 xsd:dateTime）。API 以不带时区字母的 "YYYY-MM-DD hh:mm:ss"
# 发送，与原始 CSV 中的文本相同；页面标注 “UTC” 并在 UTC 时间轴上绘制，任何环节都不做时区换算。
def _dt(value: str) -> str:
    """xsd:dateTime of the RDF graph ('2021-02-05T08:33:07Z') -> '2021-02-05 08:33:07' (UTC). / 把图谱中的 xsd:dateTime 转为便于展示的 UTC 日期及时间。"""
    return value.replace("T", " ").rstrip("Z")


def warm_up():
    """Load the RDF store in a background thread so the first page is fast. / 在后台线程加载 RDF，尽早显示首屏。"""
    def _load():
        try:
            rdf_store()
            for n in scope_turbines():
                loaded_days(n)
        except Exception:      # reported by the API on the first request / 第一次 API 请求会报告加载错误。
            pass
    threading.Thread(target=_load, daemon=True).start()


def is_loaded() -> bool:
    return _store is not None


def _out(*parts) -> Path:
    return KG_DIR.joinpath("output", *parts)


def _clean(value):
    """JSON-safe value (NaN -> None). / 将值转换为 JSON 可表示的值，例如把 NaN 转为 None。"""
    if isinstance(value, float) and math.isnan(value):
        return None
    return value


# DataFrame -> list of JSON-safe dicts (NaN becomes null; the charts draw null as a gap).
# DataFrame -> JSON 安全的字典列表（NaN 变为 null；图表把 null 画成断开）。
def _records(df):
    return [{k: _clean(v) for k, v in row.items()} for row in df.to_dict("records")]


# ---------------------------------------------------------------- overview
# 概览
@lru_cache(maxsize=1)
def build_summary() -> dict:
    return json.loads(_out("build_summary.json").read_text(encoding="utf-8"))


def scope_turbines() -> list[int]:
    """Turbine numbers of the built graph, from build_summary.json (no need to load the graph). / 直接从构建摘要读取风机编号，无需载入图谱。"""
    try:
        keys = build_summary().get("alarm_days", {})
    except FileNotFoundError:
        return []
    return sorted(int(k.rsplit("_", 1)[1]) for k in keys)


def meta() -> dict:
    """What the built graph contains (turbines, years, alarm days) and sensible query defaults.
    Everything is read from the graph, so new turbines or years appear without code changes.

    读取图谱的数据范围和查询默认值，新增风机或年份会自动显示。
    """
    # Used by every page at start-up: the turbine selector, the year range of the date inputs,
    # the days that can be queried, and the example that opens first (L842, code 1050, which the
    # report uses). Falling back to "first available" keeps the app working on another build.
    # 每个页面启动时都会调用：风机选择框、日期输入的年份范围、可查询的日期，以及首先打开的示例
    # （报告使用的 L842、代码 1050）。找不到时退回“第一个可用值”，换一次构建网页仍能运行。
    tlist = turbines()
    days = {t["number"]: sorted(loaded_days(t["number"])) for t in tlist}
    years = sorted({d[:4] for ds in days.values() for d in ds})
    evs = events()
    in_scope = [e for e in evs if e["starts_in_scope"]]
    code_list = codes()
    # defaults: the Task 1 report examples when they exist in this graph, otherwise the first available values
    # 优先使用课程报告的示例参数；缺少时使用首个可用值。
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
    """Integrity results from check_report.md and the manual verdicts from the sample sheet. / 从检查报告读取完整性结果，并从样本表读取人工判定。"""
    # The numbers are parsed from the report that checks.py wrote, not recomputed here, so the
    # web page and the report cannot show different results. A pattern that is not found gives
    # None, which the page shows as "–" instead of a wrong 0.
    # 数字从 checks.py 写出的报告中解析，而不是在这里重新计算，网页与报告不可能显示不同的结果。
    # 找不到匹配时返回 None，页面显示为 “–”，而不是错误的 0。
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
    """Days for which SCADA rows of this turbine are in the graph (the alarm days of the build). / 查找该风机的 SCADA 记录已导入图谱的告警日。"""
    # "Loaded day" = a day that has at least one observation of this turbine. build.py loads
    # whole alarm days, so this set equals the alarm days of the build. It is what lets every
    # page tell "not loaded" (choose another day) from "missing value" (gap in a loaded day).
    # Cached per turbine: the query scans ~200k observations once.
    # “已载入日”= 该风机至少有一个观测的日期。build.py 按整天载入告警日，所以这个集合就是构建时的
    # 告警日。各页面靠它区分“未载入”（请换一天）和“缺失值”（已载入日期中的断点）。
    # 按风机缓存：该查询只需扫描约 20 万个观测一次。
    rows = sparql(f"""
        SELECT DISTINCT (SUBSTR(STR(?time), 1, 10) AS ?day) WHERE {{
          ?t dcterms:identifier {lit(f"turbine:Kelmarsh_{int(turbine)}")} .
          ?o sosa:hasFeatureOfInterest ?t ; sosa:resultTime ?time .
        }}""")
    return frozenset(r["day"] for r in rows)


def turbines() -> list[dict]:
    # One aggregate query: each turbine with its event counts by status. OPTIONAL keeps a turbine
    # with no events (count 0) and COALESCE avoids an error when ?status is unbound.
    # 一个聚合查询得到每台风机按状态统计的事件数。OPTIONAL 保留没有事件的风机（计数为 0），
    # COALESCE 避免 ?status 未绑定时出错。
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
# 列表
def events(turbine: int | None = None, code: int | None = None, status: str | None = None,
           day: str | None = None) -> list[dict]:
    # All alarms (547) are small enough to send at once; the pages filter them in the browser. Optional filters are added as SPARQL FILTER clauses; every value goes through
    # lit() (escaped literal) or int(), so user input cannot change the query.
    # Sorted by turbine, start and source line: alarms in the same second keep the file order.
    # 全部告警（547 条）足够小，可以一次发送，由页面在浏览器中筛选。可选过滤条件以 SPARQL FILTER
    # 加入；每个值都经过 lit()（转义的字面量）或 int()，用户输入不能改变查询结构。
    # 按风机、开始时间、来源行排序：同一秒的告警保持文件中的顺序。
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
    # startsInScope is only written when it is false (the alarm open since 2020); missing = True.
    # startsInScope 只有为 false 时才写入（从 2020 年持续下来的告警）；缺省视为 True。
    for r in rows:
        r["start"], r["end"] = _dt(r["start"]), _dt(r["end"])
        if r["starts_in_scope"] is None:
            r["starts_in_scope"] = True
    return sorted(rows, key=lambda r: (r["turbine"], r["start"], r["source_line"]))


# codes(): per alarm code, total count, count per turbine and per status; most frequent first.
# Computed from events() in Python because the list is small and the grouping is easier to read.
# codes()：每个告警代码的总次数、各风机次数和各状态次数，按次数从多到少排序。
# 由 events() 在 Python 中计算，因为列表很小，分组逻辑这样更易读。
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
    """Observations per signal, for all turbines or for one turbine. / 统计全部风机或指定风机的各信号观测数。"""
    only = (f"?o sosa:hasFeatureOfInterest [ dcterms:identifier {lit(f'turbine:Kelmarsh_{int(turbine)}')} ] ."
            if turbine is not None else "")
    rows = sparql(f"""SELECT ?id (COUNT(?o) AS ?n) WHERE {{
                       ?o sosa:observedProperty ?s . ?s dcterms:identifier ?id . {only} }} GROUP BY ?id""")
    return {r["id"]: r["n"] for r in rows}


# Missing values are not in the graph (no Observation is created for an empty cell), so they are
# counted from build_log/missing_values.csv, which build.py writes for exactly these cells.
# 缺失值不在图里（空单元格不建观测节点），所以从 build.py 专门记录这些单元格的
# build_log/missing_values.csv 统计。
@lru_cache(maxsize=8)
def _missing_per_signal(turbine: int | None = None) -> dict:
    counts = Counter()
    with open(_out("build_log", "missing_values.csv"), encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            if turbine is None or row.get("turbine") in (f"turbine:Kelmarsh_{turbine}", f"Kelmarsh {turbine}"):
                counts[row.get("signal", "")] += 1
    return dict(counts)


def signals(turbine: int | None = None) -> list[dict]:
    """The selected signals; `observations` and `missing` count all turbines, or only `turbine`. / 列出所选信号，并按全部风机或指定风机统计观测数和缺失数。"""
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
    from its reified statement (source row, evidence type, justification).

    列出部件及其关联信号，从实体化关系读取来源行、证据类型和依据。
    """
    # The OPTIONAL block keeps components without a signal; the rdf:Statement pattern fetches the
    # provenance of the MEASURES_ON link itself (manual table line), not of the signal node.
    # OPTIONAL 保留没有信号的部件；rdf:Statement 模式取的是 MEASURES_ON 这条关系本身的来源
    # （人工映射表的行），而不是信号节点的来源。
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
    (only alarm days inside the scope of the build are loaded).

    列出 Stop 或 Warning 的启动日期；loaded 表示当天的 SCADA 已导入图谱。
    """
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
        if e["starts_in_scope"]:  # events that start inside the scope of the build (not the one open since 2020) / 仅包含构建范围内启动的事件，排除从 2020 年起持续的事件。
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
# 查询
# Graph path of each planned question, drawn as a diagram on the query page.
# 每个计划问题经过的图路径，查询页会把它画成示意图。
PATHS = {
    "q1": ["Component", "Signal", "Observation", "Turbine"],
    "q2": ["EventCode", "Event", "Turbine"],
    "q3": ["Turbine", "Event", "Observation", "Signal"],
}


# _q1_note / _q3_note produce the same explanation sentences as queries.py in the course project,
# so the web result reads exactly like results.md. Order of the cases: no signal for the part ->
# day not loaded -> counts of present and missing values.
# _q1_note / _q3_note 生成与课程项目 queries.py 相同的说明句，网页结果的表述与 results.md 一致。
# 情况的判断顺序：部件没有信号 -> 该日未载入 -> 给出存在值和缺失值的数量。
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


def alarm_interval(event_start: str, wide) -> dict:
    """The 10-minute SCADA row that contains the alarm, under the interval-start assumption of
    kelmarsh_kg/data/dataset_meta.json: {row_time, start, end, scada_source_line, assumption, sentence}.
    The page shades [start, end) on the charts. Empty values if the course clone predates it.

    按 kelmarsh_kg/data/dataset_meta.json 的区间起点假设，返回包含告警的 10 分钟 SCADA 行；
    页面在图上为 [start, end) 画背景带。旧版课程仓库没有该约定时返回空值。
    """
    rdf_modules()
    nxq = importlib.import_module("queries")
    kgc = importlib.import_module("kg_common")
    if not hasattr(nxq, "interval_sentence"):
        return {"row_time": None, "start": None, "end": None, "scada_source_line": None,
                "assumption": None, "sentence": None}
    row, end = kgc.scada_interval(event_start)
    lines = {}
    if len(wide) and "scada_source_line" in wide.columns:
        lines = {str(t): int(n) for t, n in zip(wide["time"], wide["scada_source_line"]) if n == n}
    return {"row_time": row, "start": row, "end": end, "scada_source_line": lines.get(row),
            "assumption": "interval_start (inferred from the data)",
            "sentence": nxq.interval_sentence(event_start, lines)}


def _q3_note(turbine, event_start, before_min, after_min, wide, long, same_second=()) -> str:
    # Window [start - before, start + after] in UTC; it can cross midnight, so both days are
    # checked. "wide.shape[1] - 2" = signal columns (minus time and scada_source_line).
    # 时间窗为 UTC 的 [开始 - 前, 开始 + 后]；可能跨午夜，所以两天都要检查。
    # “wide.shape[1] - 2” 即信号列数（减去 time 和 scada_source_line 两列）。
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
    # The interval sentence comes from kelmarsh_kg/queries.py itself, so the web note and results.md
    # cannot drift apart. An older course clone without interval_sentence keeps the earlier wording.
    # 区间那句话直接来自 kelmarsh_kg/queries.py，网页说明与 results.md 不会出现两种说法；
    # 没有 interval_sentence 的旧版课程仓库沿用原来的措辞。
    interval = alarm_interval(event_start, wide)
    if interval["sentence"]:
        timing = interval["sentence"] + " This is a time association only, not a cause."
    else:
        timing = "Timestamps are the Greenbyte 10-minute stamps as exported; this is a time association only, not a cause."
    return (f"Event {e['event_id']} ({e['status']}, {e['code']} '{e['message']}', status line {e['event_line']}). "
            f"Window {lo} to {hi}; {len(wide)} SCADA timestamps x {wide.shape[1] - 2} signals. "
            + timing + (f" Part of the window falls on day(s) not loaded: {not_loaded}." if not_loaded else "")
            + (" Other alarms starting in the same second (same window): "
               + ", ".join(f"{x['event_id']} ({x['code']} {x['message']})" for x in same_second) + "."
               if same_second else ""))


def run_query(name: str, **params) -> dict:
    """Run Q1-Q3 with the SPARQL query files of kelmarsh_kg (rdf/queries/*.rq). The response
    includes the exact SPARQL text that was run.

    使用课程项目的 .rq 文件运行 Q1 至 Q3，响应中包含实际执行的 SPARQL。
    """
    # Inputs come from the API (already type- and pattern-checked by FastAPI). Output dict:
    #   note      one sentence that explains the result, including the special cases
    #   columns / rows / count   the table (rows are JSON-safe)
    #   path      node types the query walks through (for the diagram)
    #   sparql / sparql_files    the exact text that ran and the .rq file it came from
    # 输入来自 API（FastAPI 已检查类型和格式）。输出字典：
    #   note：解释结果的一句话，包括特殊情况；
    #   columns / rows / count：结果表（行已转为 JSON 安全的值）；
    #   path：查询经过的节点类型（用于示意图）；
    #   sparql / sparql_files：实际执行的文本及其来源 .rq 文件。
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
        # Q3 alarm selection, two ways:
        #   1. event_id given (the pages send it whenever an alarm is picked from a list): look up its turbine and
        #      start time; an unknown id is a 400 error, not an empty result.
        #   2. only turbine + start time (older links, the query form): take the first alarm of
        #      that second by source line, the same rule as queries.py.
        # same_second lists the other alarms of that second so the page can offer to switch;
        # they share the window because the window depends only on the start time.
        # Q3 选择告警有两种方式：
        #   1. 给出 event_id（在列表中选中告警时页面总会发送）：查出它的风机和开始时间；ID 不存在返回 400 错误，而不是空结果；
        #   2. 只有 风机 + 开始时间（旧链接、查询表单）：按来源行取该秒的第一条告警，与 queries.py 规则相同。
        # same_second 列出同一秒的其他告警，页面据此提供切换；它们的时间窗相同，因为时间窗只取决于开始时间。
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
        interval = alarm_interval(event_start, df)
        interval.pop("sentence")
        # Window alarms (q3_window_events.rq): every alarm of this turbine that overlaps the window,
        # for the timeline above the charts. Older course clones without the query get an empty list.
        # 窗口内告警（q3_window_events.rq）：与时间窗重叠的本风机所有告警，供图表上方的时间线使用。
        # 没有该查询的旧版课程仓库返回空列表。
        window, wtext = [], ""
        if event_id and hasattr(sq, "window_events"):
            wdf, wtext = sq.window_events(st, event_id, before_min, after_min)
            window = _records(wdf)
            files.append("q3_window_events.rq")
        extra = {"event_id": event_id, "event_start": event_start, "turbine": turbine,
                 "same_second": same, "alarm_interval": interval, "window_events": window,
                 "window_sparql": wtext}
    else:
        raise ValueError(f"unknown query {name}")
    return {"query": name, "params": params, "note": note, "columns": list(df.columns),
            "rows": _records(df), "count": len(df), "path": PATHS[name],
            "sparql": text, "sparql_files": [f"rdf/queries/{f}" for f in files], **extra}


# The SPARQL console is read-only by construction: Store.query() cannot run updates, and these
# keywords are refused before the query reaches the store anyway. SERVICE would make the server
# contact other endpoints, so it is refused too.
# SPARQL 控制台从结构上就是只读的：Store.query() 不能执行更新，而且这些关键字在查询到达存储之前
# 就会被拒绝。SERVICE 会让服务器去访问其他端点，所以也拒绝。
_FORBIDDEN = re.compile(r"\b(INSERT|DELETE|LOAD|CLEAR|DROP|CREATE|ADD|MOVE|COPY|SERVICE)\b", re.I)


def run_sparql(query: str, limit: int = 500) -> dict:
    """Run a SELECT query typed by the user. Store.query() cannot change the store (updates need
    Store.update()); SERVICE is refused so that no other server is contacted. Only the first
    `limit` rows are returned.

    执行用户输入的只读 SELECT，拒绝 SERVICE 以避免访问外部服务器，并按 limit 截取结果。
    """
    kg_rdf, _ = rdf_modules()
    text = query.strip()
    if not re.search(r"\bSELECT\b", text, re.I) or _FORBIDDEN.search(text):
        raise ValueError("Only SELECT queries over this graph are allowed here.")
    if not re.search(r"\bPREFIX\b", text, re.I):
        text = kg_rdf.SPARQL_PREFIXES + text
    try:
        # Results are streamed: stop after `limit` rows and flag `truncated`, so a query such as
        # "SELECT * WHERE { ?s ?p ?o }" cannot send 3 million rows to the browser.
        # 结果逐行读取：读到 limit 行就停止并标记 truncated，像 "SELECT * WHERE { ?s ?p ?o }"
        # 这样的查询也不会把 300 万行发给浏览器。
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
    """SHACL validation summary written by kelmarsh_kg/validate_shacl.py ({} if not run). / 读取课程项目保存的 SHACL 校验摘要，未执行时返回空字典。"""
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
# 溯源证据
def _allowed_source(file_name: str) -> Path:
    """Only the four Kelmarsh source files and the manual table may be opened. / 仅允许打开四份 Kelmarsh 源文件及人工映射表。"""
    # Security: the file name comes from the browser, so it must match the Kelmarsh naming
    # pattern and resolve inside DATA_DIR (no "../" path traversal). If the raw data were not
    # downloaded, the error starts with RAW_DATA_MISSING so the page can explain how to get it.
    # 安全：文件名来自浏览器，所以必须符合 Kelmarsh 的命名模式，并且解析后位于 DATA_DIR 内
    # （不允许 "../" 路径穿越）。没有下载原始数据时，错误信息以 RAW_DATA_MISSING 开头，页面据此说明如何获取。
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
    """The cited line of a source file, split into fields and paired with the header. / 读取引用的来源行，将字段值和表头对应起来。"""
    # Returns {file, line, header_line, header, values, raw}: the drawer shows each value next to
    # its column name and highlights the columns the page cited. The file is read line by line up
    # to the wanted line (SCADA files are large); results are cached for repeated clicks.
    # 返回 {file, line, header_line, header, values, raw}：抽屉把每个值与列名并排显示，并高亮页面
    # 所引用的列。文件逐行读到目标行为止（SCADA 文件很大）；结果有缓存，重复点击不会重读。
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
