"""Maps a client's source port to a process name (T11a, A65).

When a browser or app connects to our proxy on 127.0.0.1:8899, the proxy sees
only the client's source port. The OS socket table links that port to a pid,
and the pid to a process name ("Safari", "Code Helper", ...). That name tells
the dashboard which program sent the request.

Why it is built this way:
- `process_for_port` takes the connection lister and the name lookup as
  arguments, so the matching logic is tested with fakes and needs no real
  sockets (AGENTS.md: pure functions, I/O in a thin layer).
- The OS often refuses to answer (macOS without root). A65 says that is "not
  found" (`None`), never an error: the request still goes through, just
  without a process name.

What raises `psutil.AccessDenied` on macOS without root (psutil 7.2.2, the
version in agent/.venv):
- `psutil.net_connections()`: always. Checked three ways: the docstring of
  `psutil.net_connections` ("On macOS this function requires root
  privileges"), the comment in `psutil/_psosx.py` `net_connections`, and one
  call in a shell on this Mac (Mon 16 Nov), which raised AccessDenied.
- `psutil.Process(pid).net_connections()`: for processes of other users
  (it calls proc_pidinfo, which the kernel refuses). For our own user's
  processes it works: checked on the agent's own process only. That other
  users' processes refuse is from the psutil source, not tried here.
- `psutil.Process(pid).name()`: reads the name from sysctl kinfo_proc, which
  normally works for any user's process; it falls back to proc_name, which
  can refuse. Unverified for other users' processes; the code catches
  AccessDenied either way.

Plain OSError (fix round, from the T11a review): psutil can raise a bare
OSError (e.g. errno 22 EINVAL) instead of its own classes. It is treated
like a refusal: one process's OSError in the per-process fallback skips only
that process; an OSError from the system-wide call or the name lookup makes
`process_for_port` return None. Not reproduced here (unverified which calls
do it); the tests use a fake.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterable
from typing import Any, NamedTuple

import psutil

log = logging.getLogger(__name__)

# The proxy's fixed port (AGENTS.md, "Ports are fixed": 8899 proxy).
PROXY_PORT = 8899
# The proxy binds 127.0.0.1 only (AGENTS.md), so a client's remote address is this.
PROXY_HOST = "127.0.0.1"
# Contract maxLength for the process name (card T11a: "Names longer than 128
# characters are cut (contract maxLength)").
MAX_NAME_LENGTH = 128

# The errors that mean "the OS won't tell us" or "the process is gone".
# Per A65 they all mean None, never an exception.
# - AccessDenied, NoSuchProcess, ZombieProcess: psutil's own classes. They
#   subclass psutil.Error -> Exception, *not* OSError (checked with __mro__ on
#   psutil 7.2.2), so OSError below does not already cover them.
# - OSError: psutil can also let a plain OSError through from the OS call
#   (e.g. errno 22 EINVAL), not converted to its own classes. Added in the
#   T11a fix round, from the T11a review. Which calls do this on which OS is
#   from the review, not reproduced on this Mac: unverified; catching it is
#   cheap and only ever turns a crash into "not found".
_PSUTIL_REFUSALS = (
    psutil.AccessDenied,
    psutil.NoSuchProcess,
    psutil.ZombieProcess,
    OSError,
)


class _Conn(NamedTuple):
    """One TCP connection, shaped like psutil's system-wide `sconn` (only the fields we use)."""

    laddr: Any  # (ip, port)
    raddr: Any  # (ip, port), or () when the socket is not connected
    pid: int | None


def _all_tcp_connections() -> list[Any]:
    """Every TCP connection on the machine that the OS lets us see.

    First try the system-wide call. On macOS without root it raises
    AccessDenied (see the module docstring), so fall back to asking each
    process for its own sockets. Those per-process results have no pid field,
    so the pid is taken from the process we asked. Processes that refuse or
    exit meanwhile are skipped.
    """
    try:
        return list(psutil.net_connections("tcp"))
    except psutil.AccessDenied:
        pass

    conns: list[Any] = []
    for proc in psutil.process_iter():
        try:
            for c in proc.net_connections("tcp"):
                conns.append(_Conn(laddr=c.laddr, raddr=c.raddr, pid=proc.pid))
        except _PSUTIL_REFUSALS:
            # Another user's process, one that exited, or an OS error for this
            # one process (fix round): we can't see its sockets, the rest still count.
            continue
    return conns


def _default_process_name(pid: int) -> str:
    return psutil.Process(pid).name()


def _is_client_of_proxy(conn: Any, port: int) -> bool:
    """True when `conn` is the client end of a connection to our proxy from source port `port`."""
    if not conn.laddr or not conn.raddr:
        # Not connected (raddr is () in psutil for a listening or unconnected socket).
        return False
    return (
        conn.laddr[1] == port
        and conn.raddr[0] == PROXY_HOST
        and conn.raddr[1] == PROXY_PORT
    )


def process_for_port(
    port: int,
    *,
    list_connections: Callable[[], Iterable[Any]] | None = None,
    process_name: Callable[[int], str] | None = None,
) -> str | None:
    """Name of the process whose TCP socket goes from local `port` to the proxy, or None.

    None when no such socket is found, its pid is unknown, or the OS refuses
    (AccessDenied, or a plain OSError: fix round) or the process is gone
    (NoSuchProcess, ZombieProcess): A65.
    The name is cut to 128 characters, the contract's maxLength.
    """
    lister = list_connections if list_connections is not None else _all_tcp_connections
    namer = process_name if process_name is not None else _default_process_name

    try:
        for conn in lister():
            if not _is_client_of_proxy(conn, port):
                continue
            if conn.pid is None:
                # psutil gives no pid when it can't tell which process owns the socket.
                return None
            return namer(conn.pid)[:MAX_NAME_LENGTH]
    except _PSUTIL_REFUSALS as exc:
        # Only the exception type is logged: no pid, name, address or the
        # OSError's message/filename (A65: not an error).
        log.debug("process lookup refused: %s", type(exc).__name__)
        return None
    return None
