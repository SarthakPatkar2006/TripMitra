import asyncio
import os
import unittest

os.environ["ROAD_MATRIX_ENABLED"] = "false"
os.environ["GEOAPIFY_API_KEY"] = ""
import main


def request(points, days=3, **kwargs):
    return main.TripRequest(
        preferences=main.UserPreferences(),
        attractions=[main.Attraction(name=name, latitude=lat, longitude=lon)
                     for name, lat, lon in points],
        start_latitude=18.55, start_longitude=73.80, total_days=days,
        **kwargs,
    )


def plan(payload):
    return asyncio.run(main.generate_plan(payload))


def routes(result):
    return [[stop["name"] for stop in day["route"]] for day in result["days"]]


class GeographicPlanningTests(unittest.TestCase):
    points = [
        ("West A", 18.55, 73.80), ("West B", 18.56, 73.81),
        ("Central A", 18.51, 73.85), ("Central B", 18.52, 73.86),
        ("East A", 18.55, 73.94), ("East B", 18.56, 73.95),
    ]

    def test_selection_order_does_not_change_plan(self):
        a = plan(request(self.points))
        b = plan(request(list(reversed(self.points))))
        self.assertEqual(routes(a), routes(b))
        self.assertEqual(a["tripSummary"], b["tripSummary"])
        self.assertEqual(a["tripSummary"]["scheduledPlaces"], len(self.points))
        self.assertEqual(len(a["days"]), 3)

    def test_nearby_places_stay_together(self):
        result = routes(plan(request(self.points)))
        for area in ("West", "Central", "East"):
            self.assertTrue(any({area + " A", area + " B"} <= set(day) for day in result))

    def test_all_selected_places_accounted_for_when_infeasible(self):
        result = plan(request(self.points, days=1, daily_time_limit=60))
        self.assertEqual(result["tripSummary"]["scheduledPlaces"]
                         + result["tripSummary"]["unscheduledPlaces"], len(self.points))
        self.assertTrue(result["unscheduledPlaces"])

    def test_single_place_and_extra_days(self):
        result = plan(request(self.points[:1], days=4))
        self.assertEqual(len(result["days"]), 4)
        self.assertEqual(result["tripSummary"]["scheduledPlaces"], 1)

    def test_nashik_pune_transfer_does_not_empty_first_day(self):
        payload = main.TripRequest(
            preferences=main.UserPreferences(),
            attractions=[
                main.Attraction(name="Raja Dinkar Kelkar Museum", latitude=18.510, longitude=73.853),
                main.Attraction(name="Parvati Museum", latitude=18.490, longitude=73.847),
                main.Attraction(name="Taljai Watch Tower", latitude=18.476, longitude=73.844),
                main.Attraction(name="Tower of Silence", latitude=18.480, longitude=73.890),
            ],
            start_latitude=19.997, start_longitude=73.790,
            destination_latitude=18.520, destination_longitude=73.856,
            total_days=2, daily_time_limit=480,
        )
        result = plan(payload)
        self.assertTrue(result["tripSummary"]["intercityTransferSeparate"])
        self.assertTrue(result["days"][0]["route"])
        self.assertEqual(result["tripSummary"]["scheduledPlaces"], 4)

    def test_local_origin_still_counts_toward_first_day(self):
        payload = request(self.points[:2], days=1)
        payload.destination_latitude = 18.55
        payload.destination_longitude = 73.80
        result = plan(payload)
        self.assertFalse(result["tripSummary"]["intercityTransferSeparate"])

    def test_optimized_route_never_longer_than_baseline_when_feasibility_equal(self):
        result = plan(request(self.points, days=1))
        summary = result["tripSummary"]
        self.assertLessEqual(summary["optimizedRouteDistanceKm"],
                             summary["initialRouteDistanceKm"] + 0.01)


if __name__ == "__main__":
    unittest.main()
