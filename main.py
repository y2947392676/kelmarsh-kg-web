# FastAPI entry point and local server startup / FastAPI 入口与本地服务启动
import os
import socket

import uvicorn
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.kelmarsh import store
from app.paths import STATIC_DIR
from app.routers.kg_api import router as kg_api_router
from app.routers.pages import router as pages_router


DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8000


# Request routing: /static/* -> files, / and the page paths -> HTML templates (routers/pages.py),
# /api/kg/* -> JSON (routers/kg_api.py). Pages are rendered with almost no data; each page's
# script then fetches its data from the API, so the same API also serves the tests.
# 请求路由：/static/* -> 静态文件；/ 和各页面路径 -> HTML 模板（routers/pages.py）；
# /api/kg/* -> JSON（routers/kg_api.py）。页面渲染时几乎不带数据，由各页面脚本再从 API 取数，
# 测试也使用同一套 API。
app = FastAPI(
    title="Kelmarsh Wind Farm Knowledge Graph",
    description="Web front end for the Kelmarsh Task 1 knowledge graph (real data, every fact cites its source line).",
    version="2.0.0",
)


if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


app.include_router(pages_router)
app.include_router(kg_api_router)


# Start loading the RDF store in the background at start-up: the server answers at once, and by
# the time a user clicks, the ~20 s load is usually finished (/api/kg/status says when).
# 启动时在后台开始载入 RDF 存储：服务器立即可以响应，用户点击时约 20 秒的载入通常已经完成
# （/api/kg/status 可查看是否就绪）。
@app.on_event("startup")
def load_graph_in_background() -> None:
    store.warm_up()


# Port and host come from PORT/HOST (or WF_PORT/WF_HOST); if the port is taken, the next free
# one (up to +20) is used and printed, so starting a second copy does not fail.
# 端口和主机取自 PORT/HOST（或 WF_PORT/WF_HOST）；端口被占用时依次尝试后面最多 20 个端口并打印出来，
# 再启动一份也不会失败。
def get_requested_port(default: int = DEFAULT_PORT) -> int:
    raw_port = os.getenv("PORT") or os.getenv("WF_PORT")

    if not raw_port:
        return default

    try:
        port = int(raw_port)
    except ValueError as exc:
        raise ValueError("PORT/WF_PORT must be an integer.") from exc

    if not 1 <= port <= 65535:
        raise ValueError("PORT/WF_PORT must be between 1 and 65535.")

    return port


def is_port_available(port: int, host: str = DEFAULT_HOST) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)

        try:
            sock.bind((host, port))
        except OSError:
            return False

    return True


def resolve_server_port(host: str, requested_port: int, max_attempts: int = 20) -> int:
    upper_bound = min(65535, requested_port + max_attempts)

    for port in range(requested_port, upper_bound + 1):
        if is_port_available(port, host):
            return port

    raise RuntimeError(
        f"No available port found from {requested_port} to {upper_bound}."
    )


# Auto-reload is on by default for development; UVICORN_RELOAD=false turns it off (needed when
# the server runs in the background, e.g. for the screenshots).
# 开发时默认开启自动重载；UVICORN_RELOAD=false 可关闭（服务器在后台运行时需要，例如截图）。
def should_reload() -> bool:
    raw_value = os.getenv("UVICORN_RELOAD") or os.getenv("WF_RELOAD") or "true"
    return raw_value.strip().lower() not in {"0", "false", "no", "off"}


def run_server() -> None:
    host = os.getenv("HOST") or os.getenv("WF_HOST") or DEFAULT_HOST
    requested_port = get_requested_port()
    port = resolve_server_port(host, requested_port)

    if port != requested_port:
        print(
            f"Port {requested_port} is unavailable on {host}; "
            f"starting on http://{host}:{port} instead."
        )

    print(f"Knowledge graph project: {store.KG_DIR}")

    uvicorn.run(
        "main:app",
        host=host,
        port=port,
        reload=should_reload(),
    )


if __name__ == "__main__":
    run_server()
