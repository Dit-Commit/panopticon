"""The event queue ("outbox"): keeps every built event on disk until the server has it.

The proxy calls put() for each event and moves on. A sync loop calls flush() now and
then; flush() sends at most one batch, when one is due, and reacts to the answer:
- 200: the whole batch leaves the queue (accepted, duplicates and rejected alike);
  rejected ids are logged.
- BatchRejected (a 400): the batch is dropped and its ids logged, because it would
  never pass and would block every newer event behind it (A31).
- anything else (no network, timeout, 401, 429, 5xx): the batch stays and each of its
  rows waits longer before the next try: 5, 10, 20 ... up to 300 seconds.

Why it is built this way:
- No HTTP here (A28). flush() takes a send(batch) function; sync.py (T5) provides the
  real one. So this module is tested without a server or a network library, and the
  token, URL and 401 handling stay in one place.
- A new SQLite connection for every call (A29). The proxy puts from mitmproxy's thread
  while the sync loop flushes from another; SQLite does the locking, so there is no
  shared connection, no lock of our own and no extra thread.
- The queue is capped (A30): a long server outage can't fill the disk; what is dropped
  is logged.
- The file is named outbox.py, not queue.py (A32): mitmproxy puts panopticon_agent/
  first on sys.path while it loads the addon, so a queue.py here could shadow the
  standard library's queue module.
- Privacy (AGENTS.md, "Data and privacy"): no log line contains anything from an event
  body or an exception message, only event ids, counts, the server's error text for a
  rejected id, and exception class names.
"""

import json
import logging
import sqlite3
import time
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from pathlib import Path

logger = logging.getLogger(__name__)

# Most events in one request.
# Source: contract/schemas/events-batch.schema.json, events "maxItems": 50. Sure.
BATCH_MAX = 50

# Seconds a smaller batch waits after its oldest event was put.
# Source: events-batch.schema.json, "Send when 50 are queued or 5 seconds after the
# first one, whichever comes first." Sure.
BATCH_WAIT = 5.0

# First wait after a failed send, and the longest wait; the wait doubles in between.
# Source: docs/Panopticon_Architecture.html, queue.py row ("backoff 5 s to 5 min"). Sure.
BACKOFF_FIRST = 5.0
BACKOFF_MAX = 300.0

# Most rows kept; a put beyond this deletes the oldest. Our own number (A30): at a few
# KB per event that is about 10-20 MB (estimate, unverified).
QUEUE_CAP = 10_000

# Table from the T4 card (shape from the architecture doc's queue.py row, plus created).
# event_id is the PRIMARY KEY, so putting the same event twice stores it once.
# created: when put() stored it; next_try: the earliest time it may be sent.
_CREATE_TABLE = """
CREATE TABLE IF NOT EXISTS pending (
    event_id TEXT PRIMARY KEY,
    body     TEXT,
    created  REAL,
    attempts INTEGER,
    next_try REAL
)
"""


class BatchRejected(Exception):
    """send() raises this for a 400: the server will never take this batch (A31)."""


def _backoff(attempts: int) -> float:
    """Seconds to wait after the `attempts`-th failure (1, 2, 3 ...): 5, 10, 20, 40,
    80, 160, then 300 from the 7th on."""
    return min(BACKOFF_FIRST * 2 ** (attempts - 1), BACKOFF_MAX)


