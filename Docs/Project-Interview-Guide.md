# TripMitra interview walkthrough

## One-minute summary

TripMitra is a collaborative trip and route planner. The group reviews place suggestions, selects the stops it wants, and gets one ordered sightseeing route. The route service uses nearest-neighbor for an initial order and 2-opt to improve it against a distance matrix. Members can mark stops visited and re-route the remaining stops from a new starting address. Shared expenses use a separate ledger and settlement flow.

## Explain the flow

1. React collects the trip origin, destination, dates, trip style, pace, travel mode, accommodation, group size, and shared expense limit. The expense limit is only used by the expense tracker.
2. Express verifies trip access and returns place suggestions. Most destinations use Geoapify Places, with Foursquare as an optional fallback. Pune uses a fixed demo catalog.
3. The traveler selects places. Express sends those places and the route start to FastAPI.
4. FastAPI builds a distance matrix and orders every selected stop. Most destinations use Geoapify road data. The Pune demo uses labeled static approximate distances so the demo does not depend on an unreachable matrix cell.
5. Express checks that every selected stop appears once and saves one route record plus its ordered stop records in MongoDB.
6. A member may mark a stop visited or enter a new starting address to re-route the existing stops.

## Algorithm explanation

Each selected place is a graph node. Matrix edges represent distance and estimated travel duration. Nearest-neighbor repeatedly takes a nearby unvisited stop to create an initial tour. 2-opt reverses route segments when the distance matrix says that makes the tour shorter. This is a practical heuristic, not a proof of the globally shortest route.

The route contains every selected place and does not split them across trip days. The app does not generate arrival schedules or claim live traffic. Geoapify values are road estimates. Pune's fallback values are static approximations and are labeled as such.

## Demo sequence

1. Create a Mumbai → Pune trip and choose **Mix of everything** to see the fixed Pune catalog.
2. Select a small set of nearby places and build one ordered route.
3. Check the route start, stop order, distance labels, and map markers.
4. Mark a stop visited, then re-route the remaining stops from a new starting address.
5. Invite a member, add a shared expense, and show the settlement summary.

## Be honest about limitations

- Nearest-neighbor plus 2-opt is a heuristic, not a global-optimum guarantee.
- Geoapify durations exclude live traffic.
- Pune demo distances are static approximate estimates, not road distances; the demo does not show road geometry.
- Place details can be incomplete or stale, so travelers should review suggestions.
- Intercity travel is separate from local sightseeing.
