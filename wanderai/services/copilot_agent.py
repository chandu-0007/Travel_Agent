"""ReAct-style Travel Copilot agent orchestration.

The agent:
  1. geocodes the user's typed destination (Nominatim/Photon),
  2. immediately fetches real weather + real nearby places,
  3. asks for days / budget / travelers / interests (slot filling),
  4. optionally routes from the user's live location,
  5. asks the local Ollama model to write a grounded day-by-day plan,
  6. saves the trip + itinerary and creates a shared friends' checklist.

The external tools are deterministic and their results are injected into the
LLM prompt; the small local model only has to write the final advice.
"""

from __future__ import annotations

import re
import time
from concurrent.futures import ThreadPoolExecutor

from flask import current_app

from wanderai.ai.pipeline import run_single_prompt
from wanderai.extensions import db
from wanderai.models.trip import BudgetTier
from wanderai.observability.logger import get_logger
from wanderai.repositories.trip_repository import ItineraryRepository, TripRepository
from wanderai.services import checklist_service, travel_tools

logger = get_logger(__name__)

PLACE_KEYS = {"name", "display_name", "lat", "lon", "country", "country_code", "type"}
STATE_KEYS = {
    "destination",
    "origin",
    "days",
    "budget_tier",
    "budget_total",
    "travelers",
    "interests",
    "plan_generated",
    "trip_id",
    "checklist_token",
}


def _clean_place(value) -> dict | None:
    if not isinstance(value, dict) or "lat" not in value or "lon" not in value:
        return None
    try:
        lat, lon = float(value["lat"]), float(value["lon"])
    except (TypeError, ValueError):
        return None
    name = str(value.get("name") or "Location")[:120]
    cleaned = {
        "name": name,
        "display_name": str(value.get("display_name") or name)[:240],
        "lat": lat,
        "lon": lon,
        "country": str(value.get("country") or "")[:80],
        "country_code": str(value.get("country_code") or "")[:3],
        "type": str(value.get("type") or "place")[:40],
    }
    return cleaned


def _clean_state(raw) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    state = {}
    dest = _clean_place(raw.get("destination"))
    if dest:
        state["destination"] = dest
    origin = _clean_place(raw.get("origin"))
    if origin:
        state["origin"] = origin
    for key in ("days", "travelers"):
        if raw.get(key) is not None:
            try:
                value = int(raw[key])
                if 1 <= value <= 60:
                    state[key] = value
            except (TypeError, ValueError):
                pass
    if raw.get("budget_tier") in {"budget", "mid-range", "luxury"}:
        state["budget_tier"] = raw["budget_tier"]
    if raw.get("budget_total") is not None:
        try:
            total = float(raw["budget_total"])
            if 0 < total <= 10_000_000:
                state["budget_total"] = total
        except (TypeError, ValueError):
            pass
    interests = raw.get("interests")
    if isinstance(interests, str):
        interests = [interests]
    if isinstance(interests, list):
        cleaned = [str(x).strip()[:40] for x in interests if str(x).strip()][:8]
        if cleaned:
            state["interests"] = cleaned
    if raw.get("plan_generated"):
        state["plan_generated"] = True
    for key in ("trip_id", "checklist_token"):
        if raw.get(key):
            state[key] = str(raw[key])[:80]
    return state


def _clean_destination_query(message: str) -> str:
    query = (message or "").strip()
    query = re.sub(
        r"^(please\s+)?(plan\s+(a\s+)?(trip|holiday|vacation)\s+(to\s+)?|"
        r"find\s+|search\s+|go\s+to\s+|visit\s+|travel\s+to\s+|trip\s+to\s+|"
        r"i\s+want\s+to\s+(go|visit|travel)\s+(to\s+)?|recommend\s+|show\s+me\s+)",
        "",
        query,
        flags=re.IGNORECASE,
    )
    return query.strip(" ?!.\t\n")


def _geocode_destination(message: str) -> list[dict]:
    query = _clean_destination_query(message)
    if not query:
        return []
    results = travel_tools.geocode(query)
    if not results:
        simplified = re.sub(
            r"\b\d+\s*(days?|nights?|people|travelers?|travellers?|pax|adults?)\b.*$",
            "",
            query,
            flags=re.IGNORECASE,
        ).strip()
        simplified = re.split(r"\bwith\b|\bfor\b|\bbudget\b|\$", simplified)[0].strip(" ,-")
        if simplified and simplified.lower() != query.lower():
            results = travel_tools.geocode(simplified)
    return results


