"""Travel Copilot API: real-world tools, agent turns and shared checklists."""

from datetime import datetime, timezone

from flask import Blueprint, current_app, request
from flask_jwt_extended import get_jwt_identity, jwt_required

from wanderai.extensions import db
from wanderai.models.copilot import CopilotChecklist
from wanderai.models.trip import Trip
from wanderai.observability.logger import get_logger
from wanderai.services import checklist_service
from wanderai.services import travel_tools
from wanderai.services.copilot_agent import run_agent_turn
from wanderai.utils.response import error, success

logger = get_logger(__name__)
copilot_bp = Blueprint("copilot", __name__)


def _float_arg(value, name: str):
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a number")


def _lat_lon(source):
    lat = _float_arg(source.get("lat"), "lat")
    lon = _float_arg(source.get("lon"), "lon")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("Invalid coordinates")
    return lat, lon


def _int_arg(value, default=None):
    if value is None or value == "":
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _share_url(token: str) -> str:
    base = current_app.config.get("APP_URL", "http://localhost").rstrip("/")
    return f"{base}/copilot?checklist={token}"


def _checklist_payload(checklist: CopilotChecklist) -> dict:
    trip = db.session.get(Trip, checklist.trip_id)
    return {
        "checklist": checklist.to_dict(),
        "trip": (
            {
                "id": trip.id,
                "title": trip.title,
                "destination": trip.destination,
                "days": trip.days,
                "travelers": trip.travelers,
                "budget_tier": trip.budget_tier.value if trip.budget_tier else None,
            }
            if trip
            else None
        ),
        "share_url": _share_url(checklist.token),
    }


# ─── Real-world data tools ──────────────────────────────────────────────────


@copilot_bp.get("/geocode")
@jwt_required()
def copilot_geocode():
    query = (request.args.get("q") or "").strip()
    if len(query) < 2:
        return error("Query must be at least 2 characters", 400, "INVALID_QUERY")
    limit = min(max(_int_arg(request.args.get("limit"), 5) or 5, 1), 8)
    try:
        results = travel_tools.geocode(query, limit=limit)
        return success({"query": query, "results": results, "source": "OpenStreetMap Nominatim / Photon"})
    except Exception as exc:
        logger.warning("copilot_geocode_error", error=str(exc))
        return error(f"Geocoding failed: {exc}", 502, "GEOCODE_FAILED")


@copilot_bp.get("/reverse")
@jwt_required()
def copilot_reverse():
    try:
        lat, lon = _lat_lon(request.args)
    except ValueError as exc:
        return error(str(exc), 400, "INVALID_COORDINATES")
    place = travel_tools.reverse_geocode(lat, lon)
    if not place:
        return error("Could not resolve that location", 502, "REVERSE_FAILED")
    return success(place)


@copilot_bp.get("/weather")
@jwt_required()
def copilot_weather():
    try:
        lat, lon = _lat_lon(request.args)
    except ValueError as exc:
        return error(str(exc), 400, "INVALID_COORDINATES")
    days = min(max(_int_arg(request.args.get("days"), 5) or 5, 1), 7)
    try:
        forecast = travel_tools.get_weather(lat, lon, days=days)
        return success(forecast)
    except Exception as exc:
        logger.warning("copilot_weather_error", error=str(exc))
        return error(f"Weather service failed: {exc}", 502, "WEATHER_FAILED")


@copilot_bp.post("/places")
@jwt_required()
def copilot_places():
    data = request.get_json(silent=True) or {}
    try:
        lat, lon = _lat_lon(data)
    except ValueError as exc:
        return error(str(exc), 400, "INVALID_COORDINATES")
    radius = min(max(_int_arg(data.get("radius"), 2500) or 2500, 500), 10000)
    try:
        places = travel_tools.find_places(lat, lon, radius=radius)
        return success(places)
    except Exception as exc:
        logger.warning("copilot_places_error", error=str(exc))
        return error(f"Places lookup failed: {exc}", 502, "PLACES_FAILED")


