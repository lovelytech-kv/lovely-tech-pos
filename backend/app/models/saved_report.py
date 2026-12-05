"""Saved custom report definitions (Chunk 28).

The column/filter payloads are JSON so an Admin can save an arbitrary (but
server-validated) report layout without a schema migration for every column
combination.  Execution always resolves column keys through the whitelist in
``app.api.routes.custom_reports``; no raw SQL is ever stored or executed.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Index, String, Text, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base
from app.models.common import UUIDPrimaryKeyMixin


class SavedReport(UUIDPrimaryKeyMixin, Base):
    __tablename__ = 'saved_reports'

    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    columns_json: Mapped[list] = mapped_column(JSONB, nullable=False)
    filters_json: Mapped[dict | None] = mapped_column(JSONB)
    report_type: Mapped[str] = mapped_column(String(32), nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey('users.id', ondelete='SET NULL'),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    __table_args__ = (
        Index('ix_saved_reports_created_by', 'created_by'),
        Index('ix_saved_reports_type', 'report_type'),
    )
