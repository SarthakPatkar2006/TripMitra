import asyncio
import unittest
from unittest.mock import AsyncMock, patch
import httpx

import advanced_planner as advanced
import main
from test_geographic_planning import request, plan


class AdvancedPlannerTests(unittest.TestCase):
    def test_matrix_units_and_indices(self):
        block = {"sources_to_targets": [[
            {"source_index": 0, "target_index": 1, "distance": 1200, "time": 180},
            {"source_index": 0, "target_index": 0, "distance": 0, "time": 0},
        ]]}
        self.assertEqual(advanced.parse_geoapify_block(block, 1, 2)[0, 1], (1.2, 3))

    def test_unreachable_matrix_rejected(self):
        with self.assertRaises(ValueError):
            advanced.parse_geoapify_block({"sources_to_targets": [[{"distance": None, "time": None}]]}, 1, 1)

    def test_matrix_size_limit(self):
        result, reason = asyncio.run(advanced.geoapify_matrix([(0, 0)] * 4, "test", max_cells=9))
        self.assertIsNone(result)
        self.assertEqual(reason, "matrix_size_limit")

    def test_geoapify_chunked_matrix(self):
        calls = []
        def respond(request):
            import json
            body = json.loads(request.content)
            calls.append((len(body["sources"]), len(body["targets"])))
            return httpx.Response(200, json={"sources_to_targets": [
                [{"source_index": i, "target_index": j, "distance": 1000, "time": 120}
                 for j in range(len(body["targets"]))]
                for i in range(len(body["sources"]))
            ]})
        client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        with patch.object(advanced.httpx, "AsyncClient", return_value=client):
            result, status = asyncio.run(advanced.geoapify_matrix(
                [(float(i), 0.0) for i in range(26)], "test-key"))
        self.assertEqual(status, "live")
        self.assertEqual(calls, [(25, 26), (1, 26)])
        self.assertEqual(result[0][25][25], 1)
        self.assertEqual(result[1][25][25], 2)

    def test_geoapify_route_planner_maps_jobs_to_day_routes(self):
        payloads = []
        def respond(request):
            import json
            payloads.append(json.loads(request.content))
            return httpx.Response(200, json={
                "properties": {"issues": {"unassigned_jobs": []}},
                "features": [
                    {"properties": {"agent_index": 0, "actions": [
                        {"type": "start"}, {"type": "pickup", "job_index": 1},
                        {"type": "pickup", "job_index": 0},
                    ]}},
                    {"properties": {"agent_index": 1, "actions": [
                        {"type": "pickup", "job_index": 2},
                    ]}},
                ],
            })
        transport = httpx.MockTransport(respond)
        real_client = httpx.AsyncClient
        places = [main.Attraction(name=f"P{i}", latitude=18 + i / 100, longitude=73,
                                  estimated_duration=60) for i in range(3)]
        places[1].opening_time, places[1].closing_time = "10:00", "17:00"
        with patch.object(advanced.httpx, "AsyncClient",
                          side_effect=lambda **kwargs: real_client(transport=transport, **kwargs)):
            routes, status = asyncio.run(advanced.geoapify_route_plan(
                places,
                "test-key", 2, "drive", (73.9, 18.5), 480,
            ))
        self.assertEqual(status, "live")
        self.assertEqual(routes, [[1, 0], [2]])
        self.assertEqual(payloads[0]["agents"][0]["start_location"], [73.9, 18.5])
        self.assertEqual(payloads[0]["type"], "short")
        self.assertEqual(payloads[0]["jobs"][1]["duration"], 3600)
        self.assertEqual(payloads[0]["jobs"][1]["time_windows"], [[3600, 25200]])

    def test_geoapify_route_planner_falls_back_on_unassigned_job(self):
        transport = httpx.MockTransport(lambda request: httpx.Response(200, json={
            "properties": {"issues": {"unassigned_jobs": [0]}}, "features": [],
        }))
        real_client = httpx.AsyncClient
        with patch.object(advanced.httpx, "AsyncClient",
                          side_effect=lambda **kwargs: real_client(transport=transport, **kwargs)):
            routes, status = asyncio.run(advanced.geoapify_route_plan(
                [main.Attraction(name="P", latitude=18.5, longitude=73.8)],
                "test-key", 1, "drive", (73.8, 18.5), 480,
            ))
        self.assertIsNone(routes)
        self.assertEqual(status, "unassigned_jobs")

    def test_generate_plan_reports_route_planner_provider(self):
        payload = request([("A", 18.55, 73.80), ("B", 18.56, 73.81)], days=1)
        matrix = [[0.0, 1.0, 1.5], [1.0, 0.0, 0.7], [1.5, 0.7, 0.0]]
        times = [[value * 2 for value in row] for row in matrix]
        with patch.dict("os.environ", {
            "GEOAPIFY_API_KEY": "test-key", "GEOAPIFY_ROUTE_PLANNER_ENABLED": "true",
        }), patch.object(main, "build_travel_matrix", new=AsyncMock(return_value=(
            matrix, times, {"provider": "geoapify", "status": "live", "fallbackUsed": False}
        ))), patch.object(main, "geoapify_route_plan", new=AsyncMock(return_value=([[1, 0]], "live"))):
            result = asyncio.run(main.generate_plan(payload))
        self.assertEqual(result["optimization"]["planner"]["provider"], "geoapify_routeplanner")
        self.assertEqual(result["optimization"]["planner"]["status"], "live")
        self.assertEqual(result["tripSummary"]["scheduledPlaces"], 2)

    def test_joint_search_can_move_between_days(self):
        def evaluate(day, route):
            mismatch = sum(1 for i in route if (i < 2) != (day == 0))
            # Time and wait favor the wrong grouping; road distance must win.
            return len(route), 0, mismatch * 10, 1000, 999
        result, stats = advanced.improve_across_days([[0, 2], [1, 3]], evaluate)
        self.assertEqual([set(x) for x in result], [{0, 1}, {2, 3}])
        self.assertGreater(stats["evaluations"], 0)

    def test_joint_search_fills_each_feasible_requested_day(self):
        def evaluate(day, route):
            return len(route), 0, float(len(route)), 0, 0
        result, stats = advanced.improve_across_days(
            [[0, 1, 2, 3], [4, 5, 6, 7], []], evaluate,
        )
        self.assertTrue(all(result))
        self.assertEqual(stats["scheduledDays"], 3)
        self.assertEqual(stats["requiredDays"], 3)

    def test_hotel_anchor_and_budget_warning(self):
        payload = request([("A", 18.55, 73.80), ("B", 18.56, 73.81)], days=1)
        payload.hotel_latitude, payload.hotel_longitude = 18.54, 73.79
        payload.preferences.max_budget = 100
        payload.traveler_count = 2
        for place in payload.attractions:
            place.average_cost = 60
        result = plan(payload)
        self.assertTrue(result["tripSummary"]["hotelAnchored"])
        self.assertTrue(result["tripSummary"]["budgetWarning"])
        self.assertEqual(result["tripSummary"]["estimatedSelectedCost"], 240)
        self.assertEqual(result["days"][0]["metrics"]["startStrategy"], "hotel")
        self.assertGreater(result["days"][0]["metrics"]["distanceKm"], 0)

    def test_weekday_closure_moves_place_to_open_day(self):
        payload = request([("A", 18.55, 73.80)], days=2)
        payload.trip_start_date = __import__("datetime").date(2026, 12, 28)  # Monday
        payload.attractions[0].opening_hours_by_weekday = {0: [], 1: [["10:00", "17:00"]]}
        result = plan(payload)
        self.assertEqual(result["days"][0]["route"], [])
        self.assertEqual(result["days"][1]["route"][0]["name"], "A")
        self.assertEqual(result["days"][1]["route"][0]["startTime"], "10:00")

    def test_pune_regression_keeps_nearby_core_and_parvati_places_together(self):
        places = [
            ("Shaniwar Wada", 18.5195, 73.8553),
            ("Raja Dinkar Kelkar Museum", 18.5091, 73.8520),
            ("Sarasbaug", 18.5018, 73.8550),
            ("Parvati Museum", 18.4951, 73.8520),
            ("Parvati Hill", 18.4955, 73.8517),
            ("Lal Mahal", 18.5191, 73.8560),
            ("Pataleshwar", 18.5265, 73.8507),
            ("Takshashila", 18.5480, 73.8250),
            ("Aga Khan Palace", 18.5524, 73.9015),
        ]
        payload = main.TripRequest(
            preferences=main.UserPreferences(),
            attractions=[main.Attraction(name=n, latitude=lat, longitude=lon, estimated_duration=60)
                         for n, lat, lon in places],
            start_latitude=18.532, start_longitude=73.875,
            hotel_latitude=18.532, hotel_longitude=73.875,
            total_days=3, daily_time_limit=480,
        )
        result = plan(payload)
        groups = [{p["name"] for p in day["route"]} for day in result["days"]]
        self.assertTrue(any({"Shaniwar Wada", "Lal Mahal"} <= group for group in groups))
        self.assertTrue(any({"Parvati Hill", "Parvati Museum", "Sarasbaug"} <= group for group in groups))
        self.assertEqual(result["tripSummary"]["scheduledPlaces"], len(places))
        self.assertEqual(result["optimization"]["quality"]["matrixProvider"], "haversine")
        self.assertTrue(all("longLegs" in day["metrics"] for day in result["days"]))

    def test_delhi_regression_keeps_old_delhi_together(self):
        places = [
            ("Red Fort", 28.6562, 77.2410),
            ("Jama Masjid", 28.6507, 77.2334),
            ("Chandni Chowk", 28.6506, 77.2303),
            ("India Gate", 28.6129, 77.2295),
            ("Jantar Mantar", 28.6271, 77.2166),
            ("Humayun's Tomb", 28.5933, 77.2507),
            ("Sunder Nursery", 28.5922, 77.2480),
        ]
        payload = main.TripRequest(
            preferences=main.UserPreferences(),
            attractions=[main.Attraction(name=n, latitude=lat, longitude=lon, estimated_duration=60)
                         for n, lat, lon in places],
            start_latitude=28.632, start_longitude=77.218,
            hotel_latitude=28.632, hotel_longitude=77.218,
            total_days=3, daily_time_limit=480,
        )
        result = plan(payload)
        groups = [{p["name"] for p in day["route"]} for day in result["days"]]
        self.assertTrue(any({"Red Fort", "Jama Masjid", "Chandni Chowk"} <= group for group in groups))
        self.assertTrue(any({"Humayun's Tomb", "Sunder Nursery"} <= group for group in groups))
        self.assertEqual(result["tripSummary"]["scheduledPlaces"], len(places))


if __name__ == "__main__":
    unittest.main()