def _missing_slot(state: dict) -> str | None:
    if not state.get("days"):
        return "days"
    if not state.get("budget_tier") and not state.get("budget_total"):
        return "budget"
    if not state.get("travelers"):
        return "travelers"
    if not state.get("interests"):
        return "interests"
    return None


_NUMBER_WORDS = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
}


def _parse_days(text: str) -> int | None:
    low = text.lower().strip()
    if "weekend" in low:
        return 3
    if re.search(r"\b(a|one)\s+week\b", low):
        return 7
    if re.search(r"\btwo\s+weeks\b", low):
        return 14
    m = re.search(r"(\d+)\s*(?:-| )?(?:day|days|night|nights|d)\b", low)
    if m:
        return int(m.group(1))
    if re.fullmatch(r"\d+", low):
        return int(low)
    for word, value in _NUMBER_WORDS.items():
        if re.search(rf"\b{word}\s+(?:day|days|night|nights)\b", low):
            return value
    return None


def _parse_budget(text: str) -> tuple[str | None, float | None]:
    low = text.lower().replace(",", "")
    tier = None
    if any(w in low for w in ("luxury", "premium", "high-end", "high end")):
        tier = "luxury"
    elif any(w in low for w in ("mid-range", "mid range", "midrange", "moderate", "comfort", "standard")):
        tier = "mid-range"
    elif any(w in low for w in ("budget", "cheap", "backpack", "low cost", "low-cost")):
        tier = "budget"
    total = None
    m = re.search(r"(?:[$€£₹]|usd|eur|gbp|inr|rs\.?|rupees?|dollars?)?\s*(\d+(?:\.\d+)?)\s*(k|thousand)?\s*(?:usd|eur|gbp|inr|dollars?|euros?|rupees?|pounds?)?", low)
    if m:
        try:
            total = float(m.group(1))
            if m.group(2):
                total *= 1000
            if total <= 0:
                total = None
        except ValueError:
            total = None
    return tier, total


def _infer_budget_tier(state: dict) -> None:
    if state.get("budget_tier") or not state.get("budget_total"):
        return
    days = int(state.get("days") or 1)
    travelers = int(state.get("travelers") or 1)
    per_person_day = state["budget_total"] / max(days * travelers, 1)
    if per_person_day < 50:
        state["budget_tier"] = "budget"
    elif per_person_day <= 200:
        state["budget_tier"] = "mid-range"
    else:
        state["budget_tier"] = "luxury"


def _parse_travelers(text: str) -> int | None:
    low = text.lower().strip()
    if any(x in low for x in ("just me", "solo", "alone", "myself")):
        return 1
    if any(x in low for x in ("couple", "two of us", "me and my partner", "me and my wife", "me and my husband")):
        return 2
    m = re.search(r"(\d+)\s*(?:people|persons?|travelers?|travellers?|pax|adults?|of us)\b", low)
    if m:
        return int(m.group(1))
    if re.fullmatch(r"\d+", low):
        return int(low)
    for word, value in _NUMBER_WORDS.items():
        if re.search(rf"\b{word}\s+(?:people|persons?|travelers?|travellers?|pax|adults?)\b", low):
            return value
    return None


def _parse_interests(text: str) -> list[str]:
    raw = (text or "").strip()
    low = raw.lower()
    if not raw or low in {"skip", "none", "no", "anything", "anything is fine", "surprise me", "general"}:
        return ["general"]
    cleaned = re.sub(
        r"^(my\s+)?(interests?|interests\s+are|i\s+like|i'm\s+interested\s+in|i\s+am\s+interested\s+in|interested\s+in)\s*:?\s*",
        "",
        raw,
        flags=re.IGNORECASE,
    )
    parts = re.split(r"\s*(?:,|/|;|&|\+|\band\b)\s*", cleaned, flags=re.IGNORECASE)
    interests = []
    seen = set()
    for part in parts:
        item = part.strip(" .!?").lower()
        if not item or item in seen:
            continue
        seen.add(item)
        interests.append(item[:40])
        if len(interests) >= 6:
            break
    return interests or ["general"]


def _maybe_fill_from_first_message(state: dict, message: str) -> None:
    """If the first message includes explicit slots (e.g. 'Kyoto 5 days $1500'),
    pick up the unambiguous ones. The normal flow asks one question per turn."""
    if not state.get("days"):
        days = _parse_days(message)
        if days and days <= 60:
            state["days"] = days
    if not state.get("travelers"):
        travelers = _parse_travelers(message)
        if travelers and travelers <= 20:
            state["travelers"] = travelers
    if not state.get("budget_tier") and not state.get("budget_total"):
        tier, total = _parse_budget(message)
        has_currency_or_budget_word = bool(
            re.search(
                r"[$€£₹]|\b(?:usd|eur|gbp|inr|dollars?|euros?|rupees?|pounds?|budget)\b",
                message,
                re.IGNORECASE,
            )
        )
        if tier or (total and has_currency_or_budget_word):
            if tier:
                state["budget_tier"] = tier
            if total:
                state["budget_total"] = total
    if not state.get("interests"):
        m = re.search(r"(?:interested in|interests?\s*:|i like)\s*(.+)$", message, re.IGNORECASE)
        if m:
            state["interests"] = _parse_interests(m.group(1))
    _infer_budget_tier(state)


def _apply_slot_answer(state: dict, slot: str, message: str) -> bool:
    if slot == "days":
        value = _parse_days(message)
        if value and 1 <= value <= 60:
            state["days"] = value
            _infer_budget_tier(state)
            return True
    elif slot == "budget":
        tier, total = _parse_budget(message)
        if tier:
            state["budget_tier"] = tier
        if total:
            state["budget_total"] = total
        _infer_budget_tier(state)
        return bool(tier or total)
    elif slot == "travelers":
        value = _parse_travelers(message)
        if not value and message.strip().lower() in {"skip", "default", "any"}:
            value = 1
        if value and 1 <= value <= 20:
            state["travelers"] = value
            _infer_budget_tier(state)
            return True
    elif slot == "interests":
        state["interests"] = _parse_interests(message)
        return True
    return False


def _question_for(slot: str, destination_name: str) -> str:
    if slot == "days":
        return f"I found **{destination_name}**. How many days are you planning to stay?"
    if slot == "budget":
        return "What's your budget for the trip? You can give a total amount (e.g. $1500) or choose **budget**, **mid-range**, or **luxury**."
    if slot == "travelers":
        return "How many travelers are going? (Say 1 if it's just you.)"
    if slot == "interests":
        return "What are you interested in? For example: food, culture, nature, beaches, nightlife, history. Or say **skip**."
    return ""


def _fetch_preview(destination: dict) -> tuple[dict | None, dict | None, list[dict]]:
    steps = []
    weather = None
    places = None

    def load_weather():
        try:
            return travel_tools.get_weather(destination["lat"], destination["lon"], 5)
        except Exception as exc:
            logger.warning("copilot_weather_failed", error=str(exc))
            return exc

    def load_places():
        try:
            return travel_tools.find_places(destination["lat"], destination["lon"], 2500)
        except Exception as exc:
            logger.warning("copilot_places_failed", error=str(exc))
            return exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        wf = pool.submit(load_weather)
        pf = pool.submit(load_places)
        w, p = wf.result(), pf.result()
    if isinstance(w, Exception):
        steps.append({"key": "weather", "label": "Weather", "status": "warn", "detail": "Weather service unavailable"})
    else:
        weather = w
        steps.append({"key": "weather", "label": "Weather checked", "status": "done", "detail": f"{weather['current'].get('temp_c')}°C · {weather['current'].get('condition')}"})
    if isinstance(p, Exception):
        steps.append({"key": "places", "label": "Places", "status": "warn", "detail": "OpenStreetMap places unavailable"})
    else:
        places = p
        steps.append(
            {
                "key": "places",
                "label": "Real places found",
                "status": "done",
                "detail": f"{len(places.get('food', []))} restaurants/cafés · {len(places.get('attractions', []))} attractions",
            }
        )
    return weather, places, steps


def _build_plan_prompt(state: dict, weather: dict | None, places: dict | None, routes: dict | None) -> str:
    dest = state["destination"]
    travelers = state.get("travelers", 1)
    days = state.get("days", 3)
    budget_bits = []
    if state.get("budget_tier"):
        budget_bits.append(state["budget_tier"])
    if state.get("budget_total"):
        budget_bits.append(f"{state['budget_total']:.0f} total")
    budget = ", ".join(budget_bits) or "mid-range"
    interests = ", ".join(state.get("interests") or ["general"])
    route_text = ""
    if routes:
        drive = routes.get("driving") or {}
        if drive.get("routes"):
            primary = drive["routes"][0]
            route_text = (
                f"Route from the traveler's current location to {dest['name']}: "
                f"{primary['distance_km']} km, about {primary['duration_min']} minutes by car. "
                f"Traffic estimate: {primary.get('traffic', {}).get('label')} "
                f"(estimated, not live data)."
            )
    prompt = f"""Write a practical {days}-day travel plan for {dest['display_name']}.
Travelers: {travelers}. Budget: {budget}. Interests: {interests}.

Use this real, freshly fetched information (source: Open-Meteo and OpenStreetMap):
{travel_tools.summarize_weather_for_prompt(weather)}
{travel_tools.summarize_places_for_prompt(places)}
{route_text}

Instructions:
- Use ONLY the real restaurant/place names listed above when recommending specific places. Do not invent places.
- Give a clear Markdown plan with: Trip snapshot, Day-by-day plan (morning / afternoon / evening for every day), Where to eat (real names from the list), Budget outline, Getting around, and Practical tips.
- Mention the weather and rain risk where relevant.
- Note that opening hours and prices can change.
- Keep it concise (roughly 700-1100 words).
"""
    return prompt


