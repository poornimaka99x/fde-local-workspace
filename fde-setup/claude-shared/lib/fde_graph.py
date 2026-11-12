"""Graphify code graphs for a run's working folder.

The governed `graphify` MCP connector only reads `graphify-out/graph.json`
relative to the session's working folder; it never builds one. This module is
the one place that does: an operator-initiated, code-only build
(`GRAPHIFY_BACKEND=none`, no LLM, nothing leaves the machine) of the run's
working folder, run in the background so the console never waits on it.

`fde graph <run-id>` reports; `fde graph <run-id> --build` starts a build. An
orchestrator session may read the status but may not start a build: writing
`graphify-out/` into the client repository is the operator's decision.
"""
from __future__ import annotations

import datetime
import json
import os
import pathlib
import subprocess
import sys

GRAPH_DIR = "graphify-out"
GRAPH_FILE = "graph.json"
BUILD_TIMEOUT_SECONDS = 1800
LOG_TAIL_BYTES = 4000
# Code-only and quiet: no LLM backend, no query log, no skill-directory refresh.
BUILD_ENV = {"GRAPHIFY_BACKEND": "none", "GRAPHIFY_QUERY_LOG_DISABLE": "1",
             "GRAPHIFY_NO_AUTO_REFRESH": "1"}


class GraphError(Exception):
    def __init__(self, code, message, exit_code=1):
        super().__init__(message)
        self.code, self.message, self.exit_code = code, message, exit_code


def _iso(ts=None):
    moment = (datetime.datetime.fromtimestamp(ts, datetime.timezone.utc) if ts is not None
              else datetime.datetime.now(datetime.timezone.utc))
    return moment.isoformat(timespec="seconds").replace("+00:00", "Z")


def _state_dir(run_dir):
    return pathlib.Path(run_dir) / "graph"


def _read_json(path):
    try:
        return json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _write_json(path, data):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.tmp{os.getpid()}")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, ValueError, TypeError):
        return False


def _log_tail(path):
    try:
        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - LOG_TAIL_BYTES))
            return handle.read().decode("utf-8", errors="replace")
    except OSError:
        return ""


def graph_summary(working_dir):
    """What graphify-out/graph.json in this folder holds, read without graphify."""
    if not working_dir:
        return {"exists": False, "path": None}
    path = pathlib.Path(working_dir) / GRAPH_DIR / GRAPH_FILE
    if path.is_symlink() or not path.is_file():
        return {"exists": False, "path": str(path)}
    doc = _read_json(path)
    if not isinstance(doc, dict):
        return {"exists": True, "path": str(path), "readable": False,
                "builtAt": _iso(path.stat().st_mtime)}
    meta = doc.get("graph") if isinstance(doc.get("graph"), dict) else {}
    nodes = doc.get("nodes") if isinstance(doc.get("nodes"), list) else []
    links = doc.get("links", doc.get("edges"))
    communities = {n.get("community") for n in nodes
                   if isinstance(n, dict) and n.get("community") is not None}
    return {"exists": True, "path": str(path), "readable": True,
            "builtAt": _iso(path.stat().st_mtime),
            "nodes": len(nodes), "edges": len(links) if isinstance(links, list) else 0,
            "communities": len(communities),
            "graphifyVersion": meta.get("graphify_version")}


def build_record(run_dir):
    """The last build of this run, with a running build that died marked failed."""
    record = _read_json(_state_dir(run_dir) / "build.json") or {"state": "idle"}
    if record.get("state") == "running" and not _alive(record.get("pid")):
        record.update(state="failed", error="the build process ended without reporting")
    record.pop("pid", None)
    if record.get("state") in ("running", "failed", "succeeded"):
        record["logTail"] = _log_tail(_state_dir(run_dir) / "build.log")
    return record


def status(run_dir, working_dir, executable, connector):
    return {"workingDir": working_dir, "installed": executable is not None,
            "executable": executable, "graph": graph_summary(working_dir),
            "build": build_record(run_dir), "connector": connector,
            "setup": 'uv tool install "graphifyy[mcp]==0.9.105"'}


def start_build(run_dir, working_dir, executable, controller, run_id):
    """Start a background build; return immediately. One build per run at a time."""
    if os.environ.get("FDE_RUN_ID", "").strip():
        raise GraphError("operator-only", "building a graph is the operator's decision: it writes graphify-out/ into the "
                         "working folder; start it from the FDE console or a terminal: "
                         f"fde graph {run_id} --build", 6)
    if not working_dir or not pathlib.Path(working_dir).is_dir():
        raise GraphError("no-working-folder", "this run has no working folder; choose one "
                         "first (Session tab, or: fde workdir <run-id> <folder>)", 3)
    if executable is None:
        raise GraphError("not-installed", 'graphify is not installed; run: '
                         'uv tool install "graphifyy[mcp]==0.9.105"', 3)
    current = build_record(run_dir)
    if current.get("state") == "running":
        raise GraphError("busy", "a graph build is already running for this run", 5)
    state = _state_dir(run_dir)
    state.mkdir(parents=True, exist_ok=True)
    log = open(state / "build.log", "wb")
    try:
        child = subprocess.Popen(
            [sys.executable, str(controller), "graph", run_id, "--worker"],
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            start_new_session=True, close_fds=True)
    finally:
        log.close()
    record = {"state": "running", "pid": child.pid, "startedAt": _iso(),
              "workingDir": working_dir, "command": [executable, "update", working_dir]}
    _write_json(state / "build.json", record)
    return record


def run_worker(run_dir, working_dir, executable):
    """The detached half of a build: run graphify and record how it ended."""
    state = _state_dir(run_dir)
    record = _read_json(state / "build.json") or {}
    env = {**os.environ, **BUILD_ENV}
    env.pop("FDE_RUN_ID", None)
    try:
        completed = subprocess.run([executable, "update", working_dir], cwd=working_dir,
                                   env=env, stdin=subprocess.DEVNULL,
                                   timeout=BUILD_TIMEOUT_SECONDS)
        code, error = completed.returncode, None
    except subprocess.TimeoutExpired:
        code, error = None, f"timed out after {BUILD_TIMEOUT_SECONDS} seconds"
    except OSError as exc:
        code, error = None, str(exc)
    record.update(state="succeeded" if code == 0 else "failed", finishedAt=_iso(),
                  exitCode=code)
    if error:
        record["error"] = error
    record.pop("pid", None)
    _write_json(state / "build.json", record)
    return record
