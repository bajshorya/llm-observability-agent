"""Send a Python application's logs to the observability agent (``POST /ingest``).

Standard library only, Python 3.8+. The same rules as the Node client:

    from obs_client import ObsClient

    obs = ObsClient("http://localhost:4000/ingest", service="orders-api",
                    api_key=os.environ.get("INGEST_API_KEY"))
    obs.error("Payment declined", endpoint="/checkout", statusCode=502)

or, for an app that already uses ``logging``, one line:

    import logging
    from obs_client import ObsClient, ObsLogHandler
    logging.getLogger().addHandler(ObsLogHandler(ObsClient(url, service="orders-api")))

NEVER HURT THE HOST
A monitoring client that raises into the application, blocks a request, or
grows memory without bound has caused the incident it was meant to report. So:

* no public method raises; ``log()`` only enqueues, and a daemon thread sends;
* the queue is bounded, and when it is full the OLDEST entries are dropped and
  counted, because the recent ones are the ones that explain what is happening;
* failures go to ``on_error`` (default: one warning through ``warnings``), never
  upward, and never through the ``logging`` module this client may be attached to
  (that would feed its own failures back into itself).

DELIVERY
At most one POST in flight. Each batch carries an ``Idempotency-Key`` that is
reused on its retries, so a retry after a lost response is not stored twice.
5xx, 429 and network errors are retried with exponential backoff
(``max_retries``, default 2) and the batch is then dropped and reported; a 400
is not retried, since the server has said the batch is malformed. 207 is
success with per-entry rejections, which are counted in ``stats()['rejected']``.

There is no disk spool: logs still queued when the process dies are lost.
``close()`` flushes on shutdown and is registered with ``atexit``.
"""

import atexit
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.request
import uuid
import warnings
from collections import deque
from datetime import datetime, timezone

__all__ = ["ObsClient", "ObsLogHandler", "level_for_status"]

MAX_BATCH_SIZE = 1000  # the server's limit
MAX_MESSAGE = 4096
MAX_STACK = 8192
_SERVICE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_LEVELS = ("info", "warn", "error", "fatal")


def level_for_status(status_code):
    """5xx is an error, 4xx a warning, everything else info."""
    if status_code >= 500:
        return "error"
    if status_code >= 400:
        return "warn"
    return "info"


