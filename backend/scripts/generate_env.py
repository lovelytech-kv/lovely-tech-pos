"""Create ``C:\\ProgramData\\LovelyTechPOS\\.env`` for a SERVER install.

Run before starting a source checkout against a locally provisioned
PostgreSQL, or let the packaged backend call the same logic automatically:

    python backend/scripts/generate_env.py [--force]

The installer writes ``db_credentials.json`` next to the target ``.env``.
When that file is missing a random password is generated and persisted, so a
later restart reuses exactly the same credentials.
"""
from __future__ import annotations

import sys
from pathlib import Path

# Allow both "python backend/scripts/generate_env.py" and "-m scripts..."
# from the backend directory.
BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.env_bootstrap import ensure_default_env, env_file_path  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)

    if "--help" in args or "-h" in args:
        print(__doc__)
        return 0

    force = "--force" in args
    path = ensure_default_env(force=force)
    if path is None:
        print(f"Failed to create .env at {env_file_path()}", file=sys.stderr)
        return 1
    print(f"Deployment environment ready: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
