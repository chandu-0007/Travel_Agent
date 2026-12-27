"""CopilotChecklist — shared group checklist attached to a trip."""

import uuid
from datetime import datetime, timezone

from wanderai.extensions import db


class CopilotChecklist(db.Model):
    __tablename__ = "copilot_checklists"

    id = db.Column(db.String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    trip_id = db.Column(
        db.String(36),
        db.ForeignKey("trips.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    token = db.Column(db.String(64), unique=True, nullable=False, index=True)
    items = db.Column(db.JSON, default=list)
    members = db.Column(db.JSON, default=list)
    created_at = db.Column(
        db.DateTime, default=lambda: datetime.now(timezone.utc), nullable=False
    )
    updated_at = db.Column(
        db.DateTime,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "trip_id": self.trip_id,
            "token": self.token,
            "items": self.items or [],
            "members": self.members or [],
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }
