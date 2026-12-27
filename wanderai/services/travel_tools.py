"""
travel_tools.py — real-world data helpers for the Travel Copilot.

Uses free, keyless public services:
  * Nominatim (OpenStreetMap) for geocoding / reverse geocoding
  * Open-Meteo for current weather and daily forecast
  * Overpass API (OpenStreetMap) for real restaurants and attractions
  * OSRM (FOSSGIS) for real routes

Traffic is an ESTIMATE derived from the OSRM route speed and local time of
day. It is not live congestion data.
"""

from __future__ import annotations

import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

import requests
from flask import current_app, has_app_context

from wanderai.extensions import cache
from wanderai.observability.logger import get_logger

logger = get_logger(__name__)

USER_AGENT = "WanderAI-Local/2.1 (local travel-planner demo)"
NOMINATIM_URL = "https://nominatim.openstreetmap.org"
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
OSRM = {
    "driving": ("https://routing.openstreetmap.de/routed-car/route/v1/driving", "driving"),
    "walking": ("https://routing.openstreetmap.de/routed-foot/route/v1/foot", "foot"),
    "cycling": ("https://routing.openstreetmap.de/routed-bike/route/v1/bike", "bike"),
}

_nominatim_lock = threading.Lock()
_nominatim_last_call = 0.0

WMO_CONDITIONS = {
    0: ("Clear sky", "☀️"),
    1: ("Mainly clear", "🌤️"),
    2: ("Partly cloudy", "⛅"),
    3: ("Overcast", "☁️"),
    45: ("Fog", "🌫️"),
    48: ("Depositing rime fog", "🌫️"),
    51: ("Light drizzle", "🌦️"),
    53: ("Moderate drizzle", "🌦️"),
    55: ("Dense drizzle", "🌧️"),
    56: ("Light freezing drizzle", "🌧️"),
    57: ("Dense freezing drizzle", "🌧️"),
    61: ("Slight rain", "🌦️"),
    63: ("Moderate rain", "🌧️"),
    65: ("Heavy rain", "🌧️"),
    66: ("Light freezing rain", "🌧️"),
    67: ("Heavy freezing rain", "🌧️"),
    71: ("Slight snow", "🌨️"),
    73: ("Moderate snow", "🌨️"),
    75: ("Heavy snow", "🌨️"),
    77: ("Snow grains", "🌨️"),
    80: ("Slight rain showers", "🌦️"),
    81: ("Moderate rain showers", "🌧️"),
    82: ("Violent rain showers", "⛈️"),
    85: ("Slight snow showers", "🌨️"),
    86: ("Heavy snow showers", "🌨️"),
    95: ("Thunderstorm", "⛈️"),
    96: ("Thunderstorm with hail", "⛈️"),
    99: ("Thunderstorm with heavy hail", "⛈️"),
}

FOOD_AMENITIES = {
    "restaurant",
    "cafe",
    "fast_food",
    "food_court",
    "ice_cream",
    "bar",
    "pub",
    "biergarten",
}


def _condition(code) -> tuple[str, str]:
    try:
        return WMO_CONDITIONS.get(int(code), ("Unknown", "🌡️"))
    except (TypeError, ValueError):
        return WMO_CONDITIONS.get(0, ("Unknown", "🌡️"))


def _cached(key: str, loader, timeout: int = 3600):
    """Small Flask-Cache wrapper that also works without an app context."""
    if has_app_context():
        try:
            hit = cache.get(key)
            if hit is not None:
                return hit
        except Exception:
            pass
    value = loader()
    if has_app_context():
        try:
            cache.set(key, value, timeout=timeout)
        except Exception:
            pass
    return value


def _get_json(method: str, url: str, *, params=None, json=None, data=None, timeout=25, headers=None):
    hdrs = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    response = requests.request(
        method, url, params=params, json=json, data=data, timeout=timeout, headers=hdrs
    )
    response.raise_for_status()
    return response.json()


def _nominatim_get(path: str, params: dict) -> dict:
    """Respect Nominatim's 1 request/second public usage policy."""
    global _nominatim_last_call
    with _nominatim_lock:
        wait = 1.1 - (time.monotonic() - _nominatim_last_call)
        if wait > 0:
            time.sleep(wait)
        try:
            return _get_json("GET", f"{NOMINATIM_URL}{path}", params=params, timeout=20)
        finally:
            _nominatim_last_call = time.monotonic()


def _photon_search(query: str, limit: int = 5) -> list[dict]:
    """Fallback geocoder (Komoot Photon)."""
    data = _get_json(
        "GET",
        "https://photon.komoot.io/api/",
        params={"q": query, "limit": limit, "lang": "en"},
        timeout=20,
    )
    results = []
    for feature in data.get("features", []):
        props = feature.get("properties") or {}
        coords = (feature.get("geometry") or {}).get("coordinates") or []
        if len(coords) < 2:
            continue
        name = props.get("name") or props.get("city") or props.get("street") or query
        parts = [name]
        for key in ("city", "state", "country"):
            val = props.get(key)
            if val and val not in parts:
                parts.append(val)
        results.append(
            {
                "name": name,
                "display_name": ", ".join(parts),
                "lat": float(coords[1]),
                "lon": float(coords[0]),
                "type": props.get("osm_value") or props.get("osm_key") or "place",
                "country": props.get("country"),
                "country_code": props.get("countrycode"),
                "importance": 0.5,
            }
        )
    return results