class ObsClient:
    def __init__(
        self,
        url,
        service,
        api_key=None,
        batch_size=200,
        flush_interval=2.0,
        max_queue_size=10_000,
        max_retries=2,
        retry_base=0.5,
        timeout=10.0,
        on_error=None,
        headers=None,
    ):
        if not _SERVICE.match(service or "") or len(service) > 64:
            raise ValueError(
                "service must be letters, digits, '.', '-' or '_', start with a letter or digit, "
                "and be at most 64 characters"
            )
        self._url = url
        self._service = service
        self._api_key = api_key
        self._batch_size = max(1, min(int(batch_size), MAX_BATCH_SIZE))
        self._flush_interval = flush_interval
        self._max_retries = max_retries
        self._retry_base = retry_base
        self._timeout = timeout
        self._on_error = on_error or self._warn
        self._extra_headers = dict(headers or {})

        self._queue = deque()
        self._max_queue = max_queue_size
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._closed = False
        self._inflight = 0  # batches taken off the queue and not yet resolved
        self._counters = {"sent": 0, "rejected": 0, "dropped": 0}
        self._warned = False

        self._thread = threading.Thread(target=self._run, name="obs-client", daemon=True)
        self._thread.start()
        atexit.register(self.close)

    # --- public API: none of these raise ------------------------------------

    def log(self, level, message, **metadata):
        try:
            if level not in _LEVELS:
                self._counters["dropped"] += 1
                return
            text = str(message)
            if not text.strip():
                self._counters["dropped"] += 1
                return
            entry = {
                "timestamp": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                "service": self._service,
                "level": level,
                "message": text[:MAX_MESSAGE],
                "metadata": _clean(metadata),
            }
            with self._lock:
                if self._closed:
                    return
                if len(self._queue) >= self._max_queue:
                    self._queue.popleft()
                    self._counters["dropped"] += 1
                self._queue.append(entry)
                full = len(self._queue) >= self._batch_size
            if full:
                self._wake.set()
        except Exception as error:  # a logger must never raise into the host
            self._report(error)

    def info(self, message, **metadata):
        self.log("info", message, **metadata)

    def warn(self, message, **metadata):
        self.log("warn", message, **metadata)

    def error(self, message, **metadata):
        self.log("error", message, **metadata)

    def fatal(self, message, **metadata):
        self.log("fatal", message, **metadata)

    def request(self, method, endpoint, status_code, latency_ms, **metadata):
        """One line per HTTP request: the shape detection works best with."""
        self.log(
            level_for_status(status_code),
            "%s %s %d %dms" % (method, endpoint, status_code, round(latency_ms)),
            method=method,
            endpoint=endpoint,
            statusCode=int(status_code),
            latencyMs=max(0, round(latency_ms)),
            **metadata,
        )

    def flush(self, timeout=10.0):
        """Send what is queued now. Returns once the queue has drained or the timeout passes."""
        deadline = time.monotonic() + timeout
        try:
            while time.monotonic() < deadline:
                with self._lock:
                    if not self._queue and not self._inflight:
                        return
                self._wake.set()
                time.sleep(0.02)
        except Exception as error:
            self._report(error)

    def close(self, timeout=10.0):
        if self._closed:
            return
        self.flush(timeout)
        self._closed = True
        self._wake.set()

    def stats(self):
        with self._lock:
            return dict(self._counters, queued=len(self._queue))

    # --- delivery ------------------------------------------------------------

    def _run(self):
        while not self._closed:
            self._wake.wait(self._flush_interval)
            self._wake.clear()
            try:
                self._drain()
            except Exception as error:
                self._report(error)

    def _drain(self):
        while True:
            with self._lock:
                if not self._queue:
                    return
                batch = [self._queue.popleft() for _ in range(min(self._batch_size, len(self._queue)))]
                self._inflight += 1
            try:
                self._send(batch)
            finally:
                with self._lock:
                    self._inflight -= 1

    def _send(self, batch):
        body = json.dumps({"entries": batch}).encode("utf-8")
        headers = {"content-type": "application/json", "idempotency-key": str(uuid.uuid4())}
        headers.update(self._extra_headers)
        if self._api_key:
            headers["authorization"] = "Bearer " + self._api_key

        last = None
        for attempt in range(self._max_retries + 1):
            if attempt:
                time.sleep(self._retry_base * (2 ** (attempt - 1)))
            request = urllib.request.Request(self._url, data=body, headers=headers, method="POST")
            try:
                with urllib.request.urlopen(request, timeout=self._timeout) as response:
                    status, payload = response.status, response.read()
            except urllib.error.HTTPError as error:
                status, payload = error.code, error.read()
            except Exception as error:  # network: refused, timeout, DNS
                last = error
                continue

            if status in (200, 201, 202, 207):
                rejected = 0
                if status == 207:
                    try:
                        rejected = int(json.loads(payload).get("rejected", 0))
                    except Exception:
                        pass
                with self._lock:
                    self._counters["sent"] += len(batch) - rejected
                    self._counters["rejected"] += rejected
                return
            if status == 429 or status >= 500:
                last = RuntimeError("HTTP %d" % status)
                continue
            # 4xx other than 429: the server said it is wrong, so retrying cannot help.
            with self._lock:
                self._counters["dropped"] += len(batch)
            self._report(RuntimeError("HTTP %d: %s" % (status, payload[:200].decode("utf-8", "replace"))))
            return

        with self._lock:
            self._counters["dropped"] += len(batch)
        self._report(last or RuntimeError("delivery failed"))

    def _report(self, error):
        try:
            self._on_error(error)
        except Exception:
            pass

    def _warn(self, error):
        if self._warned:  # once: a down backend must not become a warning flood
            return
        self._warned = True
        warnings.warn("obs_client: %s (further errors are counted, not printed)" % error, RuntimeWarning, stacklevel=2)


def _clean(metadata):
    """Keep metadata JSON-safe and inside the server's bounds; never raise."""
    out = {}
    for key, value in metadata.items():
        if value is None:
            continue
        if key == "stack":
            value = str(value)[:MAX_STACK]
        try:
            json.dumps(value)
        except (TypeError, ValueError):
            value = repr(value)
        out[key] = value
    if len(json.dumps(out)) > 16_000:  # the server allows 16,384 bytes
        out = {k: v for k, v in out.items() if k in ("endpoint", "method", "statusCode", "latencyMs", "requestId", "errorType")}
    return out


class ObsLogHandler(logging.Handler):
    """A ``logging`` handler that ships records to an :class:`ObsClient`.

    DEBUG is skipped (the server has no such level). The exception type and
    traceback are attached as ``errorType`` and ``stack``, and the logger name
    as ``logger``.
    """

    def __init__(self, client, level=logging.INFO):
        super().__init__(level)
        self._client = client

    def emit(self, record):
        try:
            if record.levelno < logging.INFO:
                return
            level = (
                "fatal" if record.levelno >= logging.CRITICAL
                else "error" if record.levelno >= logging.ERROR
                else "warn" if record.levelno >= logging.WARNING
                else "info"
            )
            metadata = {"logger": record.name}
            if record.exc_info and record.exc_info[0] is not None:
                metadata["errorType"] = record.exc_info[0].__name__
                metadata["stack"] = self.formatter.formatException(record.exc_info) if self.formatter else logging.Formatter().formatException(record.exc_info)
            self._client.log(level, record.getMessage(), **metadata)
        except Exception:
            self.handleError(record)
