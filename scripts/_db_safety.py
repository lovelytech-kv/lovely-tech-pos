"""Backwards-compatible import for the shared database safety guard.

The implementation moved to ``backend/app/backup/safety.py`` so the packaged
application (and the restore drill) does not depend on the repository's
``scripts/`` folder. Existing operator scripts keep importing this module.
"""
from __future__ import annotations

import sys
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from app.backup.safety import (  # noqa: E402,F401
    ALLOW_ENV,
    assert_safe_target,
    database_name,
    print_target,
)

__all__ = ["ALLOW_ENV", "assert_safe_target", "database_name", "print_target"]