def geocode(query: str, limit: int = 5) -> list[dict]:
    """Search for a place by name and return normalized candidate dicts."""
    query = (query or "").strip()
    if len(query) < 2:
        return []
    key = f"copilot:geo:{query.lower()}:{limit}"

    def load():
        results = []
        try:
            data = _nominatim_get(
                "/search",
                {
                    "q": query,
                    "format": "jsonv2",
                    "addressdetails": 1,
                    "limit": limit,
                    "accept-language": "en",
                },
            )
            for item in data:
                address = item.get("address") or {}
                results.append(
                    {
                        "name": item.get("name")
                        or (item.get("display_name") or query).split(",")[0],
                        "display_name": item.get("display_name") or item.get("name"),
                        "lat": float(item["lat"]),
                        "lon": float(item["lon"]),
                        "type": item.get("type") or item.get("class") or "place",
                        "country": address.get("country"),
                        "country_code": address.get("country_code"),
                        "importance": item.get("importance", 0.5),
                    }
                )
        except Exception as exc:
            logger.warning("nominatim_search_failed", error=str(exc))
        if not results:
            try:
                results = _photon_search(query, limit)
            except Exception as exc:
                logger.warning("photon_search_failed", error=str(exc))
        return results[:limit]

    return _cached(key, load, timeout=3600)


def reverse_geocode(lat: float, lon: float) -> dict | None:
    """Turn coordinates into a readable place name."""
    key = f"copilot:reverse:{round(float(lat), 4)}:{round(float(lon), 4)}"

    def load():
        try:
            item = _nominatim_get(
                "/reverse",
                {
                    "lat": lat,
                    "lon": lon,
                    "format": "jsonv2",
                    "zoom": 10,
                    "addressdetails": 1,
                    "accept-language": "en",
                },
            )
            address = item.get("address") or {}
            name = (
                item.get("name")
                or address.get("city")
                or address.get("town")
                or address.get("village")
                or address.get("municipality")
                or address.get("county")
                or address.get("state")
                or item.get("display_name")
                or "Your location"
            )
            return {
                "name": name,
                "display_name": item.get("display_name") or name,
                "lat": float(lat),
                "lon": float(lon),
                "country": address.get("country"),
                "country_code": address.get("country_code"),
                "type": "location",
            }
        except Exception as exc:
            logger.warning("reverse_geocode_failed", error=str(exc))
            return None

    return _cached(key, load, timeout=3600)


def get_weather(lat: float, lon: float, days: int = 5) -> dict:
    """Open-Meteo current conditions plus daily forecast."""
    days = max(1, min(int(days or 5), 7))
    key = f"copilot:weather:{round(float(lat), 3)}:{round(float(lon), 3)}:{days}"

    def load():
        data = _get_json(
            "GET",
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": lat,
                "longitude": lon,
                "current": ",".join(
                    [
                        "temperature_2m",
                        "apparent_temperature",
                        "relative_humidity_2m",
                        "precipitation",
                        "weather_code",
                        "wind_speed_10m",
                        "is_day",
                    ]
                ),
                "daily": ",".join(
                    [
                        "weather_code",
                        "temperature_2m_max",
                        "temperature_2m_min",
                        "precipitation_probability_max",
                        "wind_speed_10m_max",
                        "sunrise",
                        "sunset",
                    ]
                ),
                "current_weather": "false",
                "timezone": "auto",
                "forecast_days": days,
                "wind_speed_unit": "kmh",
            },
            timeout=20,
        )
        cur = data.get("current") or {}
        cond, icon = _condition(cur.get("weather_code"))
        daily_data = data.get("daily") or {}
        daily = []
        dates = daily_data.get("time") or []
        for i, date in enumerate(dates):
            code = (daily_data.get("weather_code") or [0] * len(dates))[i]
            day_cond, day_icon = _condition(code)
            daily.append(
                {
                    "date": date,
                    "condition": day_cond,
                    "icon": day_icon,
                    "temp_max_c": (daily_data.get("temperature_2m_max") or [None] * len(dates))[i],
                    "temp_min_c": (daily_data.get("temperature_2m_min") or [None] * len(dates))[i],
                    "rain_probability_pct": (
                        daily_data.get("precipitation_probability_max") or [None] * len(dates)
                    )[i],
                    "wind_max_kmh": (daily_data.get("wind_speed_10m_max") or [None] * len(dates))[i],
                    "sunrise": (daily_data.get("sunrise") or [None] * len(dates))[i],
                    "sunset": (daily_data.get("sunset") or [None] * len(dates))[i],
                }
            )
        return {
            "current": {
                "temp_c": cur.get("temperature_2m"),
                "feels_like_c": cur.get("apparent_temperature"),
                "humidity_pct": cur.get("relative_humidity_2m"),
                "precipitation_mm": cur.get("precipitation"),
                "wind_kmh": cur.get("wind_speed_10m"),
                "weather_code": cur.get("weather_code"),
                "condition": cond,
                "icon": icon,
                "is_day": bool(cur.get("is_day", 1)),
            },
            "daily": daily,
            "timezone": data.get("timezone"),
            "timezone_abbreviation": data.get("timezone_abbreviation"),
            "source": "Open-Meteo",
            "fetched_at": datetime.now(timezone.utc).isoformat(),
        }

    return _cached(key, load, timeout=900)


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(a)), 2)


def _overpass_query(lat: float, lon: float, radius: int) -> str:
    return f"""
[out:json][timeout:25];
(
  nwr["amenity"~"^(restaurant|cafe|fast_food|food_court|ice_cream|bar|pub|biergarten)$"](around:{radius},{lat},{lon});
  nwr["tourism"~"^(attraction|museum|viewpoint|gallery|zoo|theme_park|artwork)$"](around:{radius},{lat},{lon});
  nwr["historic"](around:{radius},{lat},{lon});
  nwr["leisure"~"^(park|garden)$"](around:{radius},{lat},{lon});
);
out center tags 120;
"""


