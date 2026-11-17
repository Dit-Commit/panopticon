"""T4: the SQLite event queue (panopticon_agent/outbox.py).

The tests follow the T4 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A11-A14 and A28-A32.

Every test uses a SQLite file under pytest's tmp_path, a controllable fake clock,
and a fake send(batch) callable so no network or real sleep is ever used.
All events are built with events.py from the contract's example register response.
"""
import json
import logging
import sys
import threading
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]

# contract/ is outside the package; add it to sys.path to load the schema validator
sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

import panopticon_agent.outbox as outbox  # noqa: E402
from panopticon_agent.dlp import Match  # noqa: E402
from panopticon_agent.events import ai_access_event, dlp_match_event  # noqa: E402
from panopticon_agent.outbox import (  # noqa: E402
    BACKOFF_FIRST,
    BACKOFF_MAX,
    BATCH_MAX,
    BATCH_WAIT,
    QUEUE_CAP,
    BatchRejected,
    EventQueue,
)

EVENT_VALIDATOR = validator_for("agent-event.schema.json")

REGISTER = json.loads((REPO / "contract/examples/register-response.json").read_text())
AGENT_ID = REGISTER["agent_id"]
HASH_KEY = REGISTER["hash_key"]
POLICY_VERSION = REGISTER["policy_version"]

CARD_TEXT = "card 4111 1111 1111 1111 exp 09/28"
CARD = Match(category="credit_card", value="4111111111111111", start=5, end=24)


class Clock:
    """Fake wall clock for EventQueue(now=clock)."""

    def __init__(self, t: float = 0.0) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t


def make_event(**changes) -> dict:
    """Build a valid contract ai_access event with a fresh UUID."""
    args = dict(
        agent_id=AGENT_ID,
        policy_version=POLICY_VERSION,
        ai_tool="ChatGPT",
        domain="chatgpt.com",
        action_taken="logged",
    )
    args.update(changes)
    return ai_access_event(**args)


def make_dlp_event(**changes) -> dict:
    """Build a valid contract dlp_match event carrying a redacted_snippet."""
    args = dict(
        agent_id=AGENT_ID,
        policy_version=POLICY_VERSION,
        hash_key=HASH_KEY,
        ai_tool="ChatGPT",
        domain="chatgpt.com",
        action_taken="blocked",
        text=CARD_TEXT,
        matches=[CARD],
    )
    args.update(changes)
    return dlp_match_event(**args)


def ok_sender(batches: list[list[dict]]):
    """Fake send(batch) that records each batch and returns a 200 OK summary."""
    def send(batch: list[dict]) -> dict:
        batches.append(batch)
        return {"accepted": len(batch), "duplicates": 0, "rejected": []}

    return send


# --- storage and deduplication ---

def test_put_then_pending_count(tmp_path: Path):
    # Putting 3 distinct events leaves 3 rows pending
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    for _ in range(3):
        queue.put(make_event())
    assert queue.pending_count() == 3


def test_put_same_event_id_twice_stores_once(tmp_path: Path):
    # Putting an event with the same event_id twice keeps only one row
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    event = make_event()
    queue.put(event)
    queue.put(event)
    assert queue.pending_count() == 1


def test_events_survive_reopen(tmp_path: Path):
    # Events persist on disk across EventQueue instances and flush unchanged
    db_path = tmp_path / "events.db"
    clock = Clock(0.0)
    first_event = make_event()
    second_event = make_event()

    queue = EventQueue(db_path, now=clock)
    queue.put(first_event)
    queue.put(second_event)
    del queue

    reopened = EventQueue(db_path, now=clock)
    assert reopened.pending_count() == 2

    clock.t = BATCH_WAIT
    batches: list[list[dict]] = []
    assert reopened.flush(ok_sender(batches)) == 2
    assert batches == [[first_event, second_event]]
    assert reopened.pending_count() == 0


# --- batch size and 5-second wait ---

def test_flush_on_empty_queue_sends_nothing(tmp_path: Path):
    # Flushing an empty queue does not call send and returns 0
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    batches: list[list[dict]] = []
    assert queue.flush(ok_sender(batches)) == 0
    assert batches == []