@copilot_bp.post("/route")
@jwt_required()
def copilot_route():
    data = request.get_json(silent=True) or {}
    try:
        origin = data.get("origin") or {}
        destination = data.get("destination") or {}
        _lat_lon(origin)
        _lat_lon(destination)
    except ValueError as exc:
        return error(str(exc), 400, "INVALID_COORDINATES")
    modes = data.get("modes") or ["driving", "walking", "cycling"]
    modes = [m for m in modes if m in ("driving", "walking", "cycling")]
    if not modes:
        modes = ["driving"]
    try:
        routes = travel_tools.get_routes(
            origin,
            destination,
            modes=tuple(modes),
            local_hour=_int_arg(data.get("local_hour")),
            local_weekday=_int_arg(data.get("local_weekday")),
        )
        return success(routes)
    except Exception as exc:
        logger.warning("copilot_route_error", error=str(exc))
        return error(f"Routing failed: {exc}", 502, "ROUTE_FAILED")


@copilot_bp.post("/compare")
@jwt_required()
def copilot_compare():
    data = request.get_json(silent=True) or {}
    places = data.get("places")
    if not isinstance(places, list) or not places:
        return error("Provide at least one place to compare", 400, "INVALID_PLACES")
    if len(places) > 5:
        places = places[:5]
    origin = data.get("origin")
    if origin is not None:
        try:
            _lat_lon(origin)
        except ValueError as exc:
            return error(str(exc), 400, "INVALID_COORDINATES")
    days = min(max(_int_arg(data.get("days"), 3) or 3, 1), 7)
    try:
        results = travel_tools.compare_places(
            places,
            origin=origin,
            days=days,
            local_hour=_int_arg(data.get("local_hour")),
            local_weekday=_int_arg(data.get("local_weekday")),
        )
        return success(
            {
                "results": results,
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "note": "Weather from Open-Meteo, places from OpenStreetMap/Overpass, routes from OSRM. Traffic is an estimate, not live data.",
            }
        )
    except Exception as exc:
        logger.warning("copilot_compare_error", error=str(exc))
        return error(f"Comparison failed: {exc}", 502, "COMPARE_FAILED")


# ─── Agent ──────────────────────────────────────────────────────────────────


@copilot_bp.post("/agent")
@jwt_required()
def copilot_agent():
    data = request.get_json(silent=True) or {}
    message = str(data.get("message") or "")
    try:
        result = run_agent_turn(
            user_id=get_jwt_identity(),
            message=message,
            raw_state=data.get("state") if isinstance(data.get("state"), dict) else {},
            local_hour=_int_arg(data.get("local_hour")),
            local_weekday=_int_arg(data.get("local_weekday")),
        )
        return success(result)
    except Exception as exc:
        logger.exception("copilot_agent_error", error=str(exc))
        return error(f"The copilot ran into a problem: {exc}", 500, "AGENT_FAILED")


# ─── Multi-modal source → destination journeys ─────────────────────────────


def _named_place(raw: dict, fallback: str = "Place") -> dict:
    if not isinstance(raw, dict):
        raise ValueError("A place with lat and lon is required")
    lat, lon = _lat_lon(raw)
    return {
        "name": str(raw.get("name") or fallback)[:120],
        "display_name": str(raw.get("display_name") or raw.get("name") or fallback)[:240],
        "lat": lat,
        "lon": lon,
        "country": str(raw.get("country") or "")[:80],
    }


@copilot_bp.post("/transport")
@jwt_required()
def copilot_transport():
    data = request.get_json(silent=True) or {}
    try:
        origin = _named_place(data.get("origin") or {}, "Origin")
        destination = _named_place(data.get("destination") or {}, "Destination")
    except ValueError as exc:
        return error(str(exc), 400, "INVALID_PLACES")
    depart_at = data.get("depart_at")
    if depart_at is not None:
        depart_at = str(depart_at)[:40]
    try:
        result = travel_tools.get_transport_options(
            origin,
            destination,
            depart_at=depart_at,
            local_hour=_int_arg(data.get("local_hour")),
            local_weekday=_int_arg(data.get("local_weekday")),
        )
        return success(result)
    except Exception as exc:
        logger.warning("copilot_transport_error", error=str(exc))
        return error(f"Could not build journey options: {exc}", 502, "TRANSPORT_FAILED")