def _generate_plan(
    user_id: str,
    state: dict,
    destination: dict,
    local_hour: int | None,
    local_weekday: int | None,
) -> tuple[str, dict, dict, dict | None, dict, list[dict], dict]:
    """Fetch grounding data, ask the local LLM, persist Trip+Itinerary+checklist."""
    steps = []
    weather = None
    places = None
    routes = None
    weather, places, preview_steps = _fetch_preview(destination)
    steps.extend(preview_steps)
    origin = state.get("origin")
    if origin:
        try:
            routes = travel_tools.get_routes(
                origin,
                destination,
                modes=("driving", "walking", "cycling"),
                local_hour=local_hour,
                local_weekday=local_weekday,
            )
            drive = (routes.get("driving") or {}).get("routes") or []
            if drive:
                steps.append(
                    {
                        "key": "route",
                        "label": "Routes calculated",
                        "status": "done",
                        "detail": f"{drive[0]['distance_km']} km · ~{drive[0]['duration_min']} min by car",
                    }
                )
            else:
                steps.append({"key": "route", "label": "Routes", "status": "warn", "detail": "Routing service unavailable"})
        except Exception as exc:
            logger.warning("copilot_route_failed", error=str(exc))
            steps.append({"key": "route", "label": "Routes", "status": "warn", "detail": "Routing service unavailable"})
    else:
        steps.append({"key": "route", "label": "Routes", "status": "skipped", "detail": "Share your location for route options"})

    prompt = _build_plan_prompt(state, weather, places, routes)
    started = time.monotonic()
    try:
        result = run_single_prompt(prompt, task="itinerary", max_tokens=1300, temperature=0.65)
    except Exception as exc:
        logger.warning("copilot_plan_failed", error=str(exc))
        raise
    plan_text = result.get("text") or ""
    if plan_text.startswith("⚠️") or len(plan_text) < 40:
        raise RuntimeError(plan_text or "The local AI returned an empty plan.")
    steps.append(
        {
            "key": "plan",
            "label": "Plan written by local AI",
            "status": "done",
            "detail": f"{result.get('model')} · {round(time.monotonic() - started, 1)}s",
        }
    )
    generation_ms = round((time.monotonic() - started) * 1000)

    budget_tier = state.get("budget_tier") or "mid-range"
    try:
        budget_enum = BudgetTier(budget_tier)
    except ValueError:
        budget_enum = BudgetTier.MID_RANGE
    trip = TripRepository().create(
        user_id=user_id,
        destination=destination["name"],
        title=f"{state.get('days')}-day trip to {destination['name']}",
        days=int(state.get("days") or 1),
        travelers=int(state.get("travelers") or 1),
        budget_tier=budget_enum,
        total_budget=state.get("budget_total"),
        currency="USD",
        interests=state.get("interests") or ["general"],
        transport_preference="flexible",
        accommodation_preference="hotel",
    )
    db.session.flush()
    itinerary = ItineraryRepository().upsert(
        trip_id=trip.id,
        raw_text=plan_text,
        model_used=str(result.get("model") or "")[:100],
        prompt_version="copilot-1.0",
        generation_time_ms=generation_ms,
    )
    db.session.commit()
    checklist = checklist_service.ensure_checklist(trip, commit=True)
    state["plan_generated"] = True
    state["trip_id"] = trip.id
    state["checklist_token"] = checklist.token
    return plan_text, weather, places, routes, state, steps, itinerary.to_dict()