class EventQueue:
    """SQLite-backed queue of contract events, shared by the proxy and the sync loop."""

    def __init__(self, path: str | Path, *, now: Callable[[], float] = time.time) -> None:
        self._path = str(path)
        self._now = now  # the clock; tests pass a fake one
        with self._connect() as conn:
            conn.execute(_CREATE_TABLE)

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        """A fresh connection for one call (A29). `with conn` commits on success and
        rolls back on an exception; closing() then closes the connection, which
        `with conn` alone does not do."""
        # timeout: how long to wait for the other thread's write lock before giving up.
        # 5.0 is Python's own default (sqlite3.connect docs); written out to be visible.
        with closing(sqlite3.connect(self._path, timeout=5.0)) as conn:
            with conn:
                yield conn

    def put(self, event: dict) -> None:
        """Store the event. The same event_id twice is stored once.

        B21 (A123): an event without event_id, or with event_id None, raises ValueError
        and nothing is stored. The pending table's event_id has no NOT NULL, and SQLite
        treats every NULL primary key as different, so such a row would be stored twice
        and never deleted (flush deletes by event_id). B69: the same for an event_id
        that is not a string, or is "" or only whitespace (0 and "" are not UUIDs, and
        the server would refuse them). events.py always sets a UUID; this guards
        against a future caller that doesn't. The message names no value.
        """
        event_id = event.get("event_id")
        if not isinstance(event_id, str) or not event_id.strip():
            raise ValueError("event has no event_id")
        now = self._now()
        with self._connect() as conn:
            # INSERT OR IGNORE: a second put of the same event_id does nothing (the
            # server drops duplicates too, so storing it once is enough).
            # A new event may be sent right away: next_try = now.
            conn.execute(
                "INSERT OR IGNORE INTO pending (event_id, body, created, attempts, next_try)"
                " VALUES (?, ?, ?, 0, ?)",
                (event["event_id"], json.dumps(event), now, now),
            )

            # Cap (A30): if there are now more than QUEUE_CAP rows, delete the oldest.
            # Same transaction as the insert, so two threads can't both miss it.
            # rowid breaks ties between rows put at the same time (insert order).
            count = conn.execute("SELECT COUNT(*) FROM pending").fetchone()[0]
            extra = count - QUEUE_CAP
            if extra > 0:
                conn.execute(
                    "DELETE FROM pending WHERE rowid IN"
                    " (SELECT rowid FROM pending ORDER BY created, rowid LIMIT ?)",
                    (extra,),
                )
                logger.warning("event queue full (cap %d): dropped %d oldest event(s)",
                               QUEUE_CAP, extra)

    def pending_count(self) -> int:
        """How many events are waiting to be sent."""
        with self._connect() as conn:
            return conn.execute("SELECT COUNT(*) FROM pending").fetchone()[0]

    def flush(self, send: Callable[[list[dict]], dict]) -> int:
        """Send at most one batch, if one is due. Returns how many events left the queue.

        send(batch) returns the parsed 200 body {"accepted", "duplicates", "rejected"},
        raises BatchRejected for a 400, and raises anything else for "try later".
        """
        now = self._now()

        # The due rows (next_try has come), oldest first, at most BATCH_MAX.
        # Read in its own short connection: send() can take seconds, and the proxy
        # must be able to put() meanwhile.
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT event_id, body, created, attempts FROM pending"
                " WHERE next_try <= ? ORDER BY created, rowid LIMIT ?",
                (now, BATCH_MAX),
            ).fetchall()

        if not rows:
            return 0

        # Due when the batch is full, or the oldest has waited BATCH_WAIT since put()
        # (contract: "50 are queued or 5 seconds after the first one").
        oldest_created = rows[0][2]
        if len(rows) < BATCH_MAX and now - oldest_created < BATCH_WAIT:
            return 0

        ids = [row[0] for row in rows]
        batch = [json.loads(row[1]) for row in rows]

        try:
            result = send(batch)
        except BatchRejected:
            # 400 (A31): it will never pass, so drop it rather than block newer events.
            self._delete(ids)
            logger.error("server rejected a batch of %d events (400), dropped: %s",
                         len(ids), ", ".join(ids))
            return len(ids)
        except Exception as exc:
            # Try later. Only the class name is logged: the message could carry a URL
            # or part of a body.
            self._retry_later(rows, now)
            logger.warning("sending %d events failed (%s); will retry",
                           len(ids), type(exc).__name__)
            return 0

        # 200: the whole batch leaves the queue. Contract (events-batch.schema.json):
        # "Remove accepted and duplicate ids ...; drop rejected ones (they will never
        # pass) and log them." Only the id and the server's error text are logged.
        self._delete(ids)
        for rejected in result.get("rejected", []):
            logger.warning("server rejected event %s: %s",
                           rejected.get("event_id"), rejected.get("error"))
        return len(ids)

    def _delete(self, ids: list[str]) -> None:
        """Remove these events from the queue."""
        with self._connect() as conn:
            conn.executemany("DELETE FROM pending WHERE event_id = ?",
                             [(event_id,) for event_id in ids])

    def _retry_later(self, rows: list[tuple], now: float) -> None:
        """After a failed send: attempts + 1, and next_try = now + the backoff for that
        many failures. Each row counts its own failures, so a newer event that joined
        the batch starts at 5 s again."""
        updates = []
        for event_id, _body, _created, attempts in rows:
            failures = attempts + 1
            updates.append((failures, now + _backoff(failures), event_id))
        with self._connect() as conn:
            conn.executemany(
                "UPDATE pending SET attempts = ?, next_try = ? WHERE event_id = ?",
                updates,
            )
