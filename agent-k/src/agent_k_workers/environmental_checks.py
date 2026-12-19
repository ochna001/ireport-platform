"""Fail-open local weather, seismic, and situational context checks for incident evidence.

Uses free unauthenticated public endpoints (Open-Meteo and USGS FDSN) alongside
local Philippine time and bounded database context. Any network or parse failure
fails open and never blocks triage.
"""

from __future__ import annotations

import json
import math
import re
import time
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from .contracts import ReportContext, SituationalContext, VisionWorkerResult

HttpGetBytes = Callable[[str, float], bytes]

_WEATHER_CACHE: dict[tuple[float, float], tuple[float, dict[str, Any]]] = {}
_SEISMIC_CACHE: dict[tuple[float, float, str], tuple[float, dict[str, Any]]] = {}
_WEATHER_TTL_SECONDS = 15 * 60
_SEISMIC_TTL_SECONDS = 5 * 60
_REQUEST_TIMEOUT_SECONDS = 3.0
_PHILIPPINES_TZ = timezone(timedelta(hours=8), name="Asia/Manila")

_FLOOD_TERMS = re.compile(
    r"\b(?:flood(?:ed|ing|water|waters)?|baha|binaha|submerged|inundat(?:ed|ion)|flash[- ]flood|"
    r"waist[- ]deep|chest[- ]deep|overflowing river)\b",
    re.I,
)
_SEISMIC_TERMS = re.compile(
    r"\b(?:earthquake|lindol|quake|tremor|aftershock|seismic|ground shaking)\b",
    re.I,
)
_GEOHAZARD_COLLAPSE_TERMS = re.compile(
    r"\b(?:collapsed? (?:building|house|wall|bridge|structure)|cracked walls?|building collapse|landslide)\b",
    re.I,
)

WMO_WEATHER_LABELS: dict[int, str] = {
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Rime fog",
    51: "Light drizzle",
    53: "Moderate drizzle",
    55: "Dense drizzle",
    61: "Slight rain",
    63: "Moderate rain",
    65: "Heavy rain",
    80: "Slight rain showers",
    81: "Moderate rain showers",
    82: "Violent rain showers",
    95: "Thunderstorm",
    96: "Thunderstorm with hail",
    99: "Severe thunderstorm with hail",
}


@dataclass(frozen=True)
class EnvironmentalContext:
    weather_checked: bool = False
    weather_code: int | None = None
    weather_label: str | None = None
    current_precipitation_mm: float | None = None
    past_24h_precipitation_mm: float | None = None
    wind_speed_kmh: float | None = None
    temperature_c: float | None = None
    seismic_checked: bool = False
    recent_earthquakes_count: int | None = None
    nearest_earthquake_summary: str | None = None
    nearby_same_event_reports: int = 0


def clear_environmental_caches() -> None:
    _WEATHER_CACHE.clear()
    _SEISMIC_CACHE.clear()


def _combined_text(result: VisionWorkerResult, context: ReportContext | None) -> str:
    parts: list[str] = []
    if context is not None:
        if context.description:
            parts.append(context.description)
        parts.extend(c.text for c in context.corrections if c.text)
    for photo in result.photo_observations:
        if photo.accepted and photo.grounded_description:
            parts.append(photo.grounded_description)
    return " ".join(parts)


def should_check_weather(
    result: VisionWorkerResult,
    context: ReportContext | None,
    likely_incident_type: str | None = None,
) -> bool:
    if (likely_incident_type or "").strip().casefold() == "flood":
        return True
    if any(
        not s.uncertain and s.incident_type == "flood" and s.confidence >= 0.65
        for s in result.incident_type_signals
    ):
        return True
    return bool(_FLOOD_TERMS.search(_combined_text(result, context)))


def should_check_seismic(
    result: VisionWorkerResult,
    context: ReportContext | None,
    likely_incident_type: str | None = None,
) -> bool:
    del likely_incident_type
    return bool(_SEISMIC_TERMS.search(_combined_text(result, context)))