def find_places(lat: float, lon: float, radius: int = 2500) -> dict:
    """Find real restaurants / cafés and attractions around a point (OSM)."""
    lat = float(lat)
    lon = float(lon)
    radius = max(500, min(int(radius or 2500), 10000))
    key = f"copilot:places:{round(lat, 3)}:{round(lon, 3)}:{radius}"

    def load():
        last_error = None
        data = None
        query = _overpass_query(lat, lon, radius)
        for endpoint in OVERPASS_URLS:
            try:
                data = _get_json("POST", endpoint, data={"data": query}, timeout=40)
                if data and data.get("elements") is not None:
                    break
            except Exception as exc:
                last_error = str(exc)
                logger.warning("overpass_failed", endpoint=endpoint, error=str(exc))
        if data is None:
            raise RuntimeError(f"OpenStreetMap Overpass unavailable: {last_error}")

        food, attractions = [], []
        seen = set()
        for el in data.get("elements", []):
            tags = el.get("tags") or {}
            name = (tags.get("name") or "").strip()
            if not name:
                continue
            el_lat = el.get("lat") or (el.get("center") or {}).get("lat")
            el_lon = el.get("lon") or (el.get("center") or {}).get("lon")
            if el_lat is None or el_lon is None:
                continue
            dedupe = (name.lower(), round(float(el_lat), 4), round(float(el_lon), 4))
            if dedupe in seen:
                continue
            seen.add(dedupe)
            amenity = tags.get("amenity")
            tourism = tags.get("tourism")
            historic = tags.get("historic")
            leisure = tags.get("leisure")
            if amenity in FOOD_AMENITIES:
                kind = "food"
                subcategory = amenity.replace("_", " ").title()
            elif tourism or historic or leisure:
                kind = "attraction"
                subcategory = (
                    (tourism or historic or leisure or "attraction")
                    .replace("_", " ")
                    .title()
                )
            else:
                continue
            address_bits = [
                tags.get(key)
                for key in ("addr:housenumber", "addr:street", "addr:city")
                if tags.get(key)
            ]
            website = tags.get("website") or tags.get("contact:website")
            if website and not website.startswith(("http://", "https://")):
                website = None
            item = {
                "id": f"{el.get('type', 'node')}/{el.get('id', '')}",
                "name": name,
                "kind": kind,
                "subcategory": subcategory,
                "cuisine": (tags.get("cuisine") or "").replace(";", ", ").title(),
                "lat": float(el_lat),
                "lon": float(el_lon),
                "distance_km": haversine_km(lat, lon, float(el_lat), float(el_lon)),
                "address": ", ".join(address_bits),
                "opening_hours": tags.get("opening_hours") or "",
                "website": website or "",
                "phone": tags.get("phone") or tags.get("contact:phone") or "",
            }
            (food if kind == "food" else attractions).append(item)

        food.sort(key=lambda x: x["distance_km"])
        attractions.sort(key=lambda x: (-_place_weight(x["subcategory"]), x["distance_km"]))
        return {
            "food": food[:14],
            "attractions": attractions[:14],
            "counts": {"food": len(food), "attractions": len(attractions)},
            "radius_km": round(radius / 1000, 1),
            "center": {"lat": lat, "lon": lon},
            "source": "OpenStreetMap contributors / Overpass API",
        }

    return _cached(key, load, timeout=21600)


def _place_weight(subcategory: str) -> int:
    sub = (subcategory or "").lower()
    if "museum" in sub or "attraction" in sub or "viewpoint" in sub:
        return 3
    if "historic" in sub or "zoo" in sub or "theme park" in sub or "gallery" in sub:
        return 2
    if "park" in sub or "garden" in sub:
        return 1
    return 0


def estimate_traffic(
    distance_km: float,
    duration_min: float,
    mode: str = "driving",
    local_hour: int | None = None,
    local_weekday: int | None = None,
) -> dict:
    """
    Keyless traffic estimate. NOT live traffic.
    Uses route speed plus local time-of-day.
    """
    if mode != "driving":
        return {
            "level": "not_applicable",
            "label": "Not applicable",
            "index": None,
            "is_live": False,
            "note": f"Traffic estimate applies to driving routes only.",
        }
    if not distance_km or not duration_min:
        return {
            "level": "unknown",
            "label": "Unknown",
            "index": None,
            "is_live": False,
            "note": "Not enough route data.",
        }
    speed = float(distance_km) / max(float(duration_min) / 60.0, 0.001)
    if speed < 18:
        index = 4
    elif speed < 30:
        index = 3
    elif speed < 45:
        index = 2
    else:
        index = 1
    hour = int(local_hour) if local_hour is not None else datetime.now().hour
    weekday = int(local_weekday) if local_weekday is not None else datetime.now().weekday()
    rush = weekday < 5 and (7 <= hour < 10 or 16 <= hour < 20)
    if rush:
        index = min(5, index + 1)
    labels = {1: "Light", 2: "Moderate", 3: "Busy", 4: "Heavy", 5: "Severe"}
    label = labels.get(index, "Moderate")
    return {
        "level": label.lower(),
        "label": label,
        "index": index,
        "average_speed_kmh": round(speed, 1),
        "is_rush_hour": rush,
        "is_live": False,
        "note": "Estimated from OSRM route speed and local time of day — not live traffic data.",
    }


def _osrm_route(
    origin: dict,
    destination: dict,
    mode: str = "driving",
    local_hour: int | None = None,
    local_weekday: int | None = None,
) -> dict:
    if mode not in OSRM:
        mode = "driving"
    base, profile = OSRM[mode]
    coords = (
        f"{float(origin['lon']):.6f},{float(origin['lat']):.6f};"
        f"{float(destination['lon']):.6f},{float(destination['lat']):.6f}"
    )
    data = _get_json(
        "GET",
        f"{base}/{coords}",
        params={
            "overview": "full",
            "geometries": "geojson",
            "alternatives": 2,
            "steps": "false",
        },
        timeout=30,
    )
    code = data.get("code")
    if code != "Ok" or not data.get("routes"):
        raise RuntimeError(data.get("message") or f"OSRM returned {code}")
    routes = []
    for idx, route in enumerate(data["routes"][:3]):
        distance_km = round(float(route.get("distance", 0)) / 1000.0, 1)
        duration_min = round(float(route.get("duration", 0)) / 60.0, 1)
        geometry = route.get("geometry") or {}
        routes.append(
            {
                "index": idx,
                "distance_km": distance_km,
                "duration_min": duration_min,
                "geometry": geometry,
                "traffic": estimate_traffic(
                    distance_km, duration_min, mode, local_hour, local_weekday
                ),
                "is_primary": idx == 0,
            }
        )
    return {
        "mode": mode,
        "profile": profile,
        "routes": routes,
        "origin": {"name": origin.get("name"), "lat": origin["lat"], "lon": origin["lon"]},
        "destination": {
            "name": destination.get("name"),
            "lat": destination["lat"],
            "lon": destination["lon"],
        },
        "source": "OSRM / OpenStreetMap",
        "note": "Durations are routing estimates from OpenStreetMap data; traffic level is a keyless heuristic, not live traffic.",
    }


