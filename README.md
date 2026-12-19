# iReport — Multi-Agency Emergency Reporting & Dispatch Platform

A capstone emergency incident reporting, triage, and dispatch system built for **Camarines Norte, Philippines** (covering **MDRRMO**, **BFP**, and **PNP** workflows).

This repository is a **clean, secret-free portfolio snapshot** bringing together the four active components — including **Agent K**, which was previously only local — alongside architecture diagrams and simulation screenshots.

> **Status & Scope:** School capstone project built and iteratively refined with feedback from local emergency-response personnel and capstone advisers. Live credentials, Firebase exports, runtime logs, trained model weights, and local build artifacts are intentionally excluded. All screenshots below use **simulation/demo data**.

---

## Architecture

![Agent K Multimodal AI Advisory and Verification Pipeline](docs/images/agent-k-architecture.png)

### Key Design Decision: Human-in-the-Loop + Deterministic Guardrails

Rather than asking an LLM to assign an arbitrary severity score or auto-dispatch units, **Agent K** splits the pipeline into two clearly bounded layers:

1. **Multimodal extraction & reasoning (advisory only):** A fine-tuned **SigLIP 2 + MLP** visual classifier (7 classes including normal/non-emergency negatives) and **Gemini Vision** extract candidate observations from resident photos/videos, enriched with live **Open-Meteo** weather, **USGS** seismic data, nearby reports, and 7-day reporter history.
2. **Deterministic coordinator & priority rules (`agent_k_core`):** A Python state machine enforces explicit resident confirmation before submission, idempotency keys, fact provenance (resident-confirmed facts override AI candidates), explainable cross-checks (scene lighting vs. local PHT time, weather/seismic consistency, GPS pin mismatch, screen-playback/staged cues), and transparent review labels (**P1: Review Now**, **P2: Verify Quickly**, **P3: Routine Review**, **Needs Details**). Versioned `IncidentAssessment` snapshots persist in Supabase so prior reasoning is never overwritten on re-analysis.

Human dispatchers always retain final authority over agency routing, team assignment, and incident closure.

### End-to-End Data Flow

![iReport Proposed System Data Flow](docs/images/system-data-flow.png)

---

## Components

| Directory | App | Version | Stack | Role |
|---|---|---|---|---|
| [`agent-k/`](agent-k/) | Agent K Backend | `0.1.0` | Python ≥3.11, FastAPI, Pydantic v2, httpx, PyTorch/Transformers/PEFT (optional vision) | Deterministic coordinator state machine, dual-vision + Gemini reasoning pipeline, cross-checks, priority engine, versioned triage persistence |
| [`resident-app/`](resident-app/) | Citizen Mobile App | `1.3.45` | Expo ~54, React Native 0.81, TypeScript, Supabase, Firebase, LiveKit | Guest & signed-in incident reporting, Agent K intake chat, camera/photo/video submission, offline queue, receipt & status tracking |
| [`admin-desktop/`](admin-desktop/) | Agency Dispatch Console | `1.3.90` | Electron 28, React, TypeScript, SQLite (`better-sqlite3`), Supabase, Leaflet, ExcelJS, jsPDF | Offline-first dispatch desk for Chiefs/Desk Officers/Admins: triage advisories, team/engine assignment, backup coordination, Excel/PDF monthly reports |
| [`responder-android/`](responder-android/) | Field Responder App | `1.2.28` | Native Android (Kotlin, SDK 36), Supabase, FCM | Unit assignment alerts, arrival tracking, agency-specific field documentation forms (BFP/MDRRMO/PNP), post-response submission |

---

## Screenshots (Simulation Data)

### Citizen Mobile App (`resident-app/`)
| Agent K Intake Chat | Official Receipt & Tracking |
|---|---|
| ![Citizen Agent K chat](docs/images/citizen-agent-k-chat.png) | ![Citizen report receipt](docs/images/citizen-report-receipt.png) |

### Agency Desktop Console (`admin-desktop/`)
![Admin Incident Overview](docs/images/admin-incident-overview.png)

![Agent K Saved Advisory Panel](docs/images/admin-agent-k-advisory.png)

### Field Responder Android App (`responder-android/`)
| Responder Dashboard | BFP Field Report Form |
|---|---|
| ![Responder dashboard](docs/images/responder-dashboard.png) | ![Responder BFP form](docs/images/responder-bfp-form.png) |

---

## Running Locally (Overview)

Each component manages its own dependencies and environment file. Copy the corresponding `.env.example` (never commit real `.env` files or `google-services.json`).

### 1. Agent K (`agent-k/`)
```bash
cd agent-k
python -m venv .venv
# Windows: .venv\Scripts\activate  |  POSIX: source .venv/bin/activate
pip install -e ".[test]"
pytest
```
Optional vision dependencies (`torch`, `transformers`, `peft`, `pillow`) are installed via `pip install -e ".[vision]"`. Live provider tests are marked `@pytest.mark.live` and skipped by default.

### 2. Citizen Mobile App (`resident-app/`)
```bash
cd resident-app
npm install
cp .env.example .env
npm test
npm start
```
Provide your own `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY`, and `google-services.json` for native Android builds.

### 3. Agency Desktop Console (`admin-desktop/`)
```bash
cd admin-desktop
npm install
cp .env.example .env
npm test
npm run dev:app
```
Use `npm run build` to compile with `electron-vite`.

### 4. Field Responder App (`responder-android/`)
Open `responder-android/` in Android Studio and supply local values via `local.properties` (excluded from Git):
```properties
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key-here
GOOGLE_MAPS_API_KEY=your-google-maps-api-key-here
```

---

## Security & Sanitization Notes

Before creating this snapshot, the following were removed or replaced with placeholders:
- All `.env` files, `google-services*.json`, keystores, `local.properties`, and `.wrangler` account caches.
- A legacy Firebase RTDB export JSON containing test/personal emails and phone numbers.
- A hardcoded Google Maps key in `resident-app/android/app/src/main/AndroidManifest.xml` (replaced with `${GOOGLE_MAPS_API_KEY}`).
- Personal tunnel hostnames (`*.example.com`), Cloudflare tunnel UUID (`<YOUR_TUNNEL_UUID>`), EAS project ID, demo Supabase URL, and local user paths (`<USER_HOME>`).

---

## Original Component History & Team Credit

This capstone evolved iteratively across separate working repositories (`iReport_CamNorte`, `ireport-admin`, `Ireport`, and `ireport_Ai`) with groupmates and agency reviewers contributing feedback, translations, and fixes across mobile, desktop, and responder apps.
