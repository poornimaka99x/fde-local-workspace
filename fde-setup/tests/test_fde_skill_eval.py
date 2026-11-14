"""SkillEvaluator integration: keyless, pinned, advisory.

A fake SkillEvaluator stands in for the real one, so these tests never touch
the network. It records the argv and environment it was given and writes a
Tier 1 report shaped like upstream v0.8.0's.
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "claude-shared" / "lib"))
sys.path.insert(0, str(ROOT / "tests"))
import fde_skill_eval as se            # noqa: E402
from test_fde_plugins import PluginTestCase, cap  # noqa: E402

FAKE = textwrap.dedent('''\
    #!/usr/bin/env python3
    import json, os, pathlib, sys
    argv = sys.argv[1:]
    out = pathlib.Path(argv[argv.index("-o") + 1])
    skill = pathlib.Path(argv[1])
    log = os.environ.get("FAKE_SE_LOG")
    if log:
        with open(log, "a") as handle:
            handle.write(json.dumps({"argv": argv, "env": sorted(os.environ)}) + "\\n")
    mode = os.environ.get("FAKE_SE_MODE", "clean")
    if mode == "noreport":
        sys.exit(3)
    if mode == "mutate":
        (skill / "INJECTED.md").write_text("x")
    secret = "SECRET" in (skill / "SKILL.md").read_text()
    results = [
        {"validator": "Schema & Repository Governance", "status": "failed", "incomplete_scans": [],
         "findings": [{"severity": "high", "check_name": "author_missing",
                       "message": "Author not specified in metadata"}]},
        {"validator": "Secrets Detection", "status": "failed" if secret else "passed",
         "incomplete_scans": [],
         "findings": [{"severity": "critical", "check_name": "gitleaks", "message": "API key",
                       "file_path": str(skill / "SKILL.md"), "line_number": 3}] if secret else []},
        {"validator": "Security Scan",
         "status": "incomplete" if mode in ("incomplete", "partialref") else "passed",
         "incomplete_scans": ["skillspector"] if mode in ("incomplete", "partialref") else [],
         "legacy": {"errors": [
             "partial: SKILL.md:12 [reference_resolution; reference_missing]" if mode == "partialref"
             else "partial: x [static; analyzer_runtime_error]" if mode == "incomplete" else ""]},
         "findings": []},
        {"validator": "QUALITY", "status": "passed", "incomplete_scans": [],
         "findings": [{"severity": "low", "message": "No examples provided"}]},
    ]
    out.mkdir(parents=True, exist_ok=True)
    (out / "skillevaluator-tier1.json").write_text(json.dumps({
        "overall_status": "failed", "incomplete_scans": [],
        "quality_summary": [{"skill_name": skill.name, "overall_score": 64.0 if secret else 86.5,
                             "grade": "D" if secret else "B"}],
        "results": results}))
    sys.exit(1)
''')


def write_fake(directory):
    path = Path(directory) / "fake-skillevaluator"
    path.write_text(FAKE, encoding="utf-8")
    path.chmod(0o755)
    return f"{sys.executable} {path}"


def skill(root, name, body="A test skill."):
    directory = Path(root) / name
    directory.mkdir(parents=True)
    (directory / "SKILL.md").write_text(f"---\nname: {name}\ndescription: x\n---\n\n{body}\n")
    return directory


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.log = self.root / "calls.jsonl"
        self.env = {"PATH": os.environ.get("PATH", ""), se.COMMAND_ENV: write_fake(self.root),
                    "FAKE_SE_LOG": str(self.log), "HTTPS_PROXY": "http://proxy:1",
                    "NVIDIA_API_KEY": "nvapi-x", "OPENAI_API_KEY": "sk-x",
                    "SKILL_EVAL_LLM_PROVIDER": "nv_build", "SKILLSPECTOR_PROVIDER": "openai"}

    def tearDown(self):
        self.tmp.cleanup()

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def test_the_pinned_tool_is_an_exact_upstream_commit_not_pypi(self):
        command, source = se.resolve_command({"PATH": os.environ.get("PATH", "")}) \
            if shutil.which("uvx") else (None, None)
        self.assertRegex(se.PINNED_COMMIT, r"^[0-9a-f]{40}$")
        self.assertIn(f"git+{se.UPSTREAM_URL}@{se.PINNED_COMMIT}", se.pinned_spec())
        if command:
            self.assertEqual(source, "pinned")
            self.assertIn(se.pinned_spec(), command)

    def test_no_uv_and_no_override_is_a_clear_error(self):
        with self.assertRaises(se.SkillEvalError) as caught:
            se.resolve_command({"PATH": str(self.root / "empty")})
        self.assertEqual(caught.exception.code, "skillevaluator-unavailable")

    def test_always_keyless_credentials_never_reach_the_evaluator(self):
        skill(self.root / "skills", "alpha")
        se.evaluate([self.root / "skills"], self.root / "out", environ=self.env)
        (call,) = self.calls()
        self.assertIn("--no-llm", call["argv"])
        for name in ("NVIDIA_API_KEY", "OPENAI_API_KEY", "SKILL_EVAL_LLM_PROVIDER",
                     "SKILLSPECTOR_PROVIDER"):
            self.assertNotIn(name, call["env"])
        self.assertIn("HTTPS_PROXY", call["env"])

    def test_rollback_copies_and_dependencies_are_not_scored(self):
        tree = self.root / "plugins"
        skill(tree / "p" / "skills", "alpha")
        skill(tree / "p" / ".versions", "old")
        skill(tree / "p" / "node_modules", "dep")
        summary = se.evaluate([tree], self.root / "out", base=tree, environ=self.env)
        self.assertEqual([s["name"] for s in summary["skills"]], ["p/skills/alpha"])

    def test_governance_failures_are_not_security_findings(self):
        skill(self.root / "s", "alpha")
        summary = se.evaluate([self.root / "s"], self.root / "out", environ=self.env)
        (entry,) = summary["skills"]
        self.assertEqual(entry["security"], "clean")
        self.assertEqual(entry["governanceFindings"], 1)
        self.assertEqual(entry["score"], 86.5)
        self.assertTrue(entry["meetsMinScore"])
        self.assertFalse(se.needs_attention(summary))

    def test_a_secret_is_a_security_finding_with_its_location(self):
        skill(self.root / "s", "leaky", body="token SECRET")
        summary = se.evaluate([self.root / "s"], self.root / "out", environ=self.env)
        (entry,) = summary["skills"]
        self.assertEqual(entry["security"], "findings")
        self.assertEqual(entry["securityFindings"][0]["severity"], "critical")
        self.assertFalse(entry["meetsMinScore"])
        self.assertTrue(se.needs_attention(summary))

    def test_an_incomplete_scan_is_never_reported_clean(self):
        skill(self.root / "s", "alpha")
        env = dict(self.env, FAKE_SE_MODE="incomplete")
        (entry,) = se.evaluate([self.root / "s"], self.root / "out", environ=env)["skills"]
        self.assertEqual(entry["security"], "incomplete")
        self.assertIn("skillspector", entry["incompleteScans"])
        self.assertEqual(entry["incompleteReasons"], ["analyzer_runtime_error"])

    def test_a_finding_is_not_hidden_by_an_unfinished_scan(self):
        skill(self.root / "s", "leaky", body="SECRET")
        env = dict(self.env, FAKE_SE_MODE="incomplete")
        (entry,) = se.evaluate([self.root / "s"], self.root / "out", environ=env)["skills"]
        self.assertEqual(entry["security"], "findings")
        self.assertIn("skillspector", entry["incompleteScans"])

    def test_unresolved_path_mentions_are_partial_not_clean_and_not_failed(self):
        skill(self.root / "s", "alpha")
        env = dict(self.env, FAKE_SE_MODE="partialref")
        summary = se.evaluate([self.root / "s"], self.root / "out", environ=env)
        (entry,) = summary["skills"]
        self.assertEqual(entry["security"], "partial-references")
        self.assertEqual(entry["incompleteReasons"], ["reference_missing"])
        self.assertEqual(summary["totals"]["securityPartialReferences"], 1)
        self.assertFalse(se.needs_attention(summary))

    def test_a_missing_report_is_an_error_not_a_pass(self):
        skill(self.root / "s", "alpha")
        env = dict(self.env, FAKE_SE_MODE="noreport")
        summary = se.evaluate([self.root / "s"], self.root / "out", environ=env)
        self.assertEqual(summary["skills"][0]["state"], "error")
        self.assertEqual(summary["totals"]["errors"], 1)


class CommandAndImportTest(PluginTestCase):
    def setUp(self):
        super().setUp()
        self.env[se.COMMAND_ENV] = write_fake(self.home)

    def test_skills_eval_is_advisory_unless_strict(self):
        target = skill(self.home / "mine", "leaky", body="SECRET")
        out = self.home / "report"
        result = self.fde("skills", "eval", str(target.parent), "--out", str(out), "--json")
        summary = json.loads(result.stdout)
        self.assertTrue(summary["advisory"])
        self.assertEqual(summary["totals"]["securityFindings"], 1)
        self.assertTrue((out / "fde-skill-eval.json").is_file())
        self.fde("skills", "eval", str(target.parent), "--out", str(out), "--strict", expected=1)

    def test_import_records_the_evaluation_and_does_not_block_on_findings(self):
        source = self.candidate("acme")
        (source / "skills" / "alpha" / "SKILL.md").write_text("---\nname: alpha\n---\nSECRET\n")
        summary = json.loads(self.fde("plugins", "add", str(source), "--skill-eval", "--json").stdout)
        self.assertEqual(summary["skillEvaluation"]["totals"]["securityFindings"], 1)
        lock = cap.load_plugin_lock(self.plugins / "acme")
        self.assertTrue(lock["skillEvaluation"]["advisory"])
        self.assertEqual(lock["skillEvaluation"]["skills"][0]["security"], "findings")
        verified = json.loads(self.fde("plugins", "verify", "acme", "--json").stdout)
        self.assertEqual(verified["results"][0]["state"], "valid")

    def test_an_unavailable_evaluator_does_not_block_an_import(self):
        self.env.pop(se.COMMAND_ENV)
        self.env["PATH"] = str(Path(sys.executable).parent) + os.pathsep + "/usr/bin:/bin"
        if shutil.which("uvx", path=self.env["PATH"]):
            self.skipTest("uvx is on the minimal PATH")
        source = self.candidate("acme")
        summary = json.loads(self.fde("plugins", "add", str(source), "--skill-eval", "--json").stdout)
        self.assertEqual(summary["skillEvaluation"]["state"], "unavailable")
        self.assertTrue((self.plugins / "acme").is_dir())

    def test_an_evaluator_that_changes_the_tree_stops_the_import(self):
        self.env["FAKE_SE_MODE"] = "mutate"
        source = self.candidate("acme")
        self.fde("plugins", "add", str(source), "--skill-eval", expected=2)
        self.assertFalse((self.plugins / "acme").exists())

    def test_without_the_flag_nothing_is_evaluated(self):
        self.env["FAKE_SE_LOG"] = str(self.home / "calls.jsonl")
        source = self.candidate("acme")
        summary = json.loads(self.fde("plugins", "add", str(source), "--json").stdout)
        self.assertNotIn("skillEvaluation", summary)
        self.assertFalse((self.home / "calls.jsonl").exists())


if __name__ == "__main__":
    unittest.main()