def get_routes(
    origin: dict,
    destination: dict,
    modes=("driving", "walking", "cycling"),
    local_hour: int | None = None,
    local_weekday: int | None = None,
) -> dict:
    """Get real distance/time/geometry routes for several modes."""
    key = (
        f"copilot:route:{round(float(origin['lat']), 4)}:{round(float(origin['lon']), 4)}:"
        f"{round(float(destination['lat']), 4)}:{round(float(destination['lon']), 4)}:"
        f"{','.join(modes)}:{local_hour}:{local_weekday}"
    )

    def load():
        results = {}

        def one(mode):
            try:
                return mode, _osrm_route(
                    origin, destination, mode, local_hour, local_weekday
                )
            except Exception as exc:
                logger.warning("osrm_failed", mode=mode, error=str(exc))
                return mode, {"mode": mode, "error": str(exc), "routes": []}

        with ThreadPoolExecutor(max_workers=3) as pool:
            for mode, result in pool.map(one, modes):
                results[mode] = result
        return results

    return _cached(key, load, timeout=900)


def summarize_weather_for_prompt(weather: dict | None) -> str:
    if not weather:
        return "Weather data was unavailable."
    cur = weather.get("current") or {}
    lines = [
        f"Current weather: {cur.get('condition')} {cur.get('icon', '')}, "
        f"{cur.get('temp_c')}°C (feels like {cur.get('feels_like_c')}°C), "
        f"humidity {cur.get('humidity_pct')}%, wind {cur.get('wind_kmh')} km/h, "
        f"precipitation {cur.get('precipitation_mm')} mm."
    ]
    for day in (weather.get("daily") or [])[:4]:
        lines.append(
            f"- {day.get('date')}: {day.get('condition')}, "
            f"{day.get('temp_min_c')}–{day.get('temp_max_c')}°C, "
            f"rain probability {day.get('rain_probability_pct')}%"
        )
    return "\n".join(lines)


def summarize_places_for_prompt(places: dict | None) -> str:
    if not places:
        return "Nearby places data was unavailable."
    lines = []
    foods = places.get("food") or []
    attrs = places.get("attractions") or []
    lines.append(
        f"Real OpenStreetMap places within {places.get('radius_km')} km "
        f"({places.get('counts', {}).get('food', len(foods))} food places, "
        f"{places.get('counts', {}).get('attractions', len(attrs))} attractions found):"
    )
    if foods:
        lines.append("Restaurants/cafés: " + "; ".join(
            f"{x['name']} ({x.get('subcategory')}, {x.get('distance_km')} km"
            + (f", {x.get('cuisine')}" if x.get("cuisine") else "")
            + ")"
            for x in foods[:8]
        ))
    if attrs:
        lines.append("Attractions: " + "; ".join(
            f"{x['name']} ({x.get('subcategory')}, {x.get('distance_km')} km)"
            for x in attrs[:8]
        ))
    return "\n".join(lines)


def _score_destination(weather: dict | None, places: dict | None, route: dict | None) -> dict:
    scores = {}
    if weather and weather.get("current"):
        cur = weather["current"]
        temp = cur.get("temp_c")
        rain = 0
        for day in (weather.get("daily") or [])[:3]:
            try:
                rain = max(rain, float(day.get("rain_probability_pct") or 0))
            except (TypeError, ValueError):
                pass
        if temp is None:
            weather_score = 60
        else:
            comfort = max(0, 100 - abs(float(temp) - 24) * 4)
            weather_score = max(10, min(100, comfort - rain * 0.35))
        scores["weather"] = round(weather_score)
        scores["rain_probability_pct"] = rain
    else:
        scores["weather"] = None
        scores["rain_probability_pct"] = None
    if places:
        counts = places.get("counts") or {}
        food_count = counts.get("food", len(places.get("food") or []))
        attr_count = counts.get("attractions", len(places.get("attractions") or []))
        scores["things_to_do"] = min(100, attr_count * 12 + min(food_count, 20) * 2)
    else:
        food_count = attr_count = 0
        scores["things_to_do"] = None
    if route and route.get("routes"):
        duration = route["routes"][0].get("duration_min") or 0
        scores["accessibility"] = round(max(0, min(100, 100 - duration / 3)))
    else:
        scores["accessibility"] = None
    parts = [(scores.get("weather"), 0.35), (scores.get("things_to_do"), 0.45), (scores.get("accessibility"), 0.20)]
    weighted = [(v, w) for v, w in parts if v is not None]
    if weighted:
        scores["overall"] = round(sum(v * w for v, w in weighted) / sum(w for _, w in weighted))
    else:
        scores["overall"] = None
    return scores


