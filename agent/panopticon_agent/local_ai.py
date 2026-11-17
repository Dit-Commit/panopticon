"""Finds local AI servers exposed to the network.

A model server like Ollama listens on a TCP port. Bound to 127.0.0.1 only this
machine can use it; bound to 0.0.0.0, :: or a LAN address anyone on the network
can send it prompts or pull its models. This module finds the second case.

Why it is built this way:
- find_exposed() is pure: it takes Listener records and returns Exposure records,
  so every rule is tested without anything really listening. list_listeners() is
  the thin I/O layer around psutil (A65).
- On macOS without root psutil.net_connections() is refused (AccessDenied), which
  would make the whole scan empty on the machines we care about most. So, as
  proc.py does (T11a), list_listeners() then asks each process for its own sockets
  and skips the processes that refuse (T11b fix round, A65). That the system-wide
  call is refused on macOS was checked in T11a (psutil 7.2.2, one call on a Mac);
  which other processes refuse is from the psutil source, unverified here.
- The port alone is not enough: 8000 is also the default port of Django and uvicorn
  dev servers (architecture doc, local_ai.py row). So a listener is reported only
  when its process identity (name + command line) also holds a word of that server.
- Process words match as whole words (A72): "jan" must not match "janitor". A word
  edge is any character that is not a letter or digit, so "_", "-", ".", "/" and
  spaces all count ("ollama_serve" matches "ollama"; T11b fix round, from the
  review: the first version used regex \b, for which "_" is part of a word).
- The identity is used to match only. A command line can carry secrets
  (--api-key=...), so it never goes into an Exposure, an event, a log line or
  repr(Listener) (field(repr=False); T11b fix round, from the review).
- LocalAIWatch remembers what it saw last time (in memory only), so a server that
  stays exposed gives one event, not one every 5 minutes.
"""

import ipaddress
import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass, field

import psutil

log = logging.getLogger(__name__)

# port -> (server name for the event, words of which one must be in the process identity)
# Ports: docs/Panopticon_Architecture.html, the local_ai.py row ("11434 (Ollama),
# 1234 (LM Studio), 1337 (Jan), 4891 (GPT4All), 8000 (vLLM)"). Sure that the doc says so.
# Process words: unverified for all of them; check against a real install of each.
KNOWN_SERVERS: dict[int, tuple[str, tuple[str, ...]]] = {
    # "ollama": binary is named ollama ("ollama serve"). Unverified.
    11434: ("Ollama", ("ollama",)),
    # "lm studio" (app name, e.g. "LM Studio.app"), "lm-studio" (B55: a process
    # named with a hyphen), "lmstudio", "lms" (its CLI). Unverified.
    1234: ("LM Studio", ("lm studio", "lm-studio", "lmstudio", "lms")),
    # "jan": app name ("Jan.app"). Unverified.
    1337: ("Jan", ("jan",)),
    # "gpt4all": app name. Unverified.
    4891: ("GPT4All", ("gpt4all",)),
    # "vllm": run as "python -m vllm.entrypoints..." or "vllm serve". Unverified.
    8000: ("vLLM", ("vllm",)),
}


@dataclass(frozen=True)
class Listener:
    """One listening TCP socket on this machine."""

    ip: str
    port: int
    process: str | None  # process name, goes into the event
    # name + command line, lowercased; used to match only, never sent or logged.
    # repr=False: a Listener printed in a log line or a test failure must not show
    # the command line, which can hold secrets (T11b fix round, from the review).
    identity: str = field(repr=False)


@dataclass(frozen=True)
class Exposure:
    """A known local AI server listening on an address other machines can reach."""

    port: int
    bind_address: str
    server: str
    process: str | None


def _is_loopback(ip: str) -> bool:
    """True for 127.0.0.0/8 and ::1 (also ::ffff:127.x.x.x), judged with ipaddress.

    An address ipaddress can't read is treated as not loopback: we can't show it is
    private to this machine, so it is reported rather than hidden.
    """
    try:
        address = ipaddress.ip_address(ip)
    except ValueError:
        return False
    # An IPv4 address written in IPv6 form (::ffff:127.0.0.1) is judged as IPv4
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return address.is_loopback


# One letter or digit: a word character (\w) that is not "_". Used as "not next to a
# letter or digit" around each process word (A72, T11b fix round). Plain \b is not
# enough because Python counts "_" as part of a word, so "ollama_serve" would miss.
_LETTER_OR_DIGIT = r"[^\W_]"


