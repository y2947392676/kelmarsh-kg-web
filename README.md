# Kelmarsh Wind Farm Knowledge Graph — web front end

A web front end for the Task 1 knowledge graph of the course project
[kelmarsh-wind-farm-kg](https://github.com/y2947392676/kelmarsh-wind-farm-kg)
(SPbPU, Knowledge Engineering and Knowledge Management; author Wu Haoyang).
Every number shown comes from the Kelmarsh graph, and every fact can be traced to its source
file and line. All data are read with **SPARQL** from the RDF version of the graph
(W3C SOSA/SSN, PROV-O, SKOS; see section 4 of the course project README). The page framework
(FastAPI, page theme, ECharts charts, 3D turbine viewer) comes from the author's earlier
wind-farm demo; its simulated data are not used.

中文简介：这是 Kelmarsh Task 1 知识图谱的网页前端。页面上的所有数字都来自 Kelmarsh 知识图谱，
每条事实都能追溯到原始文件的行号。所有数据都用 **SPARQL** 从图谱的 RDF 版本中查询
（复用 W3C 的 SOSA/SSN、PROV-O、SKOS 词汇）。页面框架（FastAPI、页面主题、ECharts 图表、3D 风机模型）
沿用作者之前的风电场演示项目，那个项目的模拟数据没有使用。

## 1. Install and start

This app reads the graph of the course project, so clone both repositories **into the same
folder**:

```bash
git clone https://github.com/y2947392676/kelmarsh-wind-farm-kg.git
git clone https://github.com/y2947392676/kelmarsh-kg-web.git
cd kelmarsh-kg-web
pip install -r requirements.txt
python main.py
```

Open http://127.0.0.1:8000 .

- No raw data are needed: at start-up the RDF graph committed in
  `kelmarsh-wind-farm-kg/output/rdf/kelmarsh_task1.nt.gz` (3,001,601 triples) and `rdf/ontology.ttl`
  are loaded into an in-memory Oxigraph SPARQL store (about 10 s). After that, pages and queries
  answer within a second or two.
- Stop the app with **Ctrl+C** in the same terminal.
- **Which graph version is shown.** The footer of every page shows the commit of the course clone it
  reads and the SHA-256 of the RDF export it loaded (also in `GET /api/kg/status`). Compare with
  `git -C ../kelmarsh-wind-farm-kg log -1` and `sha256sum ../kelmarsh-wind-farm-kg/output/rdf/kelmarsh_task1.nt.gz`.
  The tag `task1-final` marks the Task 1 submission in both repositories.
  每个页面的页脚显示读取的课程仓库提交号和已载入 RDF 导出文件的 SHA-256；两个仓库的 `task1-final` 标签对应 Task 1 提交版本。
- The **evidence panel** (the cited line of the original CSV file) needs the raw Kelmarsh files.
  Download `Kelmarsh_SCADA_2021_4456.zip` (467 MB) from https://zenodo.org/records/16807551 and
  unzip it to `kelmarsh-wind-farm-kg/raw_data/Kelmarsh_SCADA_2021_4456/` (see that README).
  Without them, the panel says that the file is missing; everything else works.

**Settings** (set them in the same terminal before `python main.py`):

| Setting | Windows PowerShell | Windows cmd | macOS / Linux |
|---|---|---|---|
| Another port (default 8000) | `$env:PORT="8765"` | `set PORT=8765` | `export PORT=8765` |
| Turn off auto-reload | `$env:UVICORN_RELOAD="false"` | `set UVICORN_RELOAD=false` | `export UVICORN_RELOAD=false` |
| Course project in another folder | `$env:KELMARSH_KG_DIR="D:\path\to\kelmarsh-wind-farm-kg"` | `set KELMARSH_KG_DIR=D:\path\to\kelmarsh-wind-farm-kg` | `export KELMARSH_KG_DIR=/path/to/kelmarsh-wind-farm-kg` |

**If it does not run**

- `python` or `pip` is not found, or a module such as `fastapi` is missing: the terminal is not using
  the Python that has the packages. Use the Anaconda Prompt, or call that Python directly, e.g.
  `D:\anaconda3\python.exe main.py`.
- The page shows `503 ... kelmarsh_kg not found`: the course project is not next to this folder.
  Clone it into the same parent folder, or set `KELMARSH_KG_DIR` (table above).
- Port 8000 is busy (e.g. another copy is still running): the app starts on the next free port and
  prints the address to open, e.g. `starting on http://127.0.0.1:8001 instead`.
- The first page shows "Loading the knowledge graph": wait about 10 seconds; this happens only once
  after each start.

## 2. Pages / 页面

The main navigation has three entries: **Alarm investigation 告警调查**, **Turbines & signals
风机与信号** and **Method & validation 方法与验证** (with its own sub-navigation).

| Page | Address | Content |
|---|---|---|
| Alarm investigation 告警调查 | `/` | One screen per alarm: the alarm ledger with filters (turbine, status, code/message/id, date range, sort; ↑ ↓ keys), and for the selected alarm its summary with the cited Status row, alarms in the same second, how often its code occurs, the 13 signals before and after it on one UTC time axis (Q3, window adjustable), the values with their SCADA rows, and its place in the graph with the SPARQL that was run. The address keeps the alarm, window, signals and filters (`#event=event:Kelmarsh_6:L842&before=120`), so a link reopens the same view. The "Related signals (Q5)" view is reserved for Task 2 |
| Overview 概况 | `/method` | Key numbers, scope, the turbines, node and edge counts |
| Turbine 风机详情 | `/turbine/1`, `/turbine/6` | 3D model: click a part to see its real signals; alarm calendar; all alarm events; signals 60 min before and 30 min after the selected alarm |
| Structure 图谱结构 | `/structure` | Schema (6 node types, 5 relationships), component–signal links from the manual table, stable identifiers |
| Queries 查询 | `/queries` | Q1–Q3 with editable, searchable parameters, path diagram with real node ids, the SPARQL query that was run, charts, result tables; **SPARQL console** (`/queries#sparql`) for any SELECT query, with examples |
| Statistics 统计 | `/statistics` | Alarms per month, top alarm codes, observations and missing values per signal, records outside the scope |
| Data checks 数据检查 | `/checks` | Integrity checks, rebuild and repeated import, SHACL validation of the RDF graph, the 50 sampled facts with the author's manual verdicts |

**Searching in the queries.** Q1 suggests only the loaded alarm days of the chosen turbine
(with their alarm counts) and finds a component by English or Chinese words (`gear`, `发电机`).
Q2 finds a code by number or by words of its message (`gear` → 1700 "High temp. gear bearing 1").
Q3 has a search list of the turbine's alarms (date, code or message); click one to run the query.
Clicking an event in a Q2 result opens it in Q3.

Every result row has a source button (e.g. `Status K6 · L842`). It opens the **evidence
panel**: the cited line of the original CSV file, the cited fields highlighted and their
Excel cell addresses.

The JSON API is under `/api/kg/` (documentation at `/docs`). Every list and number comes from a
SPARQL query (`app/kelmarsh/store.py`). Q1–Q3 run the course project's query files
`rdf/queries/*.rq` unchanged except for the parameter line; the response includes the exact
SPARQL text. The course project checks that these queries give the same answers as its
NetworkX queries (`sparql_queries.py`), so the answers are the same as in the Task 1 report.
`POST /api/kg/sparql` with `{"query": "SELECT ..."}` runs a SELECT query of the console
(read-only store access; `SERVICE` and update keywords are refused; at most 500 rows).

## 3. Adding data (more turbines or years)

The app has no fixed list of turbines, years, codes, components or signals: all of them are
read from the built graph.

1. In the course project, widen the scope (`TURBINES`, `SCOPE_YEAR` in `kg_common.py`; for other
   years also the matching Kelmarsh files) and run `python build.py && python checks.py`,
   then `python export_rdf.py` and `python validate_shacl.py`.
2. Restart this app (the graph is loaded once at start-up).

New turbines then appear in the navigation and in the query forms, new years in the alarm
calendar and the monthly statistics, new codes and components in the search lists. Two things
are maintained by hand: the Chinese labels of signal and component names (`kg_i18n.js`; new
names are shown in English only) and the link between 3D model parts and graph components
(`page_turbine.js`; a new component is linked when its id contains the part name, e.g.
`generator_cooling` → generator).

## 4. Tests

```bash
python -m pytest -q tests
```

`tests/test_kg_web.py` checks that every page loads and that the API returns the numbers of the
Task 1 report (414,506 nodes, 828,863 edges, Q2 = 10 events on lines 842–873, …), that the
queries are sent as SPARQL, that the console refuses updates and remote `SERVICE` calls, and that
the SHACL report shows 0 violations.

## 5. Project layout

| Path | Content |
|---|---|
| `main.py` | FastAPI app |
| `app/kelmarsh/store.py` | SPARQL access to the course project's RDF graph; its checks, query files and source files |
| `app/routers/kg_api.py`, `app/routers/pages.py` | JSON API and pages |
| `app/templates/` | Page templates (`base.html` + one per page) |
| `app/static/js/kg_i18n.js` | Chinese / English interface (data values are never translated) |
| `app/static/js/kg_app.js` | Shared helpers: API, tables, evidence panel, path diagram |
| `app/static/js/page_*.js` | One script per page |
| `app/static/js/turbine3d_app.js` | 3D turbine viewer (three.js) |
| `app/static/models/`, `app/static/vendor/` | 3D model files; ECharts, three.js and Draco decoder |

## 6. Use of LLMs

Claude Code (Claude Opus 5.5, 2026-11-17, 2026-11-30 and 2026-12-01) and Codex (2026-11-30) assisted with
implementation, review and documentation. The application displays the course graph and its source records.
The API tests check the expected query results. The course repository records the use of AI tools and the
verification procedure. [Course reproducibility record](https://github.com/y2947392676/kelmarsh-wind-farm-kg#8-use-of-llms)

Claude Code 和 Codex 辅助了实现、审查及文档整理。网页展示课程图谱及其来源记录，查询结果通过 API 测试核验。
