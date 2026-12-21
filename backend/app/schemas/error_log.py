"""Schemas for operational error logs (Chunk 20)."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

Source = Literal['FRONTEND', 'BACKEND']
Severity = Literal['ERROR', 'FATAL', 'WARN']


class ErrorIngestIn(BaseModel):
    """Public frontend payload. Only FRONTEND is accepted here.

    A roguish client must not be able to forge ``BACKEND`` rows; backend rows
    are written only by the server's own exception handler.
    """

    source: Literal['FRONTEND'] = 'FRONTEND'
    severity: Severity = 'ERROR'
    error_type: str | None = Field(default=None, max_length=128)
    message: str = Field(min_length=1, max_length=5000)
    stack_trace: str | None = Field(default=None, max_length=20000)
    context_json: dict[str, Any] | None = None


class ErrorIngestOut(BaseModel):
    status: str = 'accepted'


class ErrorLogOut(BaseModel):
    id: UUID
    branch_id: UUID | None = None
    occurred_at: datetime
    source: Source
    severity: Severity
    error_type: str | None = None
    message: str
    stack_trace: str | None = None
    context_json: dict[str, Any] | None = None
    request_id: str | None = None
    user_id: UUID | None = None
    user_display_name: str | None = None
    resolved: bool
    resolved_at: datetime | None = None
    resolved_by: UUID | None = None
    resolved_by_name: str | None = None
    resolution_note: str | None = None


class ErrorLogListOut(BaseModel):
    total: int
    limit: int
    offset: int
    items: list[ErrorLogOut]


class ErrorLogResolveIn(BaseModel):
    resolution_note: str = Field(min_length=1, max_length=2000)
    admin_password: str | None = Field(default=None, max_length=200)

    @field_validator('resolution_note')
    @classmethod
    def _non_blank_note(cls, value: str) -> str:
        cleaned = (value or '').strip()
        if not cleaned:
            raise ValueError('Resolution note is required')
        return cleaned


class ErrorLogBulkResolveIn(BaseModel):
    ids: list[UUID] = Field(min_length=1, max_length=200)
    resolution_note: str = Field(min_length=1, max_length=2000)
    admin_password: str | None = Field(default=None, max_length=200)

    @field_validator('resolution_note')
    @classmethod
    def _non_blank_note(cls, value: str) -> str:
        cleaned = (value or '').strip()
        if not cleaned:
            raise ValueError('Resolution note is required')
        return cleaned


class ErrorLogResolveOut(BaseModel):
    id: UUID
    resolved: bool
    resolved_at: datetime | None = None
    already_resolved: bool = False


class ErrorLogBulkResolveOut(BaseModel):
    requested: int
    resolved_count: int


class ErrorLogStatsOut(BaseModel):
    total_unresolved: int
    last_24h: int
    last_7d: int
    by_source: dict[str, int] = Field(default_factory=dict)
    by_severity: dict[str, int] = Field(default_factory=dict)


class ErrorLogCleanupOut(BaseModel):
    deleted: int
    older_than_days: int
