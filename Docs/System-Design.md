# TripMitra system design

```mermaid
flowchart LR
    U[Traveler / trip member] --> UI[React web app]

    subgraph Frontend
        UI --> SETUP[Trip details<br/>destination, dates, expense limit,<br/>trip type, pace]
        UI --> SUGGEST[Review and select<br/>suggested places]
        UI --> ROUTE[One ordered sightseeing route<br/>map and re-route controls]
        UI --> DONE[Visited stop tracking]
        UI --> EXPUI[Shared expenses]
    end

    UI <-->|JWT-authenticated REST| API

    subgraph Express[Node.js / Express API]
        API[API routes and controllers]
        AUTH[JWT and trip-membership checks]
        TRIP[Trip, suggestion and itinerary services]
        LEDGER[Expense ledger and settlement]
        GEOCODE[Starting-address geocoding]
        API --> AUTH
        API --> TRIP
        API --> LEDGER
        TRIP --> GEOCODE
    end

    AUTH <--> DB[(MongoDB)]
    TRIP <--> DB
    LEDGER <--> DB

    TRIP -->|selected places and trip constraints| ENGINE

    subgraph FastAPI[Python / FastAPI planning engine]
        ENGINE[Planning API]
        ORDER[Nearest-neighbor<br/>then 2-opt over selected stops]
        RESCHEDULE[Re-order the same stops<br/>from a new start]
        ENGINE --> ORDER
        ENGINE --> RESCHEDULE
    end

    TRIP -->|Geoapify Places search| PLACES[Geoapify Places API]
    GEOCODE --> GEOCODING[Geoapify Geocoding API]
    MATRIX{Distance matrix}
    ORDER --> MATRIX
    RESCHEDULE --> MATRIX
    MATRIX -->|Available| ROAD[Geoapify road matrix]
    MATRIX -->|Unavailable| FALLBACK[TripMitra Haversine estimate]
    MATRIX -->|Pune demo| PUNE[Static Pune estimates]
    ROAD --> ORDERING[Nearest-neighbor + 2-opt]
    FALLBACK --> ORDERING
    PUNE --> ORDERING
    ORDERING --> ROUTING[Geoapify Routing API<br/>geometry when available]
    ROUTING -->|road geometry| ENGINE

    ENGINE -->|ordered stops, metrics, geometry| TRIP
    DB -->|saved trip data| UI
```

## Request sequence

1. Create Trip stores the trip's dates and preferences. The recommendation page requests candidate places and shows them before itinerary generation.
2. The member selects places. Express verifies access and calls FastAPI to build one ordered route.
3. FastAPI reads a distance matrix and applies nearest-neighbor plus 2-opt. Express validates that every selected place is returned once and saves one route record with ordered stop documents.
4. To re-route, the member enters a new starting address. Express sends the same saved places to FastAPI, validates that every place is returned once, and updates the route.
5. Expense requests use a separate Express ledger and MongoDB records; they do not call the route engine.

The Pune demo uses a fixed place catalog and static approximate distance matrix. Other destinations use Geoapify road-matrix data when available; if that matrix is unavailable, the local route engine can order coordinate-backed stops using a clearly labeled straight-line estimate. The UI does not present these fallback estimates as road distance. TripMitra uses its own nearest-neighbor + 2-opt ordering and does not currently call Geoapify Route Planner API. There is no Gemini or copilot in this design. Geoapify travel durations are estimates and do not include live traffic.
