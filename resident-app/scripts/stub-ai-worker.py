"""Lightweight stub AI worker for local emulator testing.

Runs on port 8000 and mimics /chat/classify with simple keyword-based routing.
This is NOT the real AI worker; use it only to test the chat UI end-to-end.
"""
import uvicorn
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

app = FastAPI(title="iReport Stub AI Worker")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health_check():
    return {"status": "ok", "vlm_model": "stub", "vlm_provider": "stub", "rag_enabled": False}


@app.post("/chat/classify")
async def chat_classify(request: Request):
    body = await request.json()
    text = (body.get("text") or "").strip().lower()
    media_urls = body.get("media_urls") or []

    if not text and not media_urls:
        return JSONResponse(
            {"status": "error", "reason": "Missing text or media_urls"}, status_code=400
        )

    # Simple keyword-based routing for UI testing
    if any(word in text for word in ["fire", "burn", "sunog", "nasusunog", "sunog"]):
        incident_type = "fire"
        agency = "bfp"
        severity = 4
    elif any(word in text for word in ["crash", "accident", "aksidente", "bangga", "holdap", "nakawan", "snatcher", "baril"]):
        incident_type = "crime/accident"
        agency = "pnp"
        severity = 3
    elif any(word in text for word in ["flood", "baha", "landslide", "lindol", "earthquake", "bagyo"]):
        incident_type = "disaster"
        agency = "mdrrmo"
        severity = 4
    else:
        incident_type = "unknown"
        agency = "mdrrmo"
        severity = 2

    is_emergency = severity >= 3

    return {
        "status": "ok",
        "recommended_agency": agency,
        "severity": severity,
        "incident_type": incident_type,
        "summary": f"Stub classification: {incident_type} incident routed to {agency.upper()}.",
        "suggested_description": text or "Image-only report",
        "agency_confidence": "high",
        "agency_reasoning": "Keyword-based stub routing for emulator testing.",
        "confidence": 85,
        "is_emergency": is_emergency,
    }


if __name__ == "__main__":
    import sys

    port = 8000
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            pass
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="info")
