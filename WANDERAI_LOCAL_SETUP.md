# WanderAI — local setup on this PC

Location: `C:\Users\chand\OneDrive\Desktop\Travel_Agent`
Status: **running** (Docker Compose, full stack + local Ollama AI)

## Open the app

- App (through Nginx): **http://localhost**
- **Travel Copilot (new professional workspace): http://localhost/copilot**
- API directly: http://localhost:5000
- Health: http://localhost/api/v1/health (ready check: `/api/v1/health/ready`)

Create a new account at http://localhost/register — email verification is automatic in local dev mode.

A test account was also created during verification:

- Email: `localdemo1798360488@wanderai.local`
- Password: `WanderAI123`

## Travel Copilot (new)

Open **http://localhost/copilot** and log in. The workspace has four sections in the left sidebar:

1. **Plan trip** — a ReAct-style agent. Type a destination; it geocodes the real place, immediately loads live
   weather + real restaurants/attractions on a Leaflet map, then asks `days → budget → travelers → interests`.
   It then routes from your live location (if shared) and asks the local `llama3.2:3b` model to write a grounded
   day-by-day plan. The plan is saved as a trip/itinerary. Buttons: **Play trip route** (animated numbered
   multi-stop tour through top attractions), **Replay route animation**, **Open group checklist**, **Read aloud**.
2. **Compare places** — search and add up to 4 destinations; compares live weather comfort, restaurant &
   attraction counts, drive time/traffic estimate and produces a heuristic match score. “Plan this trip” seeds
   the agent with that destination.
3. **Journeys** — enter a source and destination (or use live location); returns **Train, Bus/coach, Flight, Car**
   options. Train/bus use **real Transitous/GTFS timetables where coverage exists**; flights use real nearest
   airports from OpenStreetMap (e.g. BER→MUC); car is a real OSRM road route. Each option has source badges,
   CO₂ estimate, search links (Google Flights, Google Maps transit, RedBus, IRCTC, Trainline, Rome2Rio), and
   clicking an option animates a moving dot along its route on the map.
4. **Group checklist** — shared packing/planning checklist. Get a secret share link; friends open it in any
   browser (no login needed), enter their name, tick items and add custom items. Changes poll and sync every
   ~4 seconds. “Share to WhatsApp group” opens WhatsApp’s share screen with the link/message prefilled.
   The checklist is also created automatically when the agent finishes a plan.

**Voice + live location:** browser speech recognition for mic input and speech synthesis for read-aloud are
enabled (Chrome/Edge; allow microphone/location permission). “Read aloud” reads the generated plan. Live
location uses browser geolocation and reverse geocoding through OpenStreetMap.

**Important data limits:** no API keys are used for these real-world sources.

- Traffic is an **estimate** from route speed + time of day, not live congestion.
- Transitous public-transit coverage varies by region (excellent for many European routes; some regions such
  as the Delhi–Agra test returned no itineraries). When no timetable exists the train/bus card is clearly marked
  **ESTIMATE** and falls back to a distance/road-time estimate.
- Flight durations are estimates from real airports; fares, schedules and seat availability are not included.
- Search links open official/third-party sites for actual prices, timetables and booking.
- A WhatsApp bot cannot post into arbitrary groups; the app opens WhatsApp’s share picker. A `localhost` share
  link works on this PC only — deploy to a public URL for friends on other phones/networks.

Data sources: OpenStreetMap/Nominatim & Photon (places), Overpass (restaurants, attractions, airports),
Open-Meteo (weather), OSRM (routes), Transitous/MOTIS + open GTFS (transit), Leaflet + OSM tiles (map),
local Ollama `llama3.2:3b` (writing plans).

## Services

| Service | Address |
|---|---|
| WanderAI app via Nginx | http://localhost |
| Flask API | http://localhost:5000 |
| Flower (Celery monitor) | http://localhost:5555 |
| Grafana | http://localhost:3000 |
| Prometheus | http://localhost:9090 |
| Qdrant | http://localhost:6333 |
| Ollama | http://localhost:11434 |
| PostgreSQL | localhost:5432 (wanderai / wanderai / wanderai) |
| Redis | localhost:6379 |

## AI

- Provider: local Ollama in Docker (no API key needed)
- Model: **`llama3.2:3b`** (upgraded; about 2 GB) — `llama3.2:1b` remains installed as a smaller/faster option
- Config lives in `Travel_Agent\.env`:
  - `AI_PROVIDER=ollama`
  - `AI_BASE_URL=http://ollama:11434/v1`
  - `AI_PRIMARY_MODEL=llama3.2:3b`
  - `RAG_ENABLED=false` (optional embedding/RAG stack is installed but disabled for speed)

