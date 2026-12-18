"""Layered LAN discovery helpers (Chunk 4.5).

Two discovery mechanisms share one identity payload:

* ``GET /discovery/info`` is the HTTP source of truth (used by the desktop
  subnet sweep and identity verification).
* A lightweight UDP responder on a fixed port answers JSON probes without
  depending on mDNS/zeroconf.  mDNS remains advertised alongside it.

UDP port choice
---------------
``UDP_DISCOVERY_PORT = 47891`` is intentionally:

* below the Windows dynamic/ephemeral port range (49152-65535) so the OS will
  not hand it out to an outbound connection before the server binds it;
* above 1024 so it needs no special privilege on any supported OS;
* outside common service ports (4789 VXLAN, 5353 mDNS, 5000/8000 HTTP) so it
  is unlikely to collide with another shop-LAN service.

The responder treats a bind failure (e.g. another POS instance already holds
the port) as a warning only: startup must never fail because UDP is busy.
"""
from __future__ import annotations

import ipaddress
import json
import logging
import socket
import threading
from typing import Any

from app.core.config import settings
from app.core.env_bootstrap import RELEASE_APP_VERSION
from app.core.instance import get_branch_code, get_instance_id

logger = logging.getLogger("uvicorn.error")

UDP_DISCOVERY_PORT = 47891
DISCOVERY_PROTOCOL_VERSION = 1
PROBE_TYPE = "ltpos_discover"
IDENTITY_TYPE = "ltpos_identity"
_MAX_DATAGRAM_BYTES = 4096

# Private + loopback + link-local ranges. Public/Internet sources never get an
# answer, so the responder cannot be used as an off-LAN reflector.
_ALLOWED_NETWORKS_V4 = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
)
_ALLOWED_NETWORKS_V6 = (
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
    ipaddress.ip_network("::1/128"),
)


def load_shop_identity() -> tuple[str | None, str | None]:
    """Read shop_uuid + shop_name from DB, falling back to branches.name.

    Mirrors the mDNS TXT record behaviour: old restores may have a NULL
    shop_name while branches.name holds the real name.
    """
    try:
        from sqlalchemy import select

        from app.db.session import get_session_factory
        from app.models.master import Branch
        from app.models.shop_identity import ShopIdentity

        db = get_session_factory()()
        try:
            shop = db.scalar(select(ShopIdentity).limit(1))
            shop_uuid = str(shop.shop_uuid) if shop else None
            shop_name = (shop.shop_name if shop else None) or None
            if not shop_name or not shop_name.strip():
                branch = db.scalar(select(Branch).order_by(Branch.created_at).limit(1))
                if branch and branch.name and branch.name.strip():
                    shop_name = branch.name.strip()
            return shop_uuid, shop_name
        finally:
            db.close()
    except Exception as exc:  # noqa: BLE001 - discovery must never crash startup
        logger.debug("Could not load shop identity for discovery: %s", exc)
    return None, None


def build_discovery_identity() -> dict[str, Any]:
    """Single source of truth for HTTP + UDP identity answers."""
    shop_uuid, shop_name = load_shop_identity()
    payload: dict[str, Any] = {
        "product": settings.app_name,
        "protocol_version": settings.protocol_version,
        "api_version": settings.api_version,
        "app_version": RELEASE_APP_VERSION,
        "instance_id": get_instance_id(),
        "branch_code": get_branch_code(),
        "port": int(settings.api_port),
        "shop_uuid": shop_uuid,
        "shop_name": shop_name,
    }
    return payload


def build_udp_identity_response() -> dict[str, Any]:
    """UDP identity response: shared HTTP payload + datagram envelope fields."""
    payload = build_discovery_identity()
    payload["type"] = IDENTITY_TYPE
    # The discovery probe/response envelope version is 1, separate from the
    # application's protocol_version advertised in the shared identity fields.
    payload["protocol_version"] = DISCOVERY_PROTOCOL_VERSION
    return payload