def should_fetch_seismic_context(
    result: VisionWorkerResult,
    context: ReportContext | None,
    likely_incident_type: str | None = None,
) -> bool:
    """Broadened trigger for supplying USGS seismic context to Gemini."""
    if should_check_seismic(result, context, likely_incident_type):
        return True
    if (likely_incident_type or "").strip().casefold() == "geohazard_or_structural_damage":
        return True
    return bool(_GEOHAZARD_COLLAPSE_TERMS.search(_combined_text(result, context)))


def _default_http_get(url: str, timeout: float) -> bytes:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "iReport-AgentK/1.0 (+capstone-consistency-check)"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _utc_aware(value: datetime | None, fallback: datetime) -> datetime:
    if value is None:
        return fallback
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _fetch_weather(
    latitude: float,
    longitude: float,
    *,
    http_get: HttpGetBytes,
) -> dict[str, Any] | None:
    cache_key = (round(latitude, 2), round(longitude, 2))
    now_mono = time.monotonic()
    cached = _WEATHER_CACHE.get(cache_key)
    if cached is not None and (now_mono - cached[0]) < _WEATHER_TTL_SECONDS:
        return cached[1]

    url = (
        "https://api.open-meteo.com/v1/forecast"
        f"?latitude={latitude:.4f}&longitude={longitude:.4f}"
        "&current=weather_code,precipitation,rain,wind_speed_10m,temperature_2m"
        "&hourly=precipitation&past_hours=24&forecast_hours=1&timezone=Asia%2FManila"
    )
    try:
        payload = json.loads(http_get(url, _REQUEST_TIMEOUT_SECONDS).decode("utf-8"))
        if not isinstance(payload, dict):
            return None
        current = payload.get("current") or {}
        raw_code = current.get("weather_code")
        weather_code = int(raw_code) if isinstance(raw_code, (int, float)) else None
        raw_precip = current.get("precipitation")
        current_precip = float(raw_precip) if isinstance(raw_precip, (int, float)) else 0.0
        raw_wind = current.get("wind_speed_10m")
        wind_speed = round(float(raw_wind), 1) if isinstance(raw_wind, (int, float)) else None
        raw_temp = current.get("temperature_2m")
        temp_c = round(float(raw_temp), 1) if isinstance(raw_temp, (int, float)) else None
        hourly = payload.get("hourly") or {}
        hourly_times = hourly.get("time") or []
        hourly_precip = hourly.get("precipitation") or []
        current_time_str = str(current.get("time") or "")
        past_values: list[float] = []
        for idx, amount in enumerate(hourly_precip):
            if not isinstance(amount, (int, float)):
                continue
            if idx < len(hourly_times) and current_time_str and str(hourly_times[idx]) > current_time_str:
                continue
            past_values.append(float(amount))
        if not past_values:
            past_values = [float(x) for x in hourly_precip[:24] if isinstance(x, (int, float))]
        parsed = {
            "weather_code": weather_code,
            "weather_label": WMO_WEATHER_LABELS.get(weather_code, f"Weather code {weather_code}")
            if weather_code is not None
            else None,
            "current_precipitation_mm": current_precip,
            "past_24h_precipitation_mm": round(sum(past_values), 2),
            "wind_speed_kmh": wind_speed,
            "temperature_c": temp_c,
        }
        if weather_code is not None:
            _WEATHER_CACHE[cache_key] = (now_mono, parsed)
            return parsed
    except Exception:
        return None
    return None