def compare_places(
    places: list[dict],
    origin: dict | None = None,
    days: int = 3,
    local_hour: int | None = None,
    local_weekday: int | None = None,
) -> list[dict]:
    """Compare real weather, places and road access for destinations."""
    results = []
    for raw in (places or [])[:5]:
        dest = raw
        if not all(k in raw for k in ("lat", "lon")):
            found = geocode(raw.get("name") or "", limit=1)
            if not found:
                continue
            dest = found[0]
        lat, lon = float(dest["lat"]), float(dest["lon"])
        weather = None
        nearby = None
        route = None

        def load_weather():
            try:
                return get_weather(lat, lon, max(3, min(int(days or 3), 5)))
            except Exception as exc:
                logger.warning("compare_weather_failed", error=str(exc))
                return None

        def load_places():
            try:
                return find_places(lat, lon, 3000)
            except Exception as exc:
                logger.warning("compare_places_failed", error=str(exc))
                return None

        def load_route():
            if not origin:
                return None
            try:
                bundle = get_routes(origin, dest, modes=("driving",), local_hour=local_hour, local_weekday=local_weekday)
                return bundle.get("driving")
            except Exception as exc:
                logger.warning("compare_route_failed", error=str(exc))
                return None

        with ThreadPoolExecutor(max_workers=3) as pool:
            wf = pool.submit(load_weather)
            pf = pool.submit(load_places)
            rf = pool.submit(load_route)
            weather = wf.result()
            nearby = pf.result()
            route = rf.result()
        scores = _score_destination(weather, nearby, route)
        primary_route = None
        if route and route.get("routes"):
            pr = route["routes"][0]
            primary_route = {
                "distance_km": pr.get("distance_km"),
                "duration_min": pr.get("duration_min"),
                "traffic": pr.get("traffic"),
            }
        results.append(
            {
                "name": dest.get("name"),
                "display_name": dest.get("display_name") or dest.get("name"),
                "country": dest.get("country"),
                "lat": lat,
                "lon": lon,
                "weather": weather,
                "current_weather": (weather or {}).get("current"),
                "places": {
                    "food_count": (nearby or {}).get("counts", {}).get("food", 0),
                    "attractions_count": (nearby or {}).get("counts", {}).get("attractions", 0),
                    "top_restaurants": (nearby or {}).get("food", [])[:3],
                    "top_attractions": (nearby or {}).get("attractions", [])[:4],
                    "radius_km": (nearby or {}).get("radius_km"),
                },
                "route": primary_route,
                "scores": scores,
            }
        )
    results.sort(
        key=lambda r: (r.get("scores", {}).get("overall") is not None, r.get("scores", {}).get("overall") or 0),
        reverse=True,
    )
    return results


# ─── Multi-modal journeys (trains / buses / flights) ────────────────────────


def decode_polyline(points: str, precision: int = 7) -> list[list[float]]:
    """Decode a Google/MOTIS encoded polyline into GeoJSON [lon, lat] pairs."""
    if not points:
        return []
    factor = 10 ** precision
    index = 0
    lat = lng = 0
    coords: list[list[float]] = []
    length = len(points)

    def next_value():
        nonlocal index
        shift = result = 0
        while index < length:
            byte = ord(points[index]) - 63
            index += 1
            result |= (byte & 0x1F) << shift
            shift += 5
            if byte < 0x20:
                break
        return ~(result >> 1) if (result & 1) else (result >> 1)

    try:
        while index < length:
            lat += next_value()
            lng += next_value()
            coords.append([lng / factor, lat / factor])
    except Exception:
        return coords
    return coords


def _downsample_coords(coords: list[list[float]], max_points: int = 1200) -> list[list[float]]:
    if not coords or len(coords) <= max_points:
        return coords
    step = math.ceil(len(coords) / max_points)
    sampled = coords[::step]
    if sampled[-1] != coords[-1]:
        sampled.append(coords[-1])
    return sampled


RAIL_MODES = {
    "HIGHSPEED_RAIL",
    "LONG_DISTANCE",
    "RAIL",
    "REGIONAL_RAIL",
    "NIGHT_RAIL",
    "SUBURBAN",
    "METRO",
    "SUBWAY",
    "TRAM",
    "FUNICULAR",
}
ROAD_TRANSIT_MODES = {"BUS", "COACH", "TROLLEYBUS"}


def find_nearest_airports(lat: float, lon: float, radius: int = 140000) -> list[dict]:
    """Find airports with IATA codes near a point from OpenStreetMap."""
    key = f"copilot:airports:{round(float(lat), 3)}:{round(float(lon), 3)}:{radius}"

    def load():
        query = f"""
[out:json][timeout:25];
(
  nwr["aeroway"="aerodrome"]["iata"](around:{radius},{lat},{lon});
  nwr["aeroway"="aerodrome"]["iata_code"](around:{radius},{lat},{lon});
);
out center tags 40;
"""
        data = None
        for endpoint in OVERPASS_URLS:
            try:
                data = _get_json("POST", endpoint, data={"data": query}, timeout=35)
                if data is not None:
                    break
            except Exception as exc:
                logger.warning("airports_overpass_failed", error=str(exc))
        if data is None:
            raise RuntimeError("Airport lookup failed")
        airports = []
        seen = set()
        for el in data.get("elements", []):
            tags = el.get("tags") or {}
            iata = (tags.get("iata") or tags.get("iata_code") or "").strip().upper()
            if len(iata) != 3:
                continue
            el_lat = el.get("lat") or (el.get("center") or {}).get("lat")
            el_lon = el.get("lon") or (el.get("center") or {}).get("lon")
            if el_lat is None or el_lon is None or (iata, round(float(el_lat), 2)) in seen:
                continue
            seen.add((iata, round(float(el_lat), 2)))
            passengers = 0
            try:
                passengers = int(str(tags.get("passengers") or "0").replace(",", ""))
            except (TypeError, ValueError):
                passengers = 0
            airports.append(
                {
                    "name": tags.get("name") or iata,
                    "iata": iata,
                    "lat": float(el_lat),
                    "lon": float(el_lon),
                    "distance_km": haversine_km(lat, lon, float(el_lat), float(el_lon)),
                    "city": tags.get("addr:city") or tags.get("city") or "",
                    "passengers": passengers,
                    "airport_type": tags.get("aerodrome") or "",
                    "aerodrome_type": tags.get("aerodrome:type") or "",
                }
            )
        # Prefer major passenger airports (MUC over a small private airfield)
        # and only use distance when passenger numbers are unknown.
        airports.sort(key=lambda x: (-(x.get("passengers") or 0), x["distance_km"]))
        return airports[:4]

    return _cached(key, load, timeout=21600)


