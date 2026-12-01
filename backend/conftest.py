"""Load the repo-root test DB guard for runs that start inside backend/.

``backend/pyproject.toml`` also contains ``[tool.pytest.ini_options]``.  When
pytest is invoked with an explicit path such as ``backend/tests/...``, it picks
that file and sets ``rootdir`` to ``backend`` — so the repo-root ``conftest.py``
would never be imported.  This shim executes the one canonical guard from the
root so the protection applies from either working directory.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

_ROOT_GUARD = Path(__file__).resolve().parents[1] / "conftest.py"

if _ROOT_GUARD.is_file():
    _spec = importlib.util.spec_from_file_location("ltpos_root_test_db_guard", _ROOT_GUARD)
    _guard = importlib.util.module_from_spec(_spec)
    assert _spec.loader is not None
    _spec.loader.exec_module(_guard)
