# Paths shared by routing and static-file serving / 路由和静态文件服务共用的路径
# BASE_DIR is the repository root; store.py looks for the course project next to it
# (BASE_DIR.parent / "kelmarsh_kg" or "kelmarsh-wind-farm-kg").
# BASE_DIR 是仓库根目录；store.py 在它旁边查找课程项目（BASE_DIR.parent / "kelmarsh_kg" 或 "kelmarsh-wind-farm-kg"）。
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parents[1]
APP_DIR = BASE_DIR / "app"
DATA_DIR = APP_DIR / "data"
STATIC_DIR = APP_DIR / "static"
TEMPLATE_DIR = APP_DIR / "templates"