To use another local model later:

```powershell
cd C:\Users\chand\OneDrive\Desktop\Travel_Agent
docker compose exec ollama ollama pull <model-name>
# then set AI_PRIMARY_MODEL=<model-name> in .env and:
docker compose up -d api worker beat flower
```

To switch to a cloud OpenAI-compatible provider later: set `AI_PROVIDER=openai_compatible`,
`AI_BASE_URL=<provider base URL>`, `AI_API_KEY=<key>` and `AI_PRIMARY_MODEL=<model>` in `.env`.

## Daily commands (PowerShell)

Make sure Docker Desktop is running first.

```powershell
cd C:\Users\chand\OneDrive\Desktop\Travel_Agent

docker compose up -d        # start/update the stack
docker compose ps           # status
docker compose logs -f api  # API logs
docker compose down         # stop (keeps data volumes)
docker compose up -d        # start again
```

If the browser shows 502 after manually restarting containers, run `docker compose restart nginx`
so Nginx resolves the new API container address.

## What was fixed in this Desktop copy

The upstream project was not runnable end-to-end as-is. Changes made locally (uncommitted):

- moved `alembic.ini` into `migrations/` so `flask db upgrade` works; migration `0001` now creates all tables;
- added `values_callable` to SQLAlchemy enum columns so Postgres enum labels match the migration;
- loaded `.env` in `app.py`/`wsgi.py`;
- pinned the Docker Postgres URL to `postgresql+psycopg2://`;
- added a pluggable AI client (Ollama/OpenAI-compatible `/chat/completions`), default local Ollama;
- added a Compose `ollama` service and downloaded `llama3.2:1b` then upgraded to `llama3.2:3b`;
- fixed Celery eager handling, added `celery_worker.py` with Flask app context, and upgraded redis-py for Kombu;
- auto-verify accounts in development (`AUTO_VERIFY_EMAIL=true`) so no SMTP is needed;
- new login/register/trips templates; shared JWT API helper (`static/js/api.js`);
- rewired chat, budget, itinerary, dashboard, profile pages to the `/api/v1` endpoints;
- sanitised markdown HTML, increased Nginx read timeout to 600s, disabled invalid healthchecks on Celery services;
- updated visible branding from IBM watsonx to local Ollama AI;
- generated `.env` with random Flask/JWT/Grafana secrets; `.env` was removed from Git tracking.
- **Travel Copilot upgrade**:
  - new React + Vite workspace at `/copilot` (built to `static/copilot/`), professional sidebar layout,
    animated route/dot map, trip tour with numbered stops, responsive cards;
  - new backend blueprints/services: `wanderai/routes/copilot.py`, `wanderai/services/travel_tools.py`,
    `wanderai/services/copilot_agent.py`, `wanderai/services/checklist_service.py`;
  - migration `0002` + `wanderai/models/copilot.py`: shared group checklists (share token, members, items);
  - real keyless tools: geocode/reverse, Open-Meteo weather, Overpass places & airports, OSRM routes,
    multi-stop tours, Transitous train/bus timetables, flight/car/bus estimates, destination comparison;
  - security header updated to allow geolocation/microphone for same-origin app: `geolocation=(self), microphone=(self)`;
  - Nginx API rate limit raised for interactive use (300 r/m, burst 100) and proxy timeouts increased to 600s;
  - favicon and accessibility labels added; markdown output sanitised with DOMPurify.

These changes exist only in the Desktop working copy (not committed, not pushed). Do not run
`git reset --hard` there or the fixes will be lost. `.env` contains local secrets — do not commit it.

## Verified live

- All pages return 200 through Nginx: `/`, `/login`, `/register`, `/chat`, `/dashboard`, `/itinerary`, `/budget`, `/profile`, `/trips`.
- `/api/v1/health` and `/api/v1/health/ready` return 200.
- Register → login (auto-verified) → create conversation → real Ollama chat reply: **works** (~19s for a short reply).
- Budget planner: works (~59s).
- Itinerary planner: works (~94s for a 3-day Kyoto plan, 4,192 chars) and appears in `/api/v1/trips/<id>` for the dashboard.
- Weather advice: works (~57s).
- Profile details + preferences save/load: works.
- Celery worker connected to Redis; beat + Flower running.
- **Travel Copilot API tests (live):** geocode 2.1s · weather 0.8s · real places 0.8s (93 restaurants + 22 attractions
  in Kyoto) · OSRM route 1.0s · Kyoto vs Paris comparison 15.4s; `llama3.2:3b` full 5-turn agent plan
  (3,292 chars) in ~158s; checklist join/tick/edit/add/delete persisting correctly.