def run_agent_turn(
    user_id: str,
    message: str,
    raw_state: dict | None = None,
    local_hour: int | None = None,
    local_weekday: int | None = None,
) -> dict:
    """One user turn of the copilot agent. Returns JSON-serializable dict."""
    message = (message or "").strip()[:1200]
    if not message:
        return {"reply": "Type a destination to begin, for example: Kyoto, Japan.", "state": _clean_state(raw_state), "steps": [], "cards": {}}

    state = _clean_state(raw_state)
    steps: list[dict] = []
    cards: dict = {}

    if state.get("plan_generated"):
        return {
            "reply": "Your plan is already ready. Tap **New trip** to start another destination.",
            "state": state,
            "steps": [],
            "cards": {},
        }

    if state.get("destination"):
        slot = _missing_slot(state)
        if slot:
            if _apply_slot_answer(state, slot, message):
                steps.append({"key": "slots", "label": "Details updated", "status": "done", "detail": f"{slot}: {message[:60]}"})
                slot = _missing_slot(state)
            if slot:
                return {
                    "reply": _question_for(slot, state["destination"].get("name") or "this place"),
                    "state": state,
                    "steps": steps,
                    "cards": {},
                }
        # All slots are filled -> generate.
        destination = state["destination"]
        try:
            plan_text, weather, places, routes, state, plan_steps, itinerary = _generate_plan(
                user_id, state, destination, local_hour, local_weekday
            )
        except Exception as exc:
            logger.warning("copilot_generation_failed", error=str(exc))
            return {
                "reply": "I have all your trip details, but the local AI plan could not be generated right now. Please try again in a moment.",
                "state": state,
                "steps": steps + [{"key": "error", "label": "Plan generation failed", "status": "warn", "detail": str(exc)[:200]}],
                "cards": {},
                "error": str(exc)[:500],
            }
        steps.extend(plan_steps)
        identity = state["destination"]
        checklist = checklist_service.get_by_token(state.get("checklist_token") or "")
        share_url = ""
        if checklist:
            base = current_app.config.get("APP_URL", "http://localhost").rstrip("/")
            share_url = f"{base}/copilot?checklist={checklist.token}"
        reply = (
            f"Your **{state.get('days')}-day plan for {identity['name']}** is ready below. "
            "I also created a shared friends' checklist you can send on WhatsApp."
        )
        return {
            "reply": reply,
            "state": state,
            "steps": steps,
            "plan_text": plan_text,
            "cards": {"weather": weather, "places": places, "routes": routes},
            "trip_id": state.get("trip_id"),
            "itinerary_id": itinerary.get("id"),
            "checklist_token": state.get("checklist_token"),
            "share_url": share_url,
        }

    # No destination yet -> geocode the message.
    candidates = _geocode_destination(message)
    if not candidates:
        return {
            "reply": "I couldn't find that place. Try a city and country, for example **Kyoto, Japan** or **Paris, France**.",
            "state": state,
            "steps": [{"key": "location", "label": "Searching location", "status": "warn", "detail": message[:80]}],
            "cards": {},
        }
    destination = _clean_place(candidates[0])
    state["destination"] = destination
    steps.append(
        {
            "key": "location",
            "label": "Location found",
            "status": "done",
            "detail": destination.get("display_name") or destination["name"],
        }
    )
    weather, places, preview_steps = _fetch_preview(destination)
    cards = {"weather": weather, "places": places, "routes": None}
    steps.extend(preview_steps)
    _maybe_fill_from_first_message(state, message)

    slot = _missing_slot(state)
    if slot:
        reply = _question_for(slot, destination["name"])
        if len(candidates) > 1:
            others = ", ".join(c["name"] for c in candidates[1:3])
            reply += f"\n\n_Other matches: {others}. If that's not right, add the country or region._"
        return {
            "reply": reply,
            "state": state,
            "steps": steps,
            "cards": cards,
            "candidates": candidates[:5],
        }

    # Destination and all slots came in one message -> generate immediately.
    try:
        plan_text, weather, places, routes, state, plan_steps, itinerary = _generate_plan(
            user_id, state, destination, local_hour, local_weekday
        )
    except Exception as exc:
        logger.warning("copilot_generation_failed", error=str(exc))
        return {
            "reply": "I found the destination, but the local AI plan could not be generated right now. Please try again.",
            "state": state,
            "steps": steps + [{"key": "error", "label": "Plan generation failed", "status": "warn", "detail": str(exc)[:200]}],
            "cards": cards,
            "error": str(exc)[:500],
        }
    steps.extend(plan_steps)
    checklist = checklist_service.get_by_token(state.get("checklist_token") or "")
    share_url = ""
    if checklist:
        base = current_app.config.get("APP_URL", "http://localhost").rstrip("/")
        share_url = f"{base}/copilot?checklist={checklist.token}"
    return {
        "reply": f"Your **{state.get('days')}-day plan for {destination['name']}** is ready below.",
        "state": state,
        "steps": steps,
        "plan_text": plan_text,
        "cards": {"weather": weather, "places": places, "routes": routes},
        "trip_id": state.get("trip_id"),
        "itinerary_id": itinerary.get("id"),
        "checklist_token": state.get("checklist_token"),
        "share_url": share_url,
    }
