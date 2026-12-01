from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates

from app.kelmarsh import store
from app.paths import TEMPLATE_DIR


# HTML pages. Each route only picks a template; the data is fetched by the page's own script from
# /api/kg/*. Jinja templates share base.html (navigation, evidence drawer, scripts).
# HTML 页面。每个路由只选择模板；数据由页面自己的脚本从 /api/kg/* 获取。所有 Jinja 模板共用
# base.html（导航、原文抽屉、公共脚本）。
router = APIRouter(tags=["pages"])
templates = Jinja2Templates(directory=str(TEMPLATE_DIR))


# three entries in the main navigation; each page belongs to one of them
# 主导航有三个入口，每个页面归入其中一个入口。
GROUP = {"investigate": "investigate", "turbine": "turbines",
         "overview": "method", "structure": "method", "queries": "method", "statistics": "method", "checks": "method"}


def _page(request: Request, name: str, active: str, **context):
    # the turbines in the navigation come from the built graph (build_summary.json)
    # 导航中的风机来自图谱构建摘要。
    return templates.TemplateResponse(request=request, name=name,
                                      context={"active": active, "group": GROUP[active],
                                               "turbines": store.scope_turbines(), **context})


@router.get("/", response_class=HTMLResponse)
def investigate_page(request: Request):
    """Alarm investigation: alarm ledger, the selected alarm, its signals and evidence. / 告警调查页面包括告警台账、选中的事件、信号和证据。"""
    return _page(request, "investigate.html", "investigate")


@router.get("/method", response_class=HTMLResponse)
def overview_page(request: Request):
    """Method and validation: scope, graph size and checks (the former overview page). / 方法与校验页面展示数据范围、图谱规模和检查结果。"""
    return _page(request, "overview.html", "overview")


# Only turbines that are in the built graph have a page; any other number is a clear 404.
# 只有已构建进图谱的风机才有页面；其他编号直接返回 404。
@router.get("/turbine/{number}", response_class=HTMLResponse)
def turbine_page(request: Request, number: int):
    if number not in store.scope_turbines():
        raise HTTPException(status_code=404, detail=f"Kelmarsh {number} is not in the built graph")
    return _page(request, "turbine.html", "turbine", number=number)


@router.get("/structure", response_class=HTMLResponse)
def structure_page(request: Request):
    return _page(request, "structure.html", "structure")


@router.get("/queries", response_class=HTMLResponse)
def queries_page(request: Request):
    return _page(request, "queries.html", "queries")


@router.get("/statistics", response_class=HTMLResponse)
def statistics_page(request: Request):
    return _page(request, "statistics.html", "statistics")


@router.get("/checks", response_class=HTMLResponse)
def checks_page(request: Request):
    return _page(request, "checks.html", "checks")