- **Real-world journey tests:** Berlin→Munich returned real Transitous train itinerary (U5 → ICE 1007 → S5,
  ~4h 33m; real timetable), flight BER→MUC with real airports, bus/car options; Delhi→Agra returned
  clearly-labelled estimates when no timetable coverage existed. 4-stop Kyoto tour: 14.3 km, 3 legs, real
  OSRM polyline.
- **Full headless-browser UI test passed:** redirect to login → login → live location “Osaka” → destination
  Kyoto → weather 1°C + 93 restaurants/22 attractions + map tiles → slot questions → 3B plan (3,565 chars) →
  animated 4-stop tour (stop banner advanced 1/4→2/4) → checklist open/share → Compare results (Osaka 62,
  Kyoto 61) → Journeys (Train real timetable, Bus/Flight/Car; flight BER→MUC) → guest opened shared checklist,
  joined “UI Friend”, ticked an item and the owner saw it sync. Zero page errors from React; one harmless
  favicon 404 was fixed by adding a favicon.
- **Voice controls:** microphone click enters “Listening… speak now” with `is-listening` state; speaker toggle
  switches to “Voice on” and `speechSynthesis.speaking === true`.

Note: these are CPU-only local-model timings; replies are much slower than cloud APIs. Keep the PC awake
while a generation is running. Use `docker compose logs -f api` if a request takes longer than expected.

## Useful files changed

- `docker-compose.yml` (Ollama service + env + worker command)
- `Dockerfile` (CPU torch + redis-py upgrade)
- `requirements.txt`
- `migrations/alembic.ini`
- `celery_worker.py`
- `wanderai/ai/client.py`, `wanderai/config/base.py`, `wanderai/services/auth_service.py`
- `templates/auth/login.html`, `templates/auth/register.html`, `static/js/api.js`
- `templates/{chat,budget,itinerary,profile,base,index}.html`, `static/js/{chat,dashboard,main}.js`
- `wanderai/routes/copilot.py`, `wanderai/services/{travel_tools,copilot_agent,checklist_service}.py`,
  `wanderai/models/copilot.py`, `migrations/versions/0002_copilot_checklists.py`
- `frontend/src/{App.jsx,styles.css,components/*,lib/*}`, built bundle in `static/copilot/`
- `wanderai/middleware/security_headers.py` (geolocation/microphone policy), `nginx/nginx.conf`

## Premium UI redesign (final pass)

- Unified the original Jinja pages with the React Copilot under one dark SaaS design system: Inter typography,
  shared color/spacing/radius tokens, a responsive sidebar workspace shell, consistent buttons, inputs, cards,
  badges, focus rings and light/dark tokens for the classic pages.
- Added `static/css/premium.css` and `static/js/premium.js`; rebuilt `templates/base.html` with accessible
  mobile navigation (drawer, overlay, Escape to close) and a consistent account/theme area.
- Restyled landing, login/register, AI Chat, Dashboard, Itinerary, Budget, Profile and My Trips pages without
  removing functionality or changing API contracts.
- Refined the React workspace: calmer solid surfaces instead of heavy glass/glow, Inter type, larger readable
  captions, keyboard focus-visible states, confirmation before deleting checklist items, helpful empty states
  for Compare and Journeys, and shorter mobile input copy.
- Verified in a real headless Edge browser at **375, 430, 768, 1024, 1440 and 1920 px**: every app page has no
  horizontal overflow and no console errors. Tested the mobile drawer (open/visible/Escape-close), theme toggle
  (dark→light), Compare quick-search (geocoded Kyoto and added it) and the full Copilot flow after redesign.
- UI screenshot audit: `ui-audit-v2/` in the workspace (desktop/mobile after the redesign) and `ui-audit/` (before).
- Final visual theme: **strict monochrome** — black, white and neutral grays only. Applied through grayscale
  design tokens in both `frontend/src/styles.css` and `static/css/premium.css`, plus a grayscale filter so map
  tiles, photos, emoji and every hard-coded accent are neutral too. Verified in Edge (grayscale(1), no overflow,
  mobile drawer works, zero console errors).
