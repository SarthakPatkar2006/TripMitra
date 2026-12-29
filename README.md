# TripMitra

**Plan a shared trip, choose the places, and get one ordered sightseeing route.**

TripMitra is a collaborative travel planning app built with React, Express, MongoDB, and FastAPI. Travelers review place suggestions, choose the stops they care about, and let TripMitra order those stops from a selected starting point. The group can track visited places, share trip expenses, and review suggested settlements.

> TripMitra orders the places the group selected. It does not claim to know which attractions are best for every traveler, generate a timed schedule, or guarantee the globally shortest route.

## Screenshots

![TripMitra landing page](screenshots/landing-page.png)

![TripMitra ordered route](screenshots/route-planner.png)

![TripMitra group expenses](screenshots/expenses.png)


## What it does

### Create a trip and discover places

- Set an origin, destination, travel dates, trip type, pace, travel mode, and optional accommodation address.
- Set a shared expense limit for tracking actual trip spending. Attraction prices are not used to generate the route.
- Review recommendations before choosing stops. For most destinations, place discovery uses Geoapify with Foursquare as an optional fallback. Pune uses a fixed curated catalog at `Backend/data/pune_places.json` for a repeatable demo.
- Each selected place carries its coordinates into route generation. If a selected result has no valid coordinates, TripMitra asks the user to select a mapped result rather than guessing its location.

### Build and update a route

- Choose up to 40 places and build one ordered sightseeing route.
- For regular destinations, Geoapify's route matrix supplies road-distance and travel-time estimates. TripMitra's own Python implementation orders the stops with nearest-neighbor construction followed by 2-opt local search.
- If the road matrix is unavailable, the local optimizer can still order coordinate-backed stops using a clearly labeled straight-line estimate. Pune uses its fixed demo estimate matrix. Neither fallback is presented as verified road distance.
- Geoapify routing can provide route geometry for the map. Travel times are estimates and do not include live traffic.
- Re-route the same stops from a new starting address. Mark stops visited and review them again from the visited control.
- The current route product does not assign stops to days or promise visit times. The initial trip from origin to destination is separate from local sightseeing.

### Plan with a group and track expenses

- Invite trip members by email and give accepted members access to shared trip details.
- Add actual expenses with a payer and equal, exact, or shares-based participant splits.
- Review group totals, each member's net balance, and suggested transfers calculated by the settlement algorithm.
- The Settlements tab shows the group-wide suggested transfers. A separate Account tab gives each signed-in member their own lists of who to pay and who will pay them, with the suggested amounts.
- Track spending against the trip's shared expense limit. The expense ledger does not estimate attraction costs.

## System design

```mermaid
flowchart LR
    PERSON[Traveler or trip member] --> WEB[React + Vite web app]
    WEB -->|JWT-authenticated REST| API[Express API]

    subgraph Client features
      WEB --> DISCOVERY[Review and select places]
      WEB --> ROUTEVIEW[Ordered route, map, visited stops]
      WEB --> EXPENSEVIEW[Shared expenses and settlements]
    end

    subgraph Express backend
      API --> AUTH[JWT authentication and trip membership checks]
      AUTH --> TRIPS[Trip and itinerary controllers]
      AUTH --> LEDGER[Expense ledger and settlement services]
      TRIPS --> DB[(MongoDB)]
      LEDGER --> DB
    end

    TRIPS -->|Search places| PLACES[Geoapify Places]
    PLACES -. optional empty-result fallback .-> FSQ[Foursquare]
    TRIPS -->|Pune demo suggestions| CATALOG[(Curated Pune JSON catalog)]
    TRIPS -->|Resolve trip or reroute start address| GEOCODE[Geoapify Geocoding]

    TRIPS -->|Selected place coordinates and start point| ENGINE[FastAPI route engine]
    subgraph Route optimization
      ENGINE --> MATRIX{Distance matrix}
      MATRIX -->|Available| ROAD[Geoapify road matrix]
      MATRIX -->|Unavailable| LOCAL[TripMitra Haversine estimate]
      MATRIX -->|Pune demo| PUNE[Static Pune demo estimates]
      ROAD --> NN[Nearest-neighbor route construction]
      LOCAL --> NN
      PUNE --> NN
      NN --> OPT[2-opt local search]
    end
    OPT -->|Ordered stops and metrics| TRIPS
    OPT -->|Road geometry when available| ROUTER[Geoapify Routing]
    ROUTER --> ENGINE
    DB -->|Saved trip, route, stops, expenses| API
    API --> WEB
```

