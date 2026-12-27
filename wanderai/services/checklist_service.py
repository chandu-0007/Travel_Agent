"""Shared group checklist service for Travel Copilot trips."""

from __future__ import annotations

import secrets
import uuid
import copy
from datetime import datetime, timezone

from wanderai.extensions import db
from wanderai.models.copilot import CopilotChecklist
from wanderai.observability.logger import get_logger

logger = get_logger(__name__)

DEFAULT_ITEMS = [
    ("Passport / government ID", "Documents"),
    ("Visa or entry permit (if needed)", "Documents"),
    ("Travel insurance policy", "Documents"),
    ("Flight / train tickets", "Bookings"),
    ("Hotel or stay confirmations", "Bookings"),
    ("Airport / station transfers", "Bookings"),
    ("Offline maps downloaded", "Bookings"),
    ("Weather-appropriate clothes", "Packing"),
    ("Comfortable walking shoes", "Packing"),
    ("Chargers and power bank", "Packing"),
    ("Medicines and prescriptions", "Packing"),
    ("Toiletries and sunscreen", "Packing"),
]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _new_item(text: str, category: str = "Packing") -> dict:
    return {
        "id": str(uuid.uuid4()),
        "text": text,
        "category": category or "Packing",
        "done": False,
        "done_by": None,
        "done_at": None,
        "created_at": _now_iso(),
    }


def _seed_items() -> list[dict]:
    return [_new_item(text, category) for text, category in DEFAULT_ITEMS]


def get_by_token(token: str) -> CopilotChecklist | None:
    if not token:
        return None
    return CopilotChecklist.query.filter_by(token=token).first()


def get_by_trip_id(trip_id: str) -> CopilotChecklist | None:
    return CopilotChecklist.query.filter_by(trip_id=trip_id).first()


def ensure_checklist(trip, commit: bool = True) -> CopilotChecklist:
    """Create or return the checklist attached to a Trip."""
    existing = get_by_trip_id(trip.id)
    if existing:
        return existing
    checklist = CopilotChecklist(
        trip_id=trip.id,
        token=secrets.token_urlsafe(24),
        items=_seed_items(),
        members=[],
    )
    db.session.add(checklist)
    if commit:
        db.session.commit()
    else:
        db.session.flush()
    return checklist


def join_checklist(checklist: CopilotChecklist, name: str) -> dict:
    name = (name or "").strip()[:60]
    if not name:
        raise ValueError("Please enter your name.")
    members = list(checklist.members or [])
    for member in members:
        if (member.get("name") or "").strip().lower() == name.lower():
            return member
    member = {"id": str(uuid.uuid4()), "name": name, "joined_at": _now_iso()}
    members.append(member)
    checklist.members = members
    checklist.updated_at = datetime.now(timezone.utc)
    db.session.commit()
    return member


def add_item(
    checklist: CopilotChecklist, text: str, category: str = "Packing"
) -> dict:
    text = (text or "").strip()[:200]
    category = (category or "Packing").strip()[:40] or "Packing"
    if not text:
        raise ValueError("Checklist item text is required.")
    items = list(checklist.items or [])
    item = _new_item(text, category)
    items.append(item)
    checklist.items = items
    checklist.updated_at = datetime.now(timezone.utc)
    db.session.commit()
    return item


def set_item_done(
    checklist: CopilotChecklist, item_id: str, is_done: bool, actor_name: str = ""
) -> dict | None:
    # Deep-copy before changing JSON: SQLAlchemy JSON columns do not track
    # in-place mutations inside a list, so we assign a genuinely new value.
    items = copy.deepcopy(checklist.items or [])
    actor_name = (actor_name or "").strip()[:60] or "Someone"
    for item in items:
        if item.get("id") == item_id:
            item["done"] = bool(is_done)
            item["done_by"] = actor_name if is_done else None
            item["done_at"] = _now_iso() if is_done else None
            checklist.items = items
            checklist.updated_at = datetime.now(timezone.utc)
            db.session.commit()
            return item
    return None


def delete_item(checklist: CopilotChecklist, item_id: str) -> bool:
    items = list(checklist.items or [])
    remaining = [item for item in items if item.get("id") != item_id]
    if len(remaining) == len(items):
        return False
    checklist.items = remaining
    checklist.updated_at = datetime.now(timezone.utc)
    db.session.commit()
    return True
