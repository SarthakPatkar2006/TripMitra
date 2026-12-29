# TripMitra interface flow

## Trip list

- Show loading, retryable error, empty, no-search-results, and trip-card states.
- Cards show the route, dates, duration, and organizer/member role.
- Create a trip opens the trip setup flow.

## Create a trip

Collect origin, destination, dates, trip type, travel pace, travel mode, optional accommodation, group size, and a shared expense limit. The limit is used by expense tracking only; place recommendations and itinerary routing do not estimate venue costs.

## Suggested places

Show place suggestions with name, address, category, search, selection, and a clear selected count. Travelers select the places they want before building one ordered route. When a route already exists, ask for an in-app confirmation before replacing it.

## Trip dashboard

- Overview: route, dates, trip type, members, selected stops, and map.
- Route: one stop order, provider or estimate label, and a map when road geometry is available.
- Route controls: enter a new starting address and re-route the existing stops.
- Stops: members can mark a stop visited. Visited stops leave the active list and can be shown again.
- Members: invite people and review group membership.
- Expenses: record actual shared expenses, compare them with the group limit, and review balances and settlements.
- Destructive actions: delete trip, day, stop, or expense through an in-app confirmation.

## Accuracy labels

Geoapify supplies road-distance estimates and route geometry outside the Pune demo. Pune uses static approximate distances. TripMitra does not show live traffic or promise the globally shortest route. Travelers review place suggestions before choosing them.
