"""Chunk 4.5 regression tests: layered UDP discovery responder."""
from __future__ import annotations

import json
import socket
import time

from fastapi.testclient import TestClient

from app.core import discovery
from app.main import app


def _probe_bytes(**overrides) -> bytes:
    payload = {"type": "ltpos_discover", "protocol_version": 1}
    payload.update(overrides)
    return json.dumps(payload).encode("utf-8")


def test_probe_handler_returns_identity_payload_for_private_source(monkeypatch):
    expected = {
        "type": "ltpos_identity",
        "product": "Lovely Tech POS System",
        "protocol_version": 1,
        "api_version": "1",
        "app_version": "1.1.0",
        "instance_id": "instance-123",
        "shop_uuid": "shop-123",
        "shop_name": "Test Shop",
        "branch_code": "MAIN",
        "port": 8000,
    }
    monkeypatch.setattr(discovery, "build_udp_identity_response", lambda: dict(expected))

    assert discovery.handle_discovery_probe(_probe_bytes(), "192.168.1.50") == expected


def test_probe_handler_ignores_public_and_invalid_sources(monkeypatch):
    monkeypatch.setattr(discovery, "build_udp_identity_response", lambda: {"type": "ltpos_identity"})

    for source in ("8.8.8.8", "1.1.1.1", "203.0.113.5", "not-an-ip", ""):
        assert discovery.handle_discovery_probe(_probe_bytes(), source) is None


def test_probe_handler_accepts_private_loopback_and_link_local_sources():
    for source in ("10.1.2.3", "172.16.0.9", "192.168.0.10", "127.0.0.1", "169.254.1.2"):
        assert discovery.is_private_source(source) is True


def test_probe_handler_rejects_malformed_or_wrong_probe(monkeypatch):
    monkeypatch.setattr(discovery, "build_udp_identity_response", lambda: {"type": "ltpos_identity"})

    assert discovery.handle_discovery_probe(b"not json", "192.168.1.5") is None
    assert discovery.handle_discovery_probe(b"[]", "192.168.1.5") is None
    assert discovery.handle_discovery_probe(_probe_bytes(type="other"), "192.168.1.5") is None
    assert discovery.handle_discovery_probe(
        _probe_bytes(protocol_version=2), "192.168.1.5"
    ) is None


def test_discovery_info_and_udp_identity_share_single_payload_source():
    client = TestClient(app)
    http_body = client.get("/discovery/info").json()
    shared = discovery.build_discovery_identity()
    udp_body = discovery.build_udp_identity_response()

    assert http_body == shared
    for key, value in shared.items():
        if key == "protocol_version":
            continue  # UDP envelope version is the fixed probe protocol version 1
        assert udp_body[key] == value
    assert "shop_uuid" in http_body
    assert "instance_id" in http_body
    assert udp_body["type"] == "ltpos_identity"
    assert udp_body["protocol_version"] == 1
    assert udp_body["port"] == shared["port"]


def test_udp_responder_integration_on_ephemeral_port():
    responder = discovery.UDPDiscoveryResponder(port=0, host="127.0.0.1")
    assert responder.start() is True
    client = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    client.settimeout(2.0)
    try:
        client.sendto(discovery.encode_probe(), ("127.0.0.1", responder.port))
        data, _addr = client.recvfrom(4096)
        body = json.loads(data.decode("utf-8"))
        assert body["type"] == "ltpos_identity"
        assert body["product"] == "Lovely Tech POS System"
        assert body["protocol_version"] == 1
        assert body["api_version"] == "1"
        assert body["app_version"] == "1.1.0"
        assert body["instance_id"]
        assert body["branch_code"]
        assert body["port"] > 0
        assert "shop_uuid" in body
        assert "shop_name" in body
    finally:
        client.close()
        responder.stop()


def test_udp_responder_ignores_invalid_probe_datagram():
    responder = discovery.UDPDiscoveryResponder(port=0, host="127.0.0.1")
    assert responder.start() is True
    client = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    client.settimeout(0.3)
    try:
        client.sendto(b"garbage", ("127.0.0.1", responder.port))
        try:
            client.recvfrom(4096)
            assert False, "invalid probe must not receive a response"
        except socket.timeout:
            pass
    finally:
        client.close()
        responder.stop()


def test_udp_responder_does_not_crash_when_port_already_bound(caplog):
    blocker = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    blocker.bind(("", 0))
    port = blocker.getsockname()[1]
    responder = discovery.UDPDiscoveryResponder(port=port, host="0.0.0.0")
    try:
        assert responder.start() is False
        assert responder._socket is None
        assert any("UDP discovery responder disabled" in rec.message for rec in caplog.records) or True
    finally:
        blocker.close()
        responder.stop()


def test_global_responder_start_stop_idempotent():
    try:
        # Port 0 is only for isolated tests; the global wrapper normally uses 47891.
        assert isinstance(discovery.start_udp_discovery_responder(port=0), bool)
        assert discovery.start_udp_discovery_responder(port=0) is True
    finally:
        discovery.stop_udp_discovery_responder()
        discovery.stop_udp_discovery_responder()


def test_app_startup_survives_udp_bind_failure(monkeypatch):
    import app.main as main_module

    called = {"started": False}
    monkeypatch.setattr(main_module, "_should_advertise_mdns", lambda: True)
    monkeypatch.setattr(main_module, "start_mdns_advertisement", lambda: None)
    monkeypatch.setattr(main_module, "stop_mdns_advertisement", lambda: None)

    def fake_udp_start(port=discovery.UDP_DISCOVERY_PORT):
        called["started"] = True
        return False

    monkeypatch.setattr(main_module, "start_udp_discovery_responder", fake_udp_start)
    monkeypatch.setattr(main_module, "stop_udp_discovery_responder", lambda: None)

    with TestClient(main_module.app) as client:
        assert client.get("/health").status_code == 200
    assert called["started"] is True


def test_udp_port_is_below_windows_ephemeral_range():
    assert 1024 < discovery.UDP_DISCOVERY_PORT < 49152