def is_private_source(source_ip: str) -> bool:
    """True only for private/loopback/link-local source addresses."""
    try:
        addr = ipaddress.ip_address((source_ip or "").strip())
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv4Address):
        return any(addr in net for net in _ALLOWED_NETWORKS_V4)
    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped is not None:
            return any(addr.ipv4_mapped in net for net in _ALLOWED_NETWORKS_V4)
        return any(addr in net for net in _ALLOWED_NETWORKS_V6)
    return False


def _parse_probe(data: bytes) -> dict[str, Any] | None:
    if not data or len(data) > _MAX_DATAGRAM_BYTES:
        return None
    try:
        parsed = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(parsed, dict):
        return None
    if parsed.get("type") != PROBE_TYPE:
        return None
    version = parsed.get("protocol_version")
    if isinstance(version, bool) or version != DISCOVERY_PROTOCOL_VERSION:
        return None
    return parsed


def handle_discovery_probe(data: bytes, source_ip: str) -> dict[str, Any] | None:
    """Pure probe -> response handler (no socket required).

    Returns the identity response dict for a valid probe from an allowed
    private-range source; otherwise returns ``None``.
    """
    if not is_private_source(source_ip):
        return None
    if _parse_probe(data) is None:
        return None
    return build_udp_identity_response()


def encode_probe() -> bytes:
    return json.dumps(
        {"type": PROBE_TYPE, "protocol_version": DISCOVERY_PROTOCOL_VERSION},
        separators=(",", ":"),
    ).encode("utf-8")


def encode_response(response: dict[str, Any]) -> bytes:
    return json.dumps(response, separators=(",", ":")).encode("utf-8")


class UDPDiscoveryResponder:
    """Background UDP listener answering discovery probes."""

    def __init__(self, port: int = UDP_DISCOVERY_PORT, host: str = "0.0.0.0") -> None:
        self.host = host
        self.port = int(port)
        self._socket: socket.socket | None = None
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()

    def start(self) -> bool:
        """Bind and start serving. Returns False (never raises) on failure."""
        if self._socket is not None:
            return True
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            sock.bind((self.host, self.port))
            sock.settimeout(0.5)
        except OSError as exc:
            logger.warning(
                "UDP discovery responder disabled: could not bind %s:%s (%s: %s)",
                self.host,
                self.port,
                type(exc).__name__,
                exc,
            )
            try:
                sock.close()
            except OSError:
                pass
            return False
        try:
            self.port = int(sock.getsockname()[1])
        except OSError:
            pass
        self._socket = sock
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._serve,
            name="ltpos-udp-discovery",
            daemon=True,
        )
        self._thread.start()
        logger.info("UDP discovery responder listening on %s:%d", self.host, self.port)
        return True

    def _serve(self) -> None:
        while not self._stop_event.is_set():
            sock = self._socket
            if sock is None:
                break
            try:
                data, addr = sock.recvfrom(_MAX_DATAGRAM_BYTES)
            except socket.timeout:
                continue
            except OSError:
                if self._stop_event.is_set():
                    break
                continue
            try:
                response = handle_discovery_probe(data, str(addr[0]))
                if response is not None:
                    sock.sendto(encode_response(response), addr)
            except Exception as exc:  # noqa: BLE001 - one bad packet must not kill the loop
                logger.debug("UDP discovery packet handling failed: %s", exc)

    def stop(self) -> None:
        self._stop_event.set()
        sock = self._socket
        self._socket = None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
        thread = self._thread
        self._thread = None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1.0)


_responder_lock = threading.Lock()
_responder: UDPDiscoveryResponder | None = None


def start_udp_discovery_responder(port: int = UDP_DISCOVERY_PORT) -> bool:
    """Start the process-wide responder (idempotent, never raises)."""
    global _responder
    with _responder_lock:
        if _responder is not None:
            return True
        responder = UDPDiscoveryResponder(port=port)
        if not responder.start():
            return False
        _responder = responder
        return True


def stop_udp_discovery_responder() -> None:
    global _responder
    with _responder_lock:
        responder = _responder
        _responder = None
    if responder is not None:
        responder.stop()