@copilot_bp.post("/tour")
@jwt_required()
def copilot_tour():
    data = request.get_json(silent=True) or {}
    stops = data.get("stops")
    if not isinstance(stops, list) or len(stops) < 2:
        return error("Provide at least two stops", 400, "INVALID_STOPS")
    mode = str(data.get("mode") or "driving")
    try:
        tour = travel_tools.get_tour(stops, mode=mode)
        return success(tour)
    except ValueError as exc:
        return error(str(exc), 400, "INVALID_STOPS")
    except Exception as exc:
        logger.warning("copilot_tour_error", error=str(exc))
        return error(f"Could not build the animated tour: {exc}", 502, "TOUR_FAILED")


# ─── Shared friends' checklist ──────────────────────────────────────────────


@copilot_bp.post("/trips/<trip_id>/share")
@jwt_required()
def create_trip_checklist(trip_id: str):
    user_id = get_jwt_identity()
    trip = db.session.get(Trip, trip_id)
    if not trip or trip.user_id != user_id:
        return error("Trip not found", 404, "NOT_FOUND")
    try:
        checklist = checklist_service.ensure_checklist(trip, commit=True)
        payload = _checklist_payload(checklist)
        return success(payload)
    except Exception as exc:
        db.session.rollback()
        logger.exception("checklist_create_error", error=str(exc))
        return error(f"Could not create checklist: {exc}", 500, "CHECKLIST_FAILED")


@copilot_bp.get("/checklist/<token>")
def get_shared_checklist(token: str):
    checklist = checklist_service.get_by_token(token)
    if not checklist:
        return error("Checklist not found. Ask for a fresh link.", 404, "NOT_FOUND")
    return success(_checklist_payload(checklist))


@copilot_bp.post("/checklist/<token>/join")
def join_shared_checklist(token: str):
    checklist = checklist_service.get_by_token(token)
    if not checklist:
        return error("Checklist not found", 404, "NOT_FOUND")
    data = request.get_json(silent=True) or {}
    try:
        member = checklist_service.join_checklist(checklist, str(data.get("name") or ""))
        return success({"member": member, "checklist": checklist.to_dict()})
    except ValueError as exc:
        return error(str(exc), 400, "INVALID_NAME")


@copilot_bp.post("/checklist/<token>/items")
def add_shared_item(token: str):
    checklist = checklist_service.get_by_token(token)
    if not checklist:
        return error("Checklist not found", 404, "NOT_FOUND")
    data = request.get_json(silent=True) or {}
    try:
        item = checklist_service.add_item(
            checklist,
            str(data.get("text") or ""),
            str(data.get("category") or "Packing"),
        )
        return success({"item": item, "checklist": checklist.to_dict()})
    except ValueError as exc:
        return error(str(exc), 400, "INVALID_ITEM")


@copilot_bp.patch("/checklist/<token>/items/<item_id>")
def update_shared_item(token: str, item_id: str):
    checklist = checklist_service.get_by_token(token)
    if not checklist:
        return error("Checklist not found", 404, "NOT_FOUND")
    data = request.get_json(silent=True) or {}
    if "is_done" not in data and not any(k in data for k in ("text", "category")):
        return error("Nothing to update", 400, "EMPTY_UPDATE")
    if "is_done" in data:
        item = checklist_service.set_item_done(
            checklist, item_id, bool(data.get("is_done")), str(data.get("actor_name") or "")
        )
    else:
        items = []
        item = None
        for entry in checklist.items or []:
            if entry.get("id") == item_id:
                updated = dict(entry)
                if data.get("text"):
                    updated["text"] = str(data["text"]).strip()[:200]
                if data.get("category"):
                    updated["category"] = str(data["category"]).strip()[:40]
                item = updated
                items.append(updated)
            else:
                items.append(entry)
        if item is not None:
            checklist.items = items
            checklist.updated_at = datetime.now(timezone.utc)
            db.session.commit()
    if not item:
        return error("Checklist item not found", 404, "NOT_FOUND")
    return success({"item": item, "checklist": checklist.to_dict()})


@copilot_bp.delete("/checklist/<token>/items/<item_id>")
def delete_shared_item(token: str, item_id: str):
    checklist = checklist_service.get_by_token(token)
    if not checklist:
        return error("Checklist not found", 404, "NOT_FOUND")
    ok = checklist_service.delete_item(checklist, item_id)
    if not ok:
        return error("Checklist item not found", 404, "NOT_FOUND")
    return success({"checklist": checklist.to_dict()})