def _transit_leg(leg: dict) -> dict:
    from_info = leg.get("from") or {}
    to_info = leg.get("to") or {}
    geometry = leg.get("legGeometry") or {}
    coords = decode_polyline(
        geometry.get("points") or "", int(geometry.get("precision") or 7)
    )
    if not coords and "lat" in from_info and "lat" in to_info:
        coords = [
            [float(from_info.get("lon", 0)), float(from_info.get("lat", 0))],
            [float(to_info.get("lon", 0)), float(to_info.get("lat", 0))],
        ]
    coords = _downsample_coords(coords, 380)
    mode = str(leg.get("mode") or "WALK")
    return {
        "mode": mode,
        "route": leg.get("routeShortName") or leg.get("routeLongName") or "",
        "route_long_name": leg.get("routeLongName") or "",
        "agency": leg.get("agencyName") or "",
        "headsign": leg.get("headsign") or "",
        "from_name": from_info.get("name") or "",
        "to_name": to_info.get("name") or "",
        "from_lat": from_info.get("lat"),
        "from_lon": from_info.get("lon"),
        "to_lat": to_info.get("lat"),
        "to_lon": to_info.get("lon"),
        "start_time": leg.get("startTime"),
        "end_time": leg.get("endTime"),
        "duration_min": round(float(leg.get("duration") or 0) / 60.0, 1),
        "distance_km": round(float(leg.get("distance") or 0) / 1000.0, 1)
        if leg.get("distance")
        else None,
        "geometry": {"type": "LineString", "coordinates": coords},
    }


def _parse_transit_itinerary(itinerary: dict, idx: int) -> dict:
    legs = [_transit_leg(leg) for leg in (itinerary.get("legs") or [])[:16]]
    coords: list[list[float]] = []
    for leg in legs:
        pts = (leg.get("geometry") or {}).get("coordinates") or []
        if coords and pts and coords[-1] == pts[0]:
            coords.extend(pts[1:])
        else:
            coords.extend(pts)
    coords = _downsample_coords(coords, 1400)
    primary = [leg["route"] or leg["mode"] for leg in legs if leg["mode"] not in ("WALK", "BIKE")]
    return {
        "id": itinerary.get("id") or f"itinerary-{idx}",
        "duration_min": round(float(itinerary.get("duration") or 0) / 60.0, 1),
        "transfers": itinerary.get("transfers"),
        "start_time": itinerary.get("startTime"),
        "end_time": itinerary.get("endTime"),
        "legs": legs,
        "geometry": {"type": "LineString", "coordinates": coords},
        "summary": " → ".join(primary[:6]) or "Transit journey",
        "modes": sorted({leg["mode"] for leg in legs if leg["mode"] not in ("WALK", "BIKE")}),
    }


def get_public_transit(
    origin: dict,
    destination: dict,
    depart_at: str | None = None,
    itineraries: int = 4,
) -> dict:
    """Real scheduled public-transit itineraries via the free Transitous API (MOTIS)."""
    if not depart_at:
        depart_at = (datetime.now(timezone.utc) + timedelta(minutes=45)).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )
    key = (
        f"copilot:transit:{round(float(origin['lat']), 4)}:{round(float(origin['lon']), 4)}:"
        f"{round(float(destination['lat']), 4)}:{round(float(destination['lon']), 4)}:"
        f"{depart_at[:16]}:{itineraries}"
    )

    def load():
        params = {
            "fromPlace": f"{float(origin['lat'])},{float(origin['lon'])}",
            "toPlace": f"{float(destination['lat'])},{float(destination['lon'])}",
            "time": depart_at,
            "numItineraries": itineraries,
        }
        data = _get_json(
            "GET",
            "https://api.transitous.org/api/v1/plan",
            params=params,
            timeout=35,
        )
        parsed = [
            _parse_transit_itinerary(it, i)
            for i, it in enumerate((data.get("itineraries") or [])[:itineraries])
        ]
        return {
            "itineraries": parsed,
            "source": "Transitous public transport routing (MOTIS) using open GTFS data",
            "depart_at": depart_at,
        }

    return _cached(key, load, timeout=300)


def _slug(text: str) -> str:
    return quote((text or "").strip().lower().replace(" ", "-"), safe="")


def _transport_links(origin: dict, destination: dict, mode: str, airports: dict | None = None) -> list[dict]:
    o, d = origin.get("name") or "Origin", destination.get("name") or "Destination"
    o_lat, o_lon = float(origin["lat"]), float(origin["lon"])
    d_lat, d_lon = float(destination["lat"]), float(destination["lon"])
    gmaps_common = f"https://www.google.com/maps/dir/?api=1&origin={o_lat},{o_lon}&destination={d_lat},{d_lon}"
    links = []
    if mode == "flight":
        o_code = (airports or {}).get("origin", {}).get("iata") or o
        d_code = (airports or {}).get("destination", {}).get("iata") or d
        links.append(
            {
                "label": "Search flights on Google Flights",
                "url": "https://www.google.com/travel/flights?q="
                + quote(f"Flights from {o_code} to {d_code}"),
            }
        )
        links.append({"label": "Skyscanner flights", "url": "https://www.skyscanner.net/"})
    elif mode == "train":
        links.append({"label": "Google Maps transit", "url": gmaps_common + "&travelmode=transit"})
        links.append({"label": "IRCTC train search (India)", "url": "https://www.irctc.co.in/nget/train-search"})
        links.append({"label": "Trainline (Europe)", "url": "https://www.thetrainline.com/"})
    elif mode == "bus":
        links.append({"label": "Google Maps transit", "url": gmaps_common + "&travelmode=transit"})
        links.append({"label": "RedBus (India)", "url": f"https://www.redbus.in/bus-tickets/{_slug(o)}-to-{_slug(d)}"})
        links.append({"label": "FlixBus", "url": "https://www.flixbus.com/"})
    elif mode == "car":
        links.append({"label": "Navigate in Google Maps", "url": gmaps_common + "&travelmode=driving"})
    links.append({"label": "Rome2Rio search", "url": f"https://www.rome2rio.com/s/{quote(o)}/{quote(d)}"})
    return links