def _fetch_seismic(
    latitude: float,
    longitude: float,
    *,
    report_time: datetime | None,
    now_utc: datetime,
    http_get: HttpGetBytes,
) -> dict[str, Any] | None:
    end_dt = _utc_aware(report_time, now_utc)
    if end_dt < now_utc:
        end_dt = min(now_utc, end_dt + timedelta(hours=1))
    start_dt = end_dt - timedelta(hours=24)
    start_iso = start_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    end_iso = end_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    cache_key = (round(latitude, 2), round(longitude, 2), start_iso[:13])
    now_mono = time.monotonic()
    cached = _SEISMIC_CACHE.get(cache_key)
    if cached is not None and (now_mono - cached[0]) < _SEISMIC_TTL_SECONDS:
        return cached[1]

    url = (
        "https://earthquake.usgs.gov/fdsnws/event/1/query"
        f"?format=geojson&latitude={latitude:.4f}&longitude={longitude:.4f}"
        f"&maxradiuskm=250&starttime={start_iso}&endtime={end_iso}&minmagnitude=3.0"
    )
    try:
        payload = json.loads(http_get(url, _REQUEST_TIMEOUT_SECONDS).decode("utf-8"))
        if not isinstance(payload, dict) or not isinstance(payload.get("features"), list):
            return None
        features = payload["features"]
        nearest_summary: str | None = None
        best_distance: float | None = None
        for feature in features:
            props = feature.get("properties") or {}
            coords = (feature.get("geometry") or {}).get("coordinates") or []
            if len(coords) < 2 or not isinstance(coords[0], (int, float)) or not isinstance(coords[1], (int, float)):
                continue
            dist_km = _haversine_km(latitude, longitude, float(coords[1]), float(coords[0]))
            if best_distance is None or dist_km < best_distance:
                best_distance = dist_km
                mag = props.get("mag")
                mag_text = f"M{float(mag):.1f}" if isinstance(mag, (int, float)) else "An"
                nearest_summary = f"{mag_text} earthquake recorded ~{round(dist_km)} km away"
        parsed = {
            "recent_earthquakes_count": len(features),
            "nearest_earthquake_summary": nearest_summary,
        }
        _SEISMIC_CACHE[cache_key] = (now_mono, parsed)
        return parsed
    except Exception:
        return None


def fetch_environmental_context(
    *,
    latitude: float | None,
    longitude: float | None,
    report_time: datetime | None,
    check_weather: bool,
    check_seismic: bool,
    nearby_same_event_reports: int = 0,
    http_get: HttpGetBytes | None = None,
    now: datetime | None = None,
) -> EnvironmentalContext:
    """Query Open-Meteo / USGS fail-open and return factual context."""
    now_utc = _utc_aware(now, datetime.now(timezone.utc))
    getter = http_get or _default_http_get
    use_custom_http = http_get is not None
    has_coords = latitude is not None and longitude is not None

    weather_info: dict[str, Any] | None = None
    if check_weather and has_coords:
        rt_utc = _utc_aware(report_time, now_utc)
        if abs((now_utc - rt_utc).total_seconds()) <= 24 * 60 * 60:
            if use_custom_http:
                clear_environmental_caches()
            weather_info = _fetch_weather(float(latitude), float(longitude), http_get=getter)

    seismic_info: dict[str, Any] | None = None
    if check_seismic and has_coords:
        if use_custom_http:
            clear_environmental_caches()
        seismic_info = _fetch_seismic(
            float(latitude),
            float(longitude),
            report_time=report_time,
            now_utc=now_utc,
            http_get=getter,
        )

    return EnvironmentalContext(
        weather_checked=weather_info is not None,
        weather_code=weather_info["weather_code"] if weather_info else None,
        weather_label=weather_info["weather_label"] if weather_info else None,
        current_precipitation_mm=weather_info["current_precipitation_mm"] if weather_info else None,
        past_24h_precipitation_mm=weather_info["past_24h_precipitation_mm"] if weather_info else None,
        wind_speed_kmh=weather_info["wind_speed_kmh"] if weather_info else None,
        temperature_c=weather_info["temperature_c"] if weather_info else None,
        seismic_checked=seismic_info is not None,
        recent_earthquakes_count=seismic_info["recent_earthquakes_count"] if seismic_info else None,
        nearest_earthquake_summary=seismic_info["nearest_earthquake_summary"] if seismic_info else None,
        nearby_same_event_reports=max(0, int(nearby_same_event_reports)),
    )


