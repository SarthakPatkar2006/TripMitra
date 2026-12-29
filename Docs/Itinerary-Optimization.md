# Selected stop route design

## Product promise

TripMitra suggests places, then the group chooses the stops it wants. The route engine returns one ordered sightseeing route. It does not assign places to days or promise visit times. Members can mark stops visited and re-route the selected stops from a new starting address.

## Route generation

1. Express loads the selected places and checks trip membership.
2. Express uses the saved accommodation address as the route start, or the destination center when there is no accommodation.
3. FastAPI builds a distance and duration matrix. For most destinations it requests Geoapify Route Matrix data. For the fixed Pune demo it uses static approximate estimates from the curated coordinate catalog.
4. Nearest-neighbor creates an initial order from the route start. 2-opt reverses route segments when the matrix says that shortens the route.
5. Express validates that every selected place appears exactly once, then saves one route record and the ordered stops in MongoDB.

## Re-routing

The re-route action accepts a new starting address and keeps the same stops. FastAPI rebuilds the matrix and returns a new order. Express checks that every saved stop appears exactly once before updating the route. A routing failure leaves the saved route unchanged.

## Distance labels

Geoapify distance and duration values are estimates and do not include live traffic. Pune's static estimates are labeled separately and are not road measurements; no road geometry is drawn for those routes.

## Limits

- Nearest-neighbor plus 2-opt is a heuristic and does not guarantee a globally shortest route.
- Up to 40 places can be selected to keep the matrix request within limits.
- Place details and default visit durations depend on source data. Travelers should review suggestions before choosing them.
- Travel from the origin city to the destination is planned separately from the local sightseeing route.
