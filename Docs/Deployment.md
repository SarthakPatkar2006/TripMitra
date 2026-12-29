# Deploy TripMitra with Docker Compose

Install Docker with Compose v2. From the project root, copy
`.env.deploy.example` to `.env.deploy`. Set a long random `JWT_SECRET` and a
`GEOAPIFY_API_KEY` for place discovery, geocoding, road matrix, and routing.
`FOURSQUARE_API_KEY` is optional as a place-discovery fallback. Gmail settings
are optional for trip invitations.

Run:

```powershell
docker compose --env-file .env.deploy up --build -d
docker compose --env-file .env.deploy ps
```

Open `http://localhost:8080`. Nginx serves the frontend and proxies `/api/` to
Express. Express connects to MongoDB and the FastAPI planning engine on the
internal Compose network. MongoDB runs as a single-node replica set for the
itinerary-save transactions. Data persists in the `mongo-data` volume.

For a public deployment, terminate HTTPS at your hosting platform or reverse
proxy and set `PUBLIC_URL` to the exact public origin. Keep `.env.deploy`
private and back up the MongoDB volume. External network access is required
for Geoapify and optional Foursquare requests.