def test_flush_waits_five_seconds_for_a_small_batch(tmp_path: Path):
    # A small batch (< 50) waits until 5.0 seconds after the oldest event was put
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    event = make_event()
    queue.put(event)

    batches: list[list[dict]] = []
    clock.t = 4.9
    assert queue.flush(ok_sender(batches)) == 0
    assert batches == []

    clock.t = 5.0
    assert queue.flush(ok_sender(batches)) == 1
    assert batches == [[event]]


def test_flush_sends_at_once_when_fifty_are_queued(tmp_path: Path):
    # When BATCH_MAX (50) events are queued, flush at t=0 sends immediately without waiting
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    events = [make_event() for _ in range(BATCH_MAX)]
    for event in events:
        queue.put(event)

    batches: list[list[dict]] = []
    assert queue.flush(ok_sender(batches)) == BATCH_MAX
    assert batches == [events]
    assert queue.pending_count() == 0


def test_flush_sends_at_most_fifty_oldest_first(tmp_path: Path):
    # With 60 events queued at t=0, 1, ..., 59, one flush sends the oldest 50 in order
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    events = []
    for i in range(60):
        clock.t = float(i)
        event = make_event()
        queue.put(event)
        events.append(event)

    clock.t = 100.0
    batches: list[list[dict]] = []
    assert queue.flush(ok_sender(batches)) == 50
    assert batches == [events[:50]]
    assert queue.pending_count() == 10


def test_sent_event_equals_what_was_put(tmp_path: Path):
    # The dict passed to send() is identical to the dlp_match event put in and passes schema validation
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    event = make_dlp_event()
    queue.put(event)

    clock.t = 5.0
    batches: list[list[dict]] = []
    queue.flush(ok_sender(batches))
    assert batches == [[event]]
    errors = [e.message for e in EVENT_VALIDATOR.iter_errors(batches[0][0])]
    assert errors == []


# --- server responses and error handling ---

def test_ok_response_removes_whole_batch(tmp_path: Path):
    # A 200 response removes accepted and duplicate events alike and returns the batch size
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    for _ in range(3):
        queue.put(make_event())

    clock.t = 5.0
    removed = queue.flush(lambda batch: {"accepted": 2, "duplicates": 1, "rejected": []})
    assert removed == 3
    assert queue.pending_count() == 0


