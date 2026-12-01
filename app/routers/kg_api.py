"""JSON API over the Kelmarsh Task 1 knowledge graph (read-only). Every data request is
answered by a SPARQL query over the RDF version of the graph (see app/kelmarsh/store.py).

提供 Task 1 图谱的只读 JSON API，通过 SPARQL 从 RDF 图中取数。

Each route is thin: FastAPI validates and converts the query parameters (types, regex patterns,
ranges), then one store function does the work. Validation here means a malformed date or
event id never reaches the SPARQL layer.
每个路由都很薄：FastAPI 校验并转换查询参数（类型、正则、范围），然后由一个 store 函数完成工作。
在这里校验，格式错误的日期或事件 ID 就不会进入 SPARQL 层。
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.kelmarsh import store

router = APIRouter(prefix="/api/kg", tags=["kelmarsh-kg"])


# _call maps store errors to HTTP status codes the pages understand:
#   KGUnavailable     -> 503  the course project / graph is not found (setup problem)
#   FileNotFoundError -> 404  e.g. the raw CSV for the evidence drawer is not downloaded
#   ValueError        -> 400  bad input, e.g. unknown event id or a non-SELECT query
# The page shows the "detail" text, so each error explains itself.
# _call 把 store 的异常映射为页面能理解的 HTTP 状态码：
#   KGUnavailable -> 503：找不到课程项目或图谱（环境配置问题）；
#   FileNotFoundError -> 404：例如原文抽屉需要的原始 CSV 没有下载；
#   ValueError -> 400：输入错误，例如事件 ID 不存在或查询不是 SELECT。
# 页面会显示 "detail" 文本，每个错误都能自我说明。
def _call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except store.KGUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/status")
def status():
    """Whether the graph is loaded yet (it is loaded in the background at start-up), and which
    version: the kelmarsh_kg commit and the SHA-256 of the loaded RDF export (store.provenance).

    返回启动后在后台加载的图谱是否就绪，以及版本：课程仓库提交号和已载入 RDF 导出文件的 SHA-256。
    """
    return {"loaded": store.is_loaded(), "kg_dir": str(store.KG_DIR), "backend": "SPARQL (Oxigraph, in memory)",
            **store.provenance()}


@router.get("/meta")
def meta():
    """Turbines, years and loaded alarm days of the built graph, and default query parameters. / 返回图谱的风机、年份、已加载的告警日及查询默认值。"""
    return _call(store.meta)


@router.get("/overview")
def overview():
    return _call(store.overview)


@router.get("/turbines")
def turbines():
    return _call(store.turbines)


# GET /api/kg/events?turbine=&code=&status=&day=  -> list of alarms with their source lines.
# GET /api/kg/events?turbine=&code=&status=&day= -> 告警列表，带来源行。
@router.get("/events")
def events(turbine: int | None = None, code: int | None = None, status: str | None = None,
           day: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$")):
    return _call(store.events, turbine, code, status, day)


@router.get("/alarm-days/{turbine}")
def alarm_days(turbine: int):
    return _call(store.alarm_days, turbine)


@router.get("/codes")
def codes():
    return _call(store.codes)


@router.get("/signals")
def signals(turbine: int | None = None):
    """Signals; with `turbine`, observation and missing-value counts of that turbine only. / 列出信号；指定 turbine 时仅统计该风机的观测数和缺失值。"""
    return _call(store.signals, turbine)


@router.get("/components")
def components():
    return _call(store.components)


@router.get("/statistics")
def statistics():
    return _call(store.statistics)


@router.get("/checks")
def checks():
    return _call(lambda: {"results": store.check_results(), "sample": store.fact_sample(),
                          "shacl": store.shacl_results()})


# Q1-Q3: the defaults are the report examples, so opening the URL without parameters reproduces
# the report. Patterns restrict day and component to safe text before they reach SPARQL.
# Q1-Q3：默认值就是报告中的示例，不带参数打开 URL 即可复现报告结果。正则把日期和部件限制为
# 安全文本，之后才会进入 SPARQL。
@router.get("/query/q1")
def query_q1(turbine: int = 6, day: str = Query("2021-02-05", pattern=r"^\d{4}-\d{2}-\d{2}$"),
             component: str = Query("gearbox", pattern=r"^[a-z_]+$")):
    return _call(store.run_query, "q1", turbine=turbine, day=day, component=component)


@router.get("/query/q2")
def query_q2(code: int = 1050):
    return _call(store.run_query, "q2", code=code)


@router.get("/query/q3")
def query_q3(event_id: str | None = Query(None, pattern=r"^event:Kelmarsh_\d+:L\d+$"),
             turbine: int = 6,
             event_start: str = Query("2021-02-05 08:33:07", pattern=r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$"),
             before_min: int = Query(60, ge=0, le=720), after_min: int = Query(30, ge=0, le=720)):
    """The alarm is chosen by `event_id` (several alarms can start in the same second); without
    it, by turbine and start time (the first alarm of that second).

    优先按事件 ID 精确选中告警，否则取指定风机在该秒内的首个告警。
    """
    return _call(store.run_query, "q3", event_id=event_id, turbine=turbine, event_start=event_start,
                 before_min=before_min, after_min=after_min)


# GET /api/kg/evidence?file=&line= : the evidence drawer. The file name is checked again in
# store._allowed_source (only Kelmarsh source files and the manual table).
# GET /api/kg/evidence?file=&line=：原文抽屉。文件名会在 store._allowed_source 中再次检查
# （只允许 Kelmarsh 源文件和人工映射表）。
@router.get("/evidence")
def evidence(file: str, line: int = Query(..., ge=1)):
    """The cited line of a source CSV file, with its header. / 读取 CSV 中引用的来源行和表头。"""
    return _call(store.source_line, file, line)


# POST body of the SPARQL console; limits keep a single request small (query length, rows).
# SPARQL 控制台的 POST 请求体；长度和行数限制让单个请求保持很小。
class SparqlRequest(BaseModel):
    query: str = Field(..., max_length=20000)
    limit: int = Field(500, ge=1, le=5000)


@router.post("/sparql")
def sparql(req: SparqlRequest):
    """Run a SELECT query over the graph (standard prefixes are added when the query has none). / 在图谱上执行 SELECT；查询未声明前缀时补充标准前缀。"""
    return _call(store.run_sparql, req.query, req.limit)
