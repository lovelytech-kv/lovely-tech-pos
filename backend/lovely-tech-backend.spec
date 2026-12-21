# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for the shop backend (onedir, windowed build).

Build from ``backend/``:

    pyinstaller lovely-tech-backend.spec --clean --noconfirm

Output: ``backend/dist/lovely-tech-backend/lovely-tech-backend.exe`` (plus the
``_internal`` folder). ``dist/`` and ``build/`` are gitignored; binaries are
never committed.
"""
import os
from PyInstaller.utils.hooks import collect_all, collect_submodules

datas = []
binaries = []
hiddenimports = []

# Runtime libraries. Collecting package metadata/data avoids the classic
# missing-module failures in frozen ASGI apps (pydantic internals, SQLAlchemy
# dialect plugins, uvicorn protocol implementations).
for pkg in [
    "fastapi",
    "pydantic",
    "pydantic_settings",
    "sqlalchemy",
    "psycopg",
    "psycopg_binary",
    "alembic",
    "uvicorn",
    "starlette",
    "anyio",
    "h11",
    "click",
    "dotenv",
    "multipart",
    "argon2",
    "cryptography",
    "zeroconf",
    "openpyxl",
    "reportlab",
]:
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

# Every app module, including routes registered through the aggregate router.
hiddenimports += collect_submodules("app")

datas += [
    ("alembic", "alembic"),                         # migration scripts + versions
    ("alembic.ini", "."),                            # config next to cwd
    ("app/backup/expected_schema.json", "app/backup"),
]
if os.path.isfile("app/core/build_info.json"):
    datas += [("app/core/build_info.json", "app/core")]

hiddenimports += [
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.lifespan.on",
]

a = Analysis(
    ["run.py"],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    # Dev-only dependencies must never ship in the shop build.
    excludes=["tkinter", "matplotlib", "IPython", "pytest", "playwright", "selenium"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="lovely-tech-backend",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    # Windowed build: the backend is started by the desktop shell and must not
    # open a console window on the shop laptop. ``run.py`` redirects stdout and
    # stderr to <install>/logs/backend.log when no console is attached.
    console=False,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="lovely-tech-backend",
)
