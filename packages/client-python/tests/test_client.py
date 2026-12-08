"""Tests against a real local HTTP server, so what is checked is what goes over the wire."""

import json
import logging
import sys
import threading
import unittest
import warnings
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from obs_client import ObsClient, ObsLogHandler, level_for_status  # noqa: E402


class Server:
    """Records requests; answers with whatever `script` says, in order, then 202."""

    def __init__(self, script=()):
        self.requests = []
        self.script = list(script)
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers["content-length"]))
                outer.requests.append({"headers": {k.lower(): v for k, v in self.headers.items()}, "body": json.loads(body)})
                status, payload = outer.script.pop(0) if outer.script else (202, {"accepted": 1, "rejected": 0, "errors": []})
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):
                pass

        self.httpd = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d/ingest" % self.httpd.server_port
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def stop(self):
        self.httpd.shutdown()

    def entries(self):
        return [e for r in self.requests for e in r["body"]["entries"]]


def make(server, **kw):
    kw.setdefault("flush_interval", 0.05)
    kw.setdefault("retry_base", 0.01)
    return ObsClient(server.url, service="orders-api", **kw)


class ClientTests(unittest.TestCase):
    def setUp(self):
        self.server = Server()

    def tearDown(self):
        self.server.stop()

    def test_sends_entries_in_the_shape_the_server_wants(self):
        obs = make(self.server, api_key="k")
        obs.error("Payment declined", endpoint="/checkout", statusCode=502)
        obs.close()
        entry = self.server.entries()[0]
        self.assertEqual(entry["service"], "orders-api")
        self.assertEqual(entry["level"], "error")
        self.assertEqual(entry["metadata"], {"endpoint": "/checkout", "statusCode": 502})
        self.assertTrue(entry["timestamp"].endswith("Z"))
        self.assertEqual(self.server.requests[0]["headers"]["authorization"], "Bearer k")

    def test_close_waits_for_a_slow_in_flight_batch(self):
        # Regression: flush() used to return once the queue was empty, while the
        # worker was still sending, so a short script exited before delivery.
        import time
        slow = Server()
        original = slow.httpd.RequestHandlerClass.do_POST
        slow.httpd.RequestHandlerClass.do_POST = lambda h: (time.sleep(0.4), original(h))[1]
        obs = ObsClient(slow.url, service="x", flush_interval=0.01)
        obs.info("late")
        time.sleep(0.1)  # the worker has taken the batch and is mid-request
        obs.close()
        self.assertEqual(obs.stats()["sent"], 1)
        slow.stop()

    def test_no_auth_header_without_a_key(self):
        obs = make(self.server)
        obs.info("hi")
        obs.close()
        self.assertNotIn("authorization", self.server.requests[0]["headers"])

    def test_request_helper_derives_level_and_message(self):
        obs = make(self.server)
        obs.request("POST", "/orders", 500, 12.4)
        obs.close()
        entry = self.server.entries()[0]
        self.assertEqual(entry["level"], "error")
        self.assertEqual(entry["message"], "POST /orders 500 12ms")
        self.assertEqual(entry["metadata"]["latencyMs"], 12)
        self.assertEqual([level_for_status(s) for s in (200, 404, 503)], ["info", "warn", "error"])

    def test_retries_reuse_the_idempotency_key(self):
        server = Server(script=[(503, {}), (202, {"accepted": 1, "rejected": 0, "errors": []})])
        obs = make(server)
        obs.info("hi")
        obs.close()
        keys = [r["headers"]["idempotency-key"] for r in server.requests]
        self.assertEqual(len(keys), 2)
        self.assertEqual(keys[0], keys[1])
        self.assertEqual(obs.stats()["sent"], 1)
        server.stop()

    def test_a_400_is_not_retried_and_is_reported(self):
        server = Server(script=[(400, {"error": "bad"})])
        errors = []
        obs = make(server, on_error=errors.append)
        obs.info("hi")
        obs.close()
        self.assertEqual(len(server.requests), 1)
        self.assertEqual(obs.stats()["dropped"], 1)
        self.assertIn("HTTP 400", str(errors[0]))
        server.stop()

    def test_207_counts_rejected_entries(self):
        server = Server(script=[(207, {"accepted": 1, "rejected": 1, "errors": [{"index": 1}]})])
        obs = make(server)
        obs.info("a")
        obs.info("b")
        obs.close()
        self.assertEqual(obs.stats()["sent"], 1)
        self.assertEqual(obs.stats()["rejected"], 1)
        server.stop()

    def test_a_dead_backend_never_raises_and_warns_once(self):
        obs = ObsClient("http://127.0.0.1:1/ingest", service="x", flush_interval=0.02, max_retries=0)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            for i in range(3):
                obs.info("line %d" % i)
                obs.flush(1)
                obs.close(1) if i == 2 else None
        self.assertLessEqual(len([w for w in caught if "obs_client" in str(w.message)]), 1)
        self.assertGreaterEqual(obs.stats()["dropped"], 1)

    def test_the_queue_is_bounded_and_drops_the_oldest(self):
        obs = ObsClient("http://127.0.0.1:1/ingest", service="x", flush_interval=60, max_queue_size=3, batch_size=1000, max_retries=0)
        for i in range(5):
            obs.info("line %d" % i)
        stats = obs.stats()
        self.assertEqual(stats["queued"], 3)
        self.assertEqual(stats["dropped"], 2)
        obs._closed = True  # do not try to deliver on exit

    def test_bad_input_is_dropped_not_raised(self):
        obs = make(self.server)
        obs.log("debug", "nope")
        obs.info("   ")
        obs.info(object())  # unprintable-ish objects still become a string
        obs.info("ok", weird=object())
        obs.close()
        self.assertEqual(len(self.server.entries()), 2)

    def test_a_bad_service_name_is_refused_up_front(self):
        with self.assertRaises(ValueError):
            ObsClient(self.server.url, service="my app")

    def test_logging_handler_maps_levels_and_attaches_the_exception(self):
        obs = make(self.server)
        logger = logging.getLogger("t-handler")
        logger.setLevel(logging.DEBUG)
        logger.propagate = False
        logger.addHandler(ObsLogHandler(obs))
        logger.debug("skipped")
        logger.warning("slow")
        try:
            1 / 0
        except ZeroDivisionError:
            logger.exception("boom")
        logger.critical("down")
        obs.close()
        got = [(e["level"], e["message"]) for e in self.server.entries()]
        self.assertEqual(got, [("warn", "slow"), ("error", "boom"), ("fatal", "down")])
        boom = self.server.entries()[1]["metadata"]
        self.assertEqual(boom["errorType"], "ZeroDivisionError")
        self.assertIn("ZeroDivisionError", boom["stack"])
        self.assertEqual(boom["logger"], "t-handler")


if __name__ == "__main__":
    unittest.main()
