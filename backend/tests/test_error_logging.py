"""Chunk 20 - error logging contract (ingest, redaction, rate limit, admin).

Database tests use the configured test database and remove every row they
create. The unhandled-500 test reuses the real app and patches one pure helper
so a genuine exception travels through the registered exception handler.

``TestClient(app)`` is used without a context manager: background tasks still
run, but the application lifespan (mDNS/backup/update loops) is not started,
which keeps these tests independent of the machine's production role.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, select, text

from app.api.routes import system as system_routes
from app.core.config import settings
from app.core.error_rate_limit import error_limit
from app.db.session import get_session_factory
from app.main import app
from app.models.error_log import ErrorLog
from tests.test_e2e_requirements import PASSWORD_ADMIN, _db_available, ctx  # noqa: F401

API = '/api/v1'


def _db_available_local() -> bool:
    try:
        with create_engine(settings.database_url).connect() as conn:
            conn.execute(text('SELECT 1'))
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(
    not (_db_available() and _db_available_local()), reason='PostgreSQL is not reachable'
)


@pytest.fixture(autouse=True)
def _isolate_limiter():
    error_limit.reset_all()
    yield
    error_limit.reset_all()


def _db():
    return get_session_factory()()


def _marker_filter(marker: str):
    return (
        ErrorLog.message.like(f'%{marker}%')
        | (ErrorLog.context_json['marker'].astext == marker)
    )


def _cleanup(marker: str) -> None:
    with _db() as db:
        db.execute(delete(ErrorLog).where(_marker_filter(marker)))
        db.commit()


def _row(marker: str) -> ErrorLog | None:
    with _db() as db:
        return db.scalar(
            select(ErrorLog)
            .where(_marker_filter(marker))
            .order_by(ErrorLog.occurred_at.desc())
            .limit(1)
        )


def test_public_ingest_redacts_pii_and_attaches_branch():
    marker = f'ing-{uuid.uuid4().hex[:8]}'
    payload = {
        'source': 'FRONTEND',
        'severity': 'ERROR',
        'error_type': 'TypeError',
        'message': (
            f'{marker} Cannot read x. password=SuperSecret123 '
            'token=abc123456 Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig'
        ),
        'stack_trace': 'Error at login\nAuthorization: Bearer supersecretstack',
        'context_json': {
            'marker': marker,
            'route': '/pos',
            'build_sha': 'test-sha',
            'browser_ua': 'pytest',
            'password': 'SuperSecret123',
            'access_token': 'abc123456',
            'customer': {'name': 'Asha', 'phone': '03001234567'},
        },
    }
    try:
        client = TestClient(app)
        response = client.post(f'{API}/system/errors', json=payload)
        assert response.status_code == 200, response.text
        assert response.json() == {'status': 'accepted'}

        row = _row(marker)
        assert row is not None
        assert row.source == 'FRONTEND'
        assert row.severity == 'ERROR'
        assert row.error_type == 'TypeError'
        assert row.branch_id is not None
        assert 'SuperSecret123' not in row.message
        assert 'abc123456' not in row.message
        assert 'password=[REDACTED]' in row.message
        assert 'token=[REDACTED]' in row.message
        assert 'eyJhbGciOiJIUzI1NiJ9.secret.sig' not in row.message
        assert 'supersecretstack' not in (row.stack_trace or '')
        assert row.context_json['password'] == '[REDACTED]'
        assert row.context_json['access_token'] == '[REDACTED]'
        assert row.context_json['customer'] == '[REDACTED]'
        assert row.context_json['route'] == '/pos'
        assert row.context_json['browser_ua'] == 'pytest'
        assert row.request_id
    finally:
        _cleanup(marker)


@pytest.mark.parametrize(
    'overrides',
    [
        {'source': 'BACKEND'},
        {'severity': 'CRITICAL'},
        {'message': ''},
        {'message': 'x' * 5001},
        {'error_type': 'T' * 129},
    ],
)
def test_ingest_validation(overrides):
    body = {
        'source': 'FRONTEND',
        'severity': 'ERROR',
        'message': 'valid message',
        **overrides,
    }
    client = TestClient(app)
    response = client.post(f'{API}/system/errors', json=body)
    assert response.status_code == 422, response.text


def test_ingest_rate_limit_returns_429():
    marker = f'rate-{uuid.uuid4().hex[:8]}'
    old_limit, old_window = error_limit.max_attempts, error_limit.window_seconds
    error_limit.max_attempts = 2
    error_limit.window_seconds = 60
    try:
        client = TestClient(app)
        first = client.post(f'{API}/system/errors', json={'message': marker + '-1'})
        second = client.post(f'{API}/system/errors', json={'message': marker + '-2'})
        third = client.post(f'{API}/system/errors', json={'message': marker + '-3'})
        assert first.status_code == 200
        assert second.status_code == 200
        assert third.status_code == 429
        assert int(third.headers['Retry-After']) >= 1
    finally:
        error_limit.max_attempts, error_limit.window_seconds = old_limit, old_window
        _cleanup(marker)


def test_admin_list_detail_and_auth_boundaries(ctx):  # noqa: F811
    marker = f'list-{uuid.uuid4().hex[:8]}'
    try:
        client = TestClient(app)
        client.post(f'{API}/system/errors', json={'message': marker})
        listed = client.get(
            f'{API}/admin/error-logs',
            params={'resolved': 'all', 'limit': 200},
            headers=ctx['A'],
        )
        assert listed.status_code == 200, listed.text
        body = listed.json()
        assert body['total'] >= 1
        assert any(item['message'].startswith(marker) for item in body['items'])

        found = next(item for item in body['items'] if item['message'].startswith(marker))
        detail = client.get(f'{API}/admin/error-logs/{found["id"]}', headers=ctx['A'])
        assert detail.status_code == 200
        assert detail.json()['message'].startswith(marker)

        cashier = client.get(f'{API}/admin/error-logs', headers=ctx['C'])
        assert cashier.status_code == 403

        anonymous = client.get(f'{API}/admin/error-logs')
        assert anonymous.status_code == 401
    finally:
        _cleanup(marker)


def test_resolve_requires_admin_reauth_and_tracks_resolver(ctx):  # noqa: F811
    marker = f'res-{uuid.uuid4().hex[:8]}'
    try:
        client = TestClient(app)
        client.post(f'{API}/system/errors', json={'message': marker})
        row = _row(marker)
        assert row is not None

        denied = client.post(
            f'{API}/admin/error-logs/{row.id}/resolve',
            headers=ctx['A'],
            json={'resolution_note': 'fixed', 'admin_password': 'wrong'},
        )
        assert denied.status_code == 401

        cashier = client.post(
            f'{API}/admin/error-logs/{row.id}/resolve',
            headers=ctx['C'],
            json={'resolution_note': 'nope', 'admin_password': PASSWORD_ADMIN},
        )
        assert cashier.status_code == 403

        ok = client.post(
            f'{API}/admin/error-logs/{row.id}/resolve',
            headers=ctx['A'],
            json={'resolution_note': 'Patched client', 'admin_password': PASSWORD_ADMIN},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()['resolved'] is True

        again = client.post(
            f'{API}/admin/error-logs/{row.id}/resolve',
            headers=ctx['A'],
            json={'resolution_note': 'Second try', 'admin_password': PASSWORD_ADMIN},
        )
        assert again.status_code == 200
        assert again.json()['already_resolved'] is True

        with _db() as db:
            saved = db.get(ErrorLog, row.id)
            assert saved is not None
            assert saved.resolved is True
            assert saved.resolved_at is not None
            assert saved.resolved_by is not None
            assert saved.resolution_note == 'Patched client'
    finally:
        _cleanup(marker)


def test_bulk_resolve_and_cleanup_never_deletes_unresolved(ctx):  # noqa: F811
    marker = f'clean-{uuid.uuid4().hex[:8]}'
    old = datetime.now(timezone.utc) - timedelta(days=40)
    try:
        with _db() as db:
            branch_id = db.execute(text('SELECT id FROM branches LIMIT 1')).scalar()
            rows = [
                ErrorLog(
                    branch_id=branch_id, occurred_at=old, source='FRONTEND',
                    severity='ERROR', message=f'{marker}-old-resolved',
                    resolved=True, resolved_at=old, resolution_note='old',
                ),
                ErrorLog(
                    branch_id=branch_id, occurred_at=old, source='FRONTEND',
                    severity='ERROR', message=f'{marker}-old-unresolved',
                    resolved=False,
                ),
                ErrorLog(
                    branch_id=branch_id, occurred_at=datetime.now(timezone.utc),
                    source='BACKEND', severity='ERROR', message=f'{marker}-recent-resolved',
                    resolved=True, resolved_at=datetime.now(timezone.utc),
                ),
            ]
            db.add_all(rows)
            db.commit()
            ids = [row.id for row in rows]

        client = TestClient(app)
        cleanup = client.delete(
            f'{API}/admin/error-logs/cleanup',
            params={'older_than_days': 30},
            headers=ctx['A'],
        )
        assert cleanup.status_code == 200, cleanup.text
        assert cleanup.json()['deleted'] >= 1

        bulk = client.post(
            f'{API}/admin/error-logs/bulk-resolve',
            headers=ctx['A'],
            json={
                'ids': [str(ids[1]), str(ids[2])],
                'resolution_note': 'Bulk fixed',
                'admin_password': PASSWORD_ADMIN,
            },
        )
        assert bulk.status_code == 200, bulk.text
        assert bulk.json()['resolved_count'] >= 1

        with _db() as db:
            assert db.get(ErrorLog, ids[0]) is None, 'resolved+old row should be deleted'
            unresolved = db.get(ErrorLog, ids[1])
            assert unresolved is not None, 'unresolved row must never be deleted'
            assert unresolved.resolved is True
            assert unresolved.resolution_note == 'Bulk fixed'
            recent = db.get(ErrorLog, ids[2])
            assert recent is not None, 'resolved but recent row must survive cleanup'
    finally:
        _cleanup(marker)


def test_stats_contract(ctx):  # noqa: F811
    client = TestClient(app)
    response = client.get(f'{API}/admin/error-logs/stats', headers=ctx['A'])
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {
        'total_unresolved', 'last_24h', 'last_7d', 'by_source', 'by_severity',
    }
    assert isinstance(body['total_unresolved'], int)
    assert set(body['by_source']).issubset({'FRONTEND', 'BACKEND'})
    assert set(body['by_severity']).issubset({'ERROR', 'FATAL', 'WARN'})


def test_unhandled_500_is_recorded(monkeypatch):
    marker = f'boom-{uuid.uuid4().hex[:8]}'
    original_at = system_routes._cache_at
    original_payload = system_routes._cache_payload

    def explode():
        raise RuntimeError(f'{marker} cannot build payload')

    monkeypatch.setattr(system_routes, '_build_payload', explode)
    monkeypatch.setattr(system_routes, '_cache_at', 0.0)
    monkeypatch.setattr(system_routes, '_cache_payload', None)
    try:
        client = TestClient(app, raise_server_exceptions=False)
        response = client.get(f'{API}/system/time')
        assert response.status_code == 500
        body = response.json()
        assert body['detail'] == 'Internal Server Error'
        assert body['request_id']

        row = _row(marker)
        assert row is not None
        assert row.source == 'BACKEND'
        assert row.severity in {'ERROR', 'FATAL'}
        assert row.error_type == 'RuntimeError'
        assert row.request_id == body['request_id']
        assert 'cannot build payload' in row.message
    finally:
        monkeypatch.setattr(system_routes, '_cache_at', original_at)
        monkeypatch.setattr(system_routes, '_cache_payload', original_payload)
        _cleanup(marker)
