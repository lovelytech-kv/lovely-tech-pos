"""Public discovery endpoint.

GET /discovery/info returns only non-sensitive identity/protocol information.
It shares its payload builder with the UDP discovery responder.
"""
from fastapi import APIRouter

from app.core.discovery import build_discovery_identity

router = APIRouter(tags=["discovery"])


@router.get("/discovery/info")
def discovery_info() -> dict:
    return build_discovery_identity()