def _time_of_day_period(hour: int) -> str:
    if 0 <= hour < 5:
        return "Late night"
    if 5 <= hour < 8:
        return "Early morning / dawn"
    if 8 <= hour < 12:
        return "Morning (broad daylight)"
    if 12 <= hour < 17:
        return "Afternoon (broad daylight)"
    if 17 <= hour < 19:
        return "Late afternoon / dusk"
    return "Nighttime"


def format_situational_context(
    *,
    report_time: datetime | None,
    env_ctx: EnvironmentalContext | None = None,
    db_context: dict[str, Any] | None = None,
    reporter_distance_meters: float | None = None,
) -> SituationalContext | None:
    """Assemble factual time, weather, seismic, and database summary for Gemini."""
    local_report_time: str | None = None
    if report_time is not None:
        local_dt = (
            report_time.astimezone(_PHILIPPINES_TZ)
            if report_time.tzinfo is not None
            else report_time
        )
        time_str = local_dt.strftime("%I:%M %p").lstrip("0")
        local_report_time = (
            f"{local_dt.strftime('%Y-%m-%d')} {time_str} PHT "
            f"({_time_of_day_period(local_dt.hour)})"
        )

    local_weather: str | None = None
    seismic_activity: str | None = None
    if env_ctx is not None:
        if env_ctx.weather_checked and env_ctx.weather_label:
            parts = [
                env_ctx.weather_label,
                f"current rain {env_ctx.current_precipitation_mm or 0.0:.1f} mm",
                f"past 24h rain {env_ctx.past_24h_precipitation_mm or 0.0:.1f} mm",
            ]
            if env_ctx.wind_speed_kmh is not None:
                parts.append(f"wind {env_ctx.wind_speed_kmh:.1f} km/h")
            if env_ctx.temperature_c is not None:
                parts.append(f"{env_ctx.temperature_c:.1f}°C")
            local_weather = ", ".join(parts)
        if env_ctx.seismic_checked:
            if env_ctx.nearest_earthquake_summary:
                seismic_activity = (
                    f"{env_ctx.recent_earthquakes_count} earthquake(s) M3.0+ within 250 km "
                    f"in past 24h; nearest: {env_ctx.nearest_earthquake_summary}"
                )
            else:
                seismic_activity = "0 earthquakes M3.0+ within 250 km in past 24h (USGS)"

    area_summary: str | None = None
    nearby_incidents: tuple[str, ...] = ()
    reporter_summary: str | None = None
    if isinstance(db_context, dict):
        raw_area = str(db_context.get("area_summary") or "").strip()
        if raw_area:
            area_summary = raw_area
        raw_nearby = db_context.get("nearby_incidents") or ()
        nearby_incidents = tuple(
            str(item).strip() for item in raw_nearby if str(item).strip()
        )[:5]
        raw_reporter = str(db_context.get("reporter_summary") or "").strip()
        if raw_reporter:
            reporter_summary = raw_reporter

    distance_note: str | None = None
    if reporter_distance_meters is not None and reporter_distance_meters >= 0:
        if reporter_distance_meters >= 1000:
            distance_note = f"Reporter device GPS was {reporter_distance_meters / 1000:.1f} km from the reported incident pin"
        else:
            distance_note = f"Reporter device GPS was ~{round(reporter_distance_meters)} m from the reported incident pin"

    if not any((
        local_report_time,
        local_weather,
        seismic_activity,
        area_summary,
        nearby_incidents,
        reporter_summary,
        distance_note,
    )):
        return None

    return SituationalContext(
        local_report_time=local_report_time,
        local_weather=local_weather,
        seismic_activity=seismic_activity,
        database_area_summary=area_summary,
        database_nearby_incidents=nearby_incidents,
        reporter_db_summary=reporter_summary,
        device_pin_distance_note=distance_note,
    )
