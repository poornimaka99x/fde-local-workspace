"""Graphify code graphs of a run's working folder: status and operator builds.

A stub `graphify` on the sandbox PATH stands in for the real tool and records
the environment it was given, so the build's code-only settings are checked.

  python3 -m unittest discover -s tests -p 'test_fde_graph.py'
"""
import json
import time
import unittest

from test_fde_projects import ProjectTest

STUB = """#!/usr/bin/env python3
import json, os, pathlib, sys
root = pathlib.Path(sys.argv[2])
out = root / "graphify-out"
out.mkdir(exist_ok=True)
(out / "env.json").write_text(json.dumps({k: os.environ.get(k) for k in (
    "GRAPHIFY_BACKEND", "GRAPHIFY_QUERY_LOG_DISABLE", "FDE_RUN_ID")}))
(out / "graph.json").write_text(json.dumps({
    "graph": {"graphify_version": "0.9.105"},
    "nodes": [{"id": "a", "community": 0}, {"id": "b", "community": 1}],
    "links": [{"source": "a", "target": "b"}]}))
print("graph written")
"""


class TestRunGraph(ProjectTest):
    def run_with_folder(self):
        result = self.sb.fde("start", "--json", "--orchestrator", "work",
                             "--workdir", str(self.sb.repo), "--", "map the code")
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)["run"]["runId"]

    def install_stub(self):
        stub = self.sb.bindir / "graphify"
        stub.write_text(STUB)
        stub.chmod(0o755)

    def wait_for_build(self, run_id):
        for _ in range(100):
            status = self.json_of("graph", run_id)
            if status["build"]["state"] != "running":
                return status
            time.sleep(0.1)
        self.fail("the build never finished")

    def test_status_reports_missing_tool_and_graph(self):
        run_id = self.run_with_folder()
        status = self.json_of("graph", run_id)
        self.assertFalse(status["graph"]["exists"])
        self.assertEqual(status["build"]["state"], "idle")
        self.assertIn("graphifyy[mcp]==0.9.105", status["setup"])
        self.assertIn("state", status["connector"])
        connector = status["connector"]
        self.assertIn("research", connector["eligibleRoles"])
        if connector["state"] != "available":
            self.assertIn(connector["fix"], ("roles", "plan", "profile", "mcp"))

    def test_operator_build_is_code_only_and_recorded(self):
        self.install_stub()
        run_id = self.run_with_folder()
        started = self.sb.fde("graph", run_id, "--build", "--json")
        self.assertEqual(started.returncode, 0, started.stderr)
        status = self.wait_for_build(run_id)
        self.assertEqual(status["build"]["state"], "succeeded", status["build"])
        self.assertEqual(status["build"]["exitCode"], 0)
        self.assertEqual((status["graph"]["nodes"], status["graph"]["edges"],
                          status["graph"]["communities"]), (2, 1, 2))
        env = json.loads((self.sb.repo / "graphify-out" / "env.json").read_text())
        self.assertEqual(env, {"GRAPHIFY_BACKEND": "none",
                               "GRAPHIFY_QUERY_LOG_DISABLE": "1", "FDE_RUN_ID": None})
        events = [e["event"] for e in self.json_of("status", run_id)["events"]["items"]]
        self.assertIn("graph.build", events)
        self.assertIn("graph.built", events)

    def test_a_session_may_read_but_not_build(self):
        self.install_stub()
        run_id = self.run_with_folder()
        refused = self.sb.fde("graph", run_id, "--build", FDE_RUN_ID=run_id)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("operator", refused.stderr)
        self.assertFalse((self.sb.repo / "graphify-out").exists())
        self.assertEqual(self.sb.fde("graph", run_id, FDE_RUN_ID=run_id).returncode, 0)

    def test_build_needs_a_working_folder_and_the_tool(self):
        result = self.sb.fde("start", "--json", "--orchestrator", "work", "--", "x")
        run_id = json.loads(result.stdout)["run"]["runId"]
        self.install_stub()
        refused = self.sb.fde("graph", run_id, "--build")
        self.assertIn("no working folder", refused.stderr)
        (self.sb.bindir / "graphify").unlink()
        run_id = self.run_with_folder()
        refused = self.sb.fde("graph", run_id, "--build")
        self.assertIn("not installed", refused.stderr)


if __name__ == "__main__":
    unittest.main()