def _identity_has_word(identity: str, words: tuple[str, ...]) -> bool:
    """True when one of the words appears in the identity as a whole word (A72).

    Whole word: no letter or digit right before or right after it. So "vllm"
    matches "vllm.entrypoints", "ollama" matches "ollama_serve" and "lm studio"
    matches "/applications/lm studio.app", but "jan" does not match "janitor" and
    "lms" does not match "helms".
    """
    for word in words:
        pattern = rf"(?<!{_LETTER_OR_DIGIT}){re.escape(word)}(?!{_LETTER_OR_DIGIT})"
        if re.search(pattern, identity):
            return True
    return False


def find_exposed(listeners: Iterable[Listener]) -> list[Exposure]:
    """Known port, a word of KNOWN_SERVERS in the identity, and a non-loopback address.

    Sorted by port (then address). The same socket listed twice is reported once.
    """
    found: set[Exposure] = set()
    for listener in listeners:
        known = KNOWN_SERVERS.get(listener.port)
        if known is None:
            continue
        server, words = known
        # Port alone gives false alarms (Django on 8000), so the process must match too
        if not _identity_has_word(listener.identity.lower(), words):
            continue
        if _is_loopback(listener.ip):
            continue
        found.add(Exposure(listener.port, listener.ip, server, listener.process))
    return sorted(found, key=lambda e: (e.port, e.bind_address, e.server, e.process or ""))


# The psutil errors that mean "the OS won't tell us" or "the process is gone" (A65).
_REFUSALS = (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess)


def _process_info(pid: int | None) -> tuple[str | None, str]:
    """(process name, identity) for a pid; (None, "") when the OS won't tell (A65)."""
    if pid is None:
        return None, ""
    try:
        process = psutil.Process(pid)
    except _REFUSALS:
        return None, ""
    return _info_of(process)


def _info_of(process: psutil.Process) -> tuple[str | None, str]:
    """(process name, identity) for a psutil process; (None, "") when the OS won't tell."""
    try:
        name = process.name()
    except _REFUSALS:
        return None, ""
    try:
        cmdline = process.cmdline()
    except _REFUSALS:
        # The name alone can still match ("ollama"); the command line is a bonus
        cmdline = []
    return name, " ".join([name, *cmdline]).lower()


def _listeners_per_process() -> list[Listener]:
    """Listening TCP sockets, asked of each process in turn (fallback, T11b fix round).

    Used when the system-wide call is refused (macOS without root). Each process
    we may look at gives its own sockets; one that refuses or exits meanwhile is
    skipped, the rest still count (A65). Same approach as proc.py (T11a).
    """
    listeners: list[Listener] = []
    for process in psutil.process_iter():
        try:
            connections = process.net_connections("tcp")
        except _REFUSALS:
            # Another user's process, or one that exited: we can't see its sockets
            continue
        listening = [c for c in connections if c.status == psutil.CONN_LISTEN and c.laddr]
        if not listening:
            continue
        # Look the name up only for processes that listen: fewer calls, fewer refusals
        name, identity = _info_of(process)
        for conn in listening:
            listeners.append(Listener(conn.laddr.ip, conn.laddr.port, name, identity))
    return listeners


def list_listeners() -> list[Listener]:
    """Every listening TCP socket this process may see.

    First psutil.net_connections("tcp"). On macOS without root that raises
    AccessDenied; then each process is asked for its own sockets instead
    (_listeners_per_process), and only what the OS lets us see is returned (A65):
    [] at worst, never an error. The log line says only that the fallback was used,
    nothing about any process.
    """
    try:
        connections = psutil.net_connections(kind="tcp")
    except psutil.AccessDenied:
        log.info("local AI scan: the OS denied the socket list; asking each process instead")
        return _listeners_per_process()

    # One process often owns several sockets; look each pid up once
    info: dict[int | None, tuple[str | None, str]] = {}
    listeners: list[Listener] = []
    for conn in connections:
        if conn.status != psutil.CONN_LISTEN or not conn.laddr:
            continue
        if conn.pid not in info:
            info[conn.pid] = _process_info(conn.pid)
        name, identity = info[conn.pid]
        listeners.append(Listener(conn.laddr.ip, conn.laddr.port, name, identity))
    return listeners


class LocalAIWatch:
    """Remembers the exposures of the previous call, so each one is reported once."""

    def __init__(self) -> None:
        self._seen: set[Exposure] = set()

    def new_exposures(self, listeners: Iterable[Listener]) -> list[Exposure]:
        """Exposures not seen in the previous call.

        One event when a server appears; again only after it went away and came back,
        because each call replaces the memory with what is exposed now.
        """
        current = find_exposed(listeners)
        new = [exposure for exposure in current if exposure not in self._seen]
        self._seen = set(current)
        return new