def test_rejected_events_are_dropped_and_logged_by_id(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # Rejected events in a 200 response are dropped and logged at WARNING by event_id + error, without body content
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    good = make_dlp_event()
    bad = make_dlp_event()
    queue.put(good)
    queue.put(bad)

    clock.t = 5.0
    with caplog.at_level(logging.WARNING):
        removed = queue.flush(
            lambda batch: {
                "accepted": 1,
                "duplicates": 0,
                "rejected": [{"event_id": bad["event_id"], "error": "bad domain"}],
            }
        )

    assert removed == 2
    assert queue.pending_count() == 0
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any(bad["event_id"] in msg and "bad domain" in msg for msg in warnings)
    for record in caplog.records:
        assert bad["redacted_snippet"] not in record.getMessage()


def test_batch_rejected_drops_batch_and_logs_ids(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # A31: when send raises BatchRejected (HTTP 400), the batch is dropped and all its event_ids are logged at ERROR
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    first = make_event()
    second = make_event()
    queue.put(first)
    queue.put(second)

    def reject_batch(batch: list[dict]) -> dict:
        raise BatchRejected("400 malformed batch")

    clock.t = 5.0
    with caplog.at_level(logging.ERROR):
        queue.flush(reject_batch)

    assert queue.pending_count() == 0
    error_text = "\n".join(
        r.getMessage() for r in caplog.records if r.levelno == logging.ERROR
    )
    assert first["event_id"] in error_text
    assert second["event_id"] in error_text


def test_send_failure_keeps_events(tmp_path: Path):
    # A transient exception (e.g. ConnectionError) leaves the events in the queue and returns 0
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    queue.put(make_event())
    queue.put(make_event())

    def fail(batch: list[dict]) -> dict:
        raise ConnectionError("server unreachable")

    clock.t = 5.0
    assert queue.flush(fail) == 0
    assert queue.pending_count() == 2


def test_failure_log_has_no_exception_message(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # Transient failure logs only the exception class name at WARNING, never the exception message
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    queue.put(make_event())

    def fail(batch: list[dict]) -> dict:
        raise ConnectionError("http://srv/?q=SECRETTEXT")

    clock.t = 5.0
    with caplog.at_level(logging.WARNING):
        queue.flush(fail)

    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any("ConnectionError" in msg for msg in warnings)
    for record in caplog.records:
        assert "SECRETTEXT" not in record.getMessage()


# --- exponential backoff ---

def test_backoff_waits_five_seconds_after_first_failure(tmp_path: Path):
    # After the first failure at t=5, the event is not retried at t=9.9 and is retried at t=10.0
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    queue.put(make_event())

    calls: list[float] = []

    def fail(batch: list[dict]) -> dict:
        calls.append(clock.t)
        raise ConnectionError()

    clock.t = 5.0
    queue.flush(fail)
    assert calls == [5.0]

    clock.t = 9.9
    queue.flush(fail)
    assert calls == [5.0]

    clock.t = 10.0
    queue.flush(fail)
    assert calls == [5.0, 10.0]


def test_backoff_doubles_up_to_five_minutes(tmp_path: Path):
    # Backoff intervals between consecutive failures are 5, 10, 20, 40, 80, 160, 300, 300 seconds
    assert BACKOFF_FIRST == 5.0
    assert BACKOFF_MAX == 300.0

    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    queue.put(make_event())

    call_times: list[float] = []

    def fail(batch: list[dict]) -> dict:
        call_times.append(clock.t)
        raise TimeoutError()

    expected_gaps = [5.0, 10.0, 20.0, 40.0, 80.0, 160.0, 300.0, 300.0]
    due = 5.0
    queue.flush(fail)  # t=0: not due yet
    assert call_times == []

    clock.t = due
    queue.flush(fail)  # call 1 at t=5.0
    for gap in expected_gaps:
        # Just before due time: nothing sent
        clock.t = due + gap - 0.1
        queue.flush(fail)
        # Exactly at due time: next retry fires
        due += gap
        clock.t = due
        queue.flush(fail)

    assert len(call_times) == 9
    gaps = [t2 - t1 for t1, t2 in zip(call_times, call_times[1:])]
    assert gaps == expected_gaps


def test_success_after_failure_empties_queue(tmp_path: Path):
    # An event that fails once at t=5 is sent and removed when it succeeds at t=10
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    queue.put(make_event())

    def fail(batch: list[dict]) -> dict:
        raise ConnectionError()

    clock.t = 5.0
    assert queue.flush(fail) == 0
    assert queue.pending_count() == 1

    clock.t = 10.0
    batches: list[list[dict]] = []
    assert queue.flush(ok_sender(batches)) == 1
    assert queue.pending_count() == 0


def test_new_events_are_not_held_back_by_an_old_failure(tmp_path: Path):
    # Event A fails at t=5 (next_try=10); event B is put at t=6; at t=11.5 both are sent with A first
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    event_a = make_event()
    queue.put(event_a)

    def fail(batch: list[dict]) -> dict:
        raise ConnectionError()

    clock.t = 5.0
    queue.flush(fail)

    clock.t = 6.0
    event_b = make_event()
    queue.put(event_b)

    clock.t = 11.5
    batches: list[list[dict]] = []
    assert queue.flush(ok_sender(batches)) == 2
    assert batches == [[event_a, event_b]]


# --- queue cap and thread safety ---

def test_cap_drops_oldest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
):
    # A30: when QUEUE_CAP is 3 and 5 events are put one by one, the 4th and 5th puts each drop 1 and log a WARNING
    assert QUEUE_CAP == 10_000
    monkeypatch.setattr(outbox, "QUEUE_CAP", 3)

    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    events = []
    with caplog.at_level(logging.WARNING):
        for i in range(5):
            clock.t = float(i)
            event = make_event()
            queue.put(event)
            events.append(event)

    assert queue.pending_count() == 3
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 2
    assert all("1" in msg for msg in warnings)

    clock.t = 100.0
    batches: list[list[dict]] = []
    queue.flush(ok_sender(batches))
    assert batches == [events[2:]]


def test_put_from_two_threads(tmp_path: Path):
    # A29: two threads concurrently putting 100 events each store all 200 without locking errors
    queue = EventQueue(tmp_path / "events.db")
    first_half = [make_event() for _ in range(100)]
    second_half = [make_event() for _ in range(100)]
    errors: list[Exception] = []

    def worker(items: list[dict]) -> None:
        try:
            for item in items:
                queue.put(item)
        except Exception as exc:  # pragma: no cover
            errors.append(exc)

    t1 = threading.Thread(target=worker, args=(first_half,))
    t2 = threading.Thread(target=worker, args=(second_half,))
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    assert errors == []
    assert queue.pending_count() == 200


# --- T36: event_id validation (B21) and B23 coverage ---


def test_put_refuses_event_without_id(tmp_path: Path):
    # A123 / B21: put() refuses events missing event_id or with event_id=None with ValueError and stores nothing
    queue = EventQueue(tmp_path / "events.db", now=Clock(0.0))

    missing_id = make_event()
    del missing_id["event_id"]
    with pytest.raises(ValueError):
        queue.put(missing_id)
    assert queue.pending_count() == 0

    none_id = make_event()
    none_id["event_id"] = None
    with pytest.raises(ValueError):
        queue.put(none_id)
    assert queue.pending_count() == 0


def test_new_event_sent_while_older_backed_off(tmp_path: Path):
    # B23: when an older event is backed off (next_try=20), a newer due event is sent alone
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    event_a = make_event()
    queue.put(event_a)

    def fail(batch: list[dict]) -> dict:
        raise ConnectionError()

    clock.t = 5.0
    queue.flush(fail)   # next_try = 10.0
    clock.t = 10.0
    queue.flush(fail)   # next_try = 20.0

    clock.t = 11.0
    event_b = make_event()
    queue.put(event_b)

    clock.t = 16.0
    batches: list[list[dict]] = []
    assert queue.flush(ok_sender(batches)) == 1
    assert batches == [[event_b]]
    assert queue.pending_count() == 1

    clock.t = 20.0
    assert queue.flush(ok_sender(batches)) == 1
    assert batches == [[event_b], [event_a]]
    assert queue.pending_count() == 0


def test_flush_return_after_400(tmp_path: Path):
    # B23 / A31: flush() returns the number of dropped events when send raises BatchRejected (400)
    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    queue.put(make_event())
    queue.put(make_event())

    def reject_batch(batch: list[dict]) -> dict:
        raise BatchRejected("400")

    clock.t = 5.0
    assert queue.flush(reject_batch) == 2
    assert queue.pending_count() == 0


def test_duplicate_put_at_the_cap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
):
    # B23 / A30: putting an already-queued event_id when at QUEUE_CAP drops nothing and logs no warning
    monkeypatch.setattr(outbox, "QUEUE_CAP", 3)

    clock = Clock(0.0)
    queue = EventQueue(tmp_path / "events.db", now=clock)
    events = []
    for i in range(3):
        clock.t = float(i)
        event = make_event()
        queue.put(event)
        events.append(event)

    with caplog.at_level(logging.WARNING):
        clock.t = 3.0
        queue.put(events[0])

    assert queue.pending_count() == 3
    assert [r for r in caplog.records if r.levelno == logging.WARNING] == []

    clock.t = 100.0
    batches: list[list[dict]] = []
    assert queue.flush(ok_sender(batches)) == 3
    assert batches == [events]


# --- T62 ---


def test_put_refuses_empty_event_id(tmp_path: Path):
    # B69: put() refuses an event with an empty-string event_id with ValueError and stores nothing.
    queue = EventQueue(tmp_path / "events.db", now=Clock(0.0))

    empty_id = make_event()
    empty_id["event_id"] = ""
    with pytest.raises(ValueError):
        queue.put(empty_id)
    assert queue.pending_count() == 0

