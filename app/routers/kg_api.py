"""JSON API over the Kelmarsh Task 1 knowledge graph (read-only). Every data request is
answered by a SPARQL query over the RDF version of the graph (see app/kelmarsh/store.py)."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.kelmarsh import store

router = APIRouter(prefix="/api/kg", tags=["kelmarsh-kg"])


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
    """Whether the graph is loaded yet (it is loaded in the background at start-up)."""
    return {"loaded": store.is_loaded(), "kg_dir": str(store.KG_DIR), "backend": "SPARQL (Oxigraph, in memory)"}


@router.get("/meta")
def meta():
    """Turbines, years and loaded alarm days of the built graph, and default query parameters."""
    return _call(store.meta)


@router.get("/overview")
def overview():
    return _call(store.overview)


@router.get("/turbines")
def turbines():
    return _call(store.turbines)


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
    """Signals; with `turbine`, observation and missing-value counts of that turbine only."""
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
    it, by turbine and start time (the first alarm of that second)."""
    return _call(store.run_query, "q3", event_id=event_id, turbine=turbine, event_start=event_start,
                 before_min=before_min, after_min=after_min)


@router.get("/evidence")
def evidence(file: str, line: int = Query(..., ge=1)):
    """The cited line of a source CSV file, with its header."""
    return _call(store.source_line, file, line)


class SparqlRequest(BaseModel):
    query: str = Field(..., max_length=20000)
    limit: int = Field(500, ge=1, le=5000)


@router.post("/sparql")
def sparql(req: SparqlRequest):
    """Run a SELECT query over the graph (standard prefixes are added when the query has none)."""
    return _call(store.run_sparql, req.query, req.limit)