def get_transport_options(
    origin: dict,
    destination: dict,
    depart_at: str | None = None,
    local_hour: int | None = None,
    local_weekday: int | None = None,
) -> dict:
    """Multi-modal source→destination options: train, bus, flight and car."""
    o_lat, o_lon = float(origin["lat"]), float(origin["lon"])
    d_lat, d_lon = float(destination["lat"]), float(destination["lon"])
    gc_km = round(haversine_km(o_lat, o_lon, d_lat, d_lon), 1)
    depart_iso = depart_at or (datetime.now(timezone.utc) + timedelta(minutes=45)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    key = f"copilot:transport:{round(o_lat,3)}:{round(o_lon,3)}:{round(d_lat,3)}:{round(d_lon,3)}:{depart_iso[:16]}"

    def load():
        results = {
            "transit": None,
            "origin_airports": None,
            "destination_airports": None,
            "drive": None,
        }

        def load_transit():
            try:
                return get_public_transit(origin, destination, depart_iso)
            except Exception as exc:
                logger.warning("transitous_failed", error=str(exc))
                return {"itineraries": [], "error": str(exc)[:200], "source": "Transitous"}

        def load_airports_o():
            try:
                return find_nearest_airports(o_lat, o_lon)
            except Exception as exc:
                logger.warning("origin_airports_failed", error=str(exc))
                return []

        def load_airports_d():
            try:
                return find_nearest_airports(d_lat, d_lon)
            except Exception as exc:
                logger.warning("destination_airports_failed", error=str(exc))
                return []

        def load_drive():
            try:
                return get_routes(
                    origin,
                    destination,
                    modes=("driving",),
                    local_hour=local_hour,
                    local_weekday=local_weekday,
                )
            except Exception as exc:
                logger.warning("transport_drive_failed", error=str(exc))
                return None

        with ThreadPoolExecutor(max_workers=4) as pool:
            f_transit = pool.submit(load_transit)
            f_ao = pool.submit(load_airports_o)
            f_ad = pool.submit(load_airports_d)
            f_drive = pool.submit(load_drive)
            transit = f_transit.result()
            o_airports = f_ao.result()
            d_airports = f_ad.result()
            drive_bundle = f_drive.result()
        results["transit"] = transit
        results["origin_airports"] = o_airports
        results["destination_airports"] = d_airports
        results["drive"] = drive_bundle
        itineraries = transit.get("itineraries") or []
        drive = ((drive_bundle or {}).get("driving") or {})
        drive_routes = drive.get("routes") or []
        car_primary = drive_routes[0] if drive_routes else None
        car_geometry = (car_primary or {}).get("geometry")
        options = []

        # ── Train ──────────────────────────────────────────────
        rail_it = None
        for it in itineraries:
            if any(m in RAIL_MODES for m in (it.get("modes") or [])):
                rail_it = it
                break
        if rail_it:
            options.append(
                {
                    "mode": "train",
                    "label": "Train",
                    "icon": "🚆",
                    "available": True,
                    "real_timetable": True,
                    "duration_min": rail_it["duration_min"],
                    "transfers": rail_it.get("transfers"),
                    "departure": rail_it.get("start_time"),
                    "arrival": rail_it.get("end_time"),
                    "summary": rail_it.get("summary"),
                    "legs": rail_it.get("legs"),
                    "geometry": rail_it.get("geometry"),
                    "source": transit.get("source") or "Transitous",
                    "estimated": False,
                    "note": "Real timetable from Transitous open GTFS data. Fares and seat availability are not included.",
                    "links": _transport_links(origin, destination, "train"),
                    "co2_kg": round(gc_km * 0.04, 1),
                }
            )
        else:
            minutes = max(45, round(gc_km / 80.0 * 60 + 30)) if gc_km else None
            options.append(
                {
                    "mode": "train",
                    "label": "Train",
                    "icon": "🚆",
                    "available": True,
                    "real_timetable": False,
                    "duration_min": minutes,
                    "transfers": None,
                    "summary": "Estimated city-to-city train time",
                    "legs": [],
                    "geometry": (rail_it or {}).get("geometry") or car_geometry,
                    "source": "Distance-based estimate (no rail timetable found for this route)",
                    "estimated": True,
                    "note": (
                        transit.get("error")
                        and "Transitous timetable request failed; showing a planning estimate."
                    )
                    or "No public-transit timetable was found between these points. Duration is an estimate; use the search links for actual trains.",
                    "links": _transport_links(origin, destination, "train"),
                    "co2_kg": round(gc_km * 0.04, 1),
                }
            )

        # ── Bus ────────────────────────────────────────────────
        bus_it = None
        for it in itineraries:
            modes = [m for m in (it.get("modes") or []) if m != "WALK"]
            if modes and all(m in ROAD_TRANSIT_MODES for m in modes):
                bus_it = it
                break
        if bus_it:
            options.append(
                {
                    "mode": "bus",
                    "label": "Bus / coach",
                    "icon": "🚌",
                    "available": True,
                    "real_timetable": True,
                    "duration_min": bus_it["duration_min"],
                    "transfers": bus_it.get("transfers"),
                    "departure": bus_it.get("start_time"),
                    "arrival": bus_it.get("end_time"),
                    "summary": bus_it.get("summary"),
                    "legs": bus_it.get("legs"),
                    "geometry": bus_it.get("geometry"),
                    "source": transit.get("source") or "Transitous",
                    "estimated": False,
                    "note": "Real bus/coach timetable from Transitous open GTFS data. Fares and seat availability are not included.",
                    "links": _transport_links(origin, destination, "bus"),
                    "co2_kg": round(gc_km * 0.08, 1),
                }
            )
        else:
            minutes = (
                round((car_primary["duration_min"] * 1.2) + 15)
                if car_primary
                else max(45, round(gc_km / 55.0 * 60 + 25))
            )
            options.append(
                {
                    "mode": "bus",
                    "label": "Bus / coach",
                    "icon": "🚌",
                    "available": True,
                    "real_timetable": False,
                    "duration_min": minutes,
                    "transfers": None,
                    "summary": "Estimated coach travel time",
                    "legs": [],
                    "geometry": car_geometry,
                    "source": "Road-distance estimate (no bus timetable found for this route)",
                    "estimated": True,
                    "note": "No scheduled bus/coach was found between these points. Duration is a road-time estimate; use the search links for operators and timetables.",
                    "links": _transport_links(origin, destination, "bus"),
                    "co2_kg": round(gc_km * 0.08, 1),
                }
            )

        # ── Flight ─────────────────────────────────────────────
        o_air = o_airports[0] if o_airports else None
        d_air = d_airports[0] if d_airports else None
        if o_air and d_air:
            flight_km = haversine_km(o_air["lat"], o_air["lon"], d_air["lat"], d_air["lon"])
            block_min = round(30 + flight_km / 750.0 * 60)
            total_min = block_min + 75  # taxi, security, baggage
            airport_note = (
                f"Nearest airports found on OpenStreetMap: {o_air['name']} ({o_air['iata']}) → "
                f"{d_air['name']} ({d_air['iata']})."
            )
        else:
            flight_km = gc_km
            block_min = round(30 + flight_km / 750.0 * 60)
            total_min = block_min + 90
            airport_note = "No IATA airport was found near both points; using a distance-based flight estimate."
        flight_geom = {
            "type": "LineString",
            "coordinates": [
                [o_lon, o_lat],
                [(o_lon + d_lon) / 2, (o_lat + d_lat) / 2],
                [d_lon, d_lat],
            ],
        }
        options.append(
            {
                "mode": "flight",
                "label": "Flight",
                "icon": "✈️",
                "available": True,
                "real_timetable": False,
                "duration_min": total_min,
                "flight_time_min": block_min,
                "distance_km": round(flight_km, 1),
                "origin_airports": o_airports or [],
                "destination_airports": d_airports or [],
                "summary": (
                    f"{o_air['iata']} → {d_air['iata']} · ~{block_min} min in the air"
                    if o_air and d_air
                    else f"~{block_min} min flight estimate"
                ),
                "geometry": flight_geom,
                "source": "Airport lookup: OpenStreetMap/Overpass · duration: distance-based estimate",
                "estimated": True,
                "note": airport_note
                + " Schedules and fares are not live; search links below have current options.",
                "links": _transport_links(origin, destination, "flight", {"origin": o_air, "destination": d_air}),
                "co2_kg": round(flight_km * 0.15, 1),
            }
        )

        # ── Car ────────────────────────────────────────────────
        if car_primary:
            options.append(
                {
                    "mode": "car",
                    "label": "Car",
                    "icon": "🚗",
                    "available": True,
                    "real_timetable": False,
                    "duration_min": car_primary["duration_min"],
                    "distance_km": car_primary["distance_km"],
                    "traffic": car_primary.get("traffic"),
                    "summary": f"{car_primary['distance_km']} km driving route",
                    "geometry": car_primary.get("geometry"),
                    "source": "OSRM / OpenStreetMap real road route",
                    "estimated": False,
                    "note": "Real road distance and typical drive time; traffic label is an estimate, not live congestion.",
                    "links": _transport_links(origin, destination, "car"),
                    "co2_kg": round(car_primary["distance_km"] * 0.17, 1),
                }
            )
        return {
            "origin": origin,
            "destination": destination,
            "distance_km": gc_km,
            "depart_at": depart_iso,
            "options": options,
            "transit_itineraries": itineraries[:3],
            "transit_source": "Transitous / open GTFS" if itineraries else None,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "note": "Train/bus options marked real use Transitous timetables; flight is an estimate from real OSM airports; train/bus fallback durations and traffic are estimates. Fares, seats and live traffic are not included.",
        }

    return _cached(key, load, timeout=240)


def get_tour(stops: list[dict], mode: str = "driving") -> dict:
    """Real multi-stop route for animated stop-by-stop map tours."""
    if not isinstance(stops, list) or len(stops) < 2:
        raise ValueError("At least two stops are required")
    if len(stops) > 8:
        stops = stops[:8]
    if mode not in OSRM:
        mode = "driving"
    clean_stops = []
    for index, stop in enumerate(stops):
        try:
            clean_stops.append(
                {
                    "name": str(stop.get("name") or f"Stop {index + 1}")[:120],
                    "lat": float(stop["lat"]),
                    "lon": float(stop["lon"]),
                }
            )
        except (TypeError, ValueError, KeyError):
            raise ValueError("Every stop needs a name, lat and lon")
    coords = ";".join(f"{s['lon']:.6f},{s['lat']:.6f}" for s in clean_stops)
    key = f"copilot:tour:{mode}:{coords[:400]}"

    def load():
        base, profile = OSRM[mode]
        data = _get_json(
            "GET",
            f"{base}/{coords}",
            params={"overview": "full", "geometries": "geojson", "steps": "false"},
            timeout=35,
        )
        if data.get("code") != "Ok" or not data.get("routes"):
            raise RuntimeError(data.get("message") or "Tour routing failed")
        route = data["routes"][0]
        legs = []
        for i, leg in enumerate(route.get("legs") or []):
            legs.append(
                {
                    "from_index": i,
                    "to_index": i + 1,
                    "distance_km": round(float(leg.get("distance") or 0) / 1000.0, 2),
                    "duration_min": round(float(leg.get("duration") or 0) / 60.0, 1),
                }
            )
        return {
            "mode": mode,
            "profile": profile,
            "stops": clean_stops,
            "geometry": route.get("geometry") or {},
            "distance_km": round(float(route.get("distance") or 0) / 1000.0, 1),
            "duration_min": round(float(route.get("duration") or 0) / 60.0, 1),
            "legs": legs,
            "source": "OSRM / OpenStreetMap",
            "note": "Real multi-stop route. The animation moves along the road geometry; stop order follows the numbered markers.",
        }

    return _cached(key, load, timeout=900)