### Route request lifecycle

1. The browser sends the chosen place records, including coordinates, to the authenticated Express API.
2. Express checks that the caller can access the trip and validates every selected coordinate. It does not geocode each attraction again.
3. Express calls the FastAPI engine with the start point and selected stops. The engine obtains the available distance matrix, builds an initial nearest-neighbor order, and improves it with 2-opt.
4. Express checks that every selected stop was returned exactly once, then saves the ordered route and stop coordinates to MongoDB.
5. Re-routing sends the saved stops with a new start point through the same ordering flow. Expense requests use a separate ledger and do not call the route engine.

**Provider clarity:** TripMitra uses Geoapify's matrix and routing services with its own nearest-neighbor + 2-opt ordering. It does not currently call Geoapify's Route Planner API. Route ordering is heuristic; it does not guarantee a global optimum.

More detail: [System design](Docs/System-Design.md) · [Route optimization](Docs/Itinerary-Optimization.md) · [Deployment](Docs/Deployment.md) · [Project interview guide](Docs/Project-Interview-Guide.md)

## Technology

| Area | Technologies |
| --- | --- |
| Web app | React, Vite, React Router, Leaflet / React Leaflet |
| API | Node.js, Express, JWT, Mongoose |
| Planning engine | Python, FastAPI, nearest neighbor, 2-opt |
| Database | MongoDB replica set (transactions are used when saving a route) |
| Location services | Geoapify Places, Geocoding, Routing Matrix, and Routing; optional Foursquare place fallback |
| Group expenses | MongoDB-backed expense ledger, split validation, and debt settlement |

## Run locally

### Requirements

- Node.js and npm
- Python 3.10 or newer
- MongoDB running as a replica set (route save uses a MongoDB transaction)
- A Geoapify API key for live non-Pune discovery, geocoding, and road routing. `FOURSQUARE_API_KEY` is optional.

### 1. Configure the backend

Create `Backend/.env` from `Backend/.env.example` and set at least:

```env
PORT=5000
MONGO_URL=mongodb://localhost:27017/tripmitra?replicaSet=rs0
JWT_SECRET=replace-with-a-long-random-secret
CLIENT_URL=http://localhost:5173
GEOAPIFY_API_KEY=your_geoapify_key
```

Email and Foursquare credentials are optional. Keep `.env` out of Git.

### 2. Start MongoDB

Use a MongoDB replica set. The included Docker Compose setup starts a single-node replica set if you prefer not to configure MongoDB separately.

### 3. Start the API, route engine, and frontend

Open three terminals from the repository root:

```powershell
cd Backend
npm install
npm run dev
```

```powershell
cd Backend/trip_engine
python -m pip install -r requirements.txt
python -m uvicorn main:app --reload --port 8000
```

```powershell
cd Frontend
npm install
npm run dev
```

The Express API listens on `http://localhost:5000`, the route engine on `http://localhost:8000`, and Vite prints the frontend URL (usually `http://localhost:5173`). Set `OPTIMIZER_URL` in `Backend/.env` if FastAPI runs at another address.

### Run with Docker Compose

From the repository root, copy `.env.deploy.example` to `.env.deploy`, set a long random `JWT_SECRET`, and add API keys if you want live integrations. Then run:

```powershell
docker compose --env-file .env.deploy up --build -d
```

Open `http://localhost:8080`. See [Deployment](Docs/Deployment.md) for more details.

## Manual verification

1. Create a trip and open its place recommendations.
2. Select a few places, build the route, and confirm all selected stops appear once.
3. Check the displayed route source: Geoapify road estimate, Pune demo estimate, or straight-line fallback estimate.
4. Mark a stop visited, review it from the visited control, and re-route from a new starting address.
5. Invite a second account, accept the invite, and confirm the member can access the trip and expenses.
6. Add an expense with a split and confirm the group totals and suggested settlements update.

## Known limits

- Place discovery quality depends on the provider and the chosen destination. Users choose which results to include.
- Geoapify road durations do not include live traffic; venue opening hours are not enforced by the route-only flow.
- Nearest-neighbor + 2-opt is a practical heuristic, not a proof of the shortest possible route.
- Pune uses curated demo places and static approximate distances. A generic provider outage may use straight-line estimates. The UI identifies these cases.
- The project does not use Gemini or claim AI-generated recommendations.
