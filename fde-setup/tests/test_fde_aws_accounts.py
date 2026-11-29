#!/usr/bin/env python3
"""Named AWS accounts: registry, profile detection, verification, selection and
run-scoped rendering. No test calls AWS; `aws` and `uvx` are stubs.

  python3 -m unittest discover -s tests -p 'test_fde_aws_accounts.py'
"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIB = ROOT / "claude-shared" / "lib"
CATALOG = ROOT / "claude-shared" / "mcp" / "mcp-servers.json"
MCP_SYNC = ROOT / "claude-shared" / "bin" / "mcp-sync"
sys.path.insert(0, str(LIB))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import fde_aws_accounts as aws  # noqa: E402
from test_fde import FDETest  # noqa: E402

AWS_CONFIG = """
[default]
region = eu-west-1

[profile acme-prod-ro]
sso_session = acme
sso_account_id = 111122223333
sso_role_name = ReadOnly
region = eu-west-1

[profile acme-dev-keys]
region = eu-west-1

[profile acme-assume]
role_arn = arn:aws:iam::444455556666:role/Deploy
source_profile = acme-dev-keys

[sso-session acme]
sso_start_url = https://acme.awsapps.com/start
"""
AWS_CREDENTIALS = """
[acme-dev-keys]
aws_access_key_id = AKIAEXAMPLEEXAMPLE00
aws_secret_access_key = not-a-real-secret-value
"""
PROD = {"authType": "sso", "awsProfile": "acme-prod-ro", "operationRegion": "eu-west-1",
        "expectedAccountId": "111122223333", "expectedRoleName": "ReadOnly",
        "label": "ACME prod (read-only)"}
DEV = {"authType": "iam-user", "awsProfile": "acme-dev-keys", "operationRegion": "eu-west-1",
       "expectedAccountId": "777788889999"}


class Completed:
    def __init__(self, returncode=0, stdout="", stderr=""):
        self.returncode, self.stdout, self.stderr = returncode, stdout, stderr


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        (root / "config").write_text(AWS_CONFIG)
        (root / "credentials").write_text(AWS_CREDENTIALS)
        self.saved = {k: os.environ.get(k) for k in
                      ("FDE_AWS_ACCOUNTS_FILE", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE")}
        os.environ["FDE_AWS_ACCOUNTS_FILE"] = str(root / "aws-accounts.json")
        os.environ["AWS_CONFIG_FILE"] = str(root / "config")
        os.environ["AWS_SHARED_CREDENTIALS_FILE"] = str(root / "credentials")
        self.root = root

    def tearDown(self):
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()


class TestRegistry(LibraryTest):
    def test_add_list_and_remove_keep_profile_names_only(self):
        aws.add("acme-prod", PROD)
        aws.add("acme-dev", DEV)
        names = [entry["name"] for entry in aws.describe()]
        self.assertEqual(names, ["acme-dev", "acme-prod"])
        stored = (self.root / "aws-accounts.json").read_text()
        self.assertNotIn("AKIA", stored)
        self.assertNotIn("secret", stored)
        self.assertEqual(oct((self.root / "aws-accounts.json").stat().st_mode & 0o777), "0o600")
        aws.remove("acme-dev")
        self.assertEqual([e["name"] for e in aws.describe()], ["acme-prod"])

    def test_bad_entries_are_refused(self):
        for name, change, code in (
                ("Bad Name", {}, "invalid-name"),
                ("ok", {"authType": "keys"}, "invalid-auth-type"),
                ("ok", {"awsProfile": "has space"}, "invalid-profile"),
                ("ok", {"operationRegion": "europe"}, "invalid-region"),
                ("ok", {"expectedAccountId": "12345"}, "invalid-account-id")):
            with self.assertRaises(aws.AwsAccountError) as caught:
                aws.add(name, {**PROD, **change})
            self.assertEqual(caught.exception.code, code)

    def test_a_duplicate_needs_replace(self):
        aws.add("acme-prod", PROD)
        with self.assertRaises(aws.AwsAccountError):
            aws.add("acme-prod", PROD)
        aws.add("acme-prod", {**PROD, "operationRegion": "us-east-1"}, replace=True)
        self.assertEqual(aws.get("acme-prod")["operationRegion"], "us-east-1")


class TestProfiles(LibraryTest):
    def test_profile_kinds_are_detected_without_reading_values(self):
        profiles = aws.local_profiles()
        self.assertEqual(profiles["acme-prod-ro"]["kind"], "sso")
        self.assertEqual(profiles["acme-dev-keys"]["kind"], "iam-user")
        self.assertEqual(profiles["acme-assume"]["kind"], "assume-role")
        self.assertNotIn("acme", profiles)  # an sso-session is not a profile
        self.assertNotIn("AKIA", json.dumps(profiles))

    def test_a_missing_or_mismatched_profile_is_named(self):
        missing = aws.validate_entry("x", {**PROD, "awsProfile": "nope"})
        self.assertIn("aws configure sso --profile nope", aws.profile_problem(missing))
        wrong = aws.validate_entry("x", {**PROD, "awsProfile": "acme-dev-keys"})
        self.assertIn("not an SSO profile", aws.profile_problem(wrong))
        keys = aws.validate_entry("x", {**DEV, "awsProfile": "acme-prod-ro"})
        self.assertIn("not an IAM-user", aws.profile_problem(keys))
        self.assertIsNone(aws.profile_problem(aws.validate_entry("x", PROD)))


class TestVerify(LibraryTest):
    def test_matching_identity_verifies_and_is_recorded(self):
        aws.add("acme-prod", PROD)
        arn = ("arn:aws:sts::111122223333:assumed-role/"
               "AWSReservedSSO_ReadOnly_0123456789abcdef/poornima")
        calls = []

        def runner(argv, **kwargs):
            calls.append(argv)
            return Completed(stdout=json.dumps({"Account": "111122223333", "Arn": arn}))
        result = aws.verify("acme-prod", runner=runner)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["role"], "ReadOnly")
        self.assertIn("--profile", calls[0])
        self.assertTrue(aws.get("acme-prod")["lastVerification"]["ok"])

    def test_a_different_account_fails_loudly(self):
        aws.add("acme-dev", DEV)
        arn = "arn:aws:iam::123456789012:user/ci/deployer"
        result = aws.verify("acme-dev", runner=lambda argv, **kw: Completed(
            stdout=json.dumps({"Account": "123456789012", "Arn": arn})))
        self.assertFalse(result["ok"])
        self.assertIn("not the expected 777788889999", result["problems"][0])
        self.assertEqual(result["role"], "deployer")

    def test_an_expired_sso_session_says_how_to_sign_in(self):
        aws.add("acme-prod", PROD)
        result = aws.verify("acme-prod", runner=lambda argv, **kw: Completed(
            returncode=255, stderr="Error when retrieving token from sso: Token has expired"))
        self.assertFalse(result["ok"])
        self.assertEqual(result["hint"], "aws sso login --profile acme-prod-ro")


class TestSelection(LibraryTest):
    def test_run_beats_project_beats_global(self):
        self.assertEqual(aws.selection_for({"awsAccount": "a"}, {"awsAccount": "b"}),
                         ("a", "run"))
        self.assertEqual(aws.selection_for({}, {"awsAccount": "b"}), ("b", "project"))
        self.assertEqual(aws.selection_for({}, {}), (None, "global"))

    def test_overlay_is_only_the_aws_server_fields(self):
        aws.add("acme-prod", PROD)
        values = aws.overlay_values("acme-prod")
        self.assertEqual(sorted(values), sorted(aws.OVERLAY_FIELDS))
        self.assertEqual(values["awsProfile"], "acme-prod-ro")
        self.assertEqual(values["endpointRegion"], "us-east-1")


class TestCommands(FDETest):
    def setUp(self):
        super().setUp()
        self.sb.aws_config.write_text(AWS_CONFIG)
        (self.sb.tmp / "aws-credentials").write_text(AWS_CREDENTIALS)

    def ok(self, *args):
        result = self.sb.fde(*args)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def json(self, *args):
        return json.loads(self.ok(*args, "--json").stdout)

    def add_prod(self):
        self.ok("aws", "account", "add", "acme-prod", "--type", "sso",
                "--profile", "acme-prod-ro", "--region", "eu-west-1",
                "--account-id", "111122223333", "--role", "ReadOnly")

    def test_profiles_and_accounts_list(self):
        self.add_prod()
        profiles = {p["name"]: p["kind"] for p in self.json("aws", "profiles")["profiles"]}
        self.assertEqual(profiles["acme-dev-keys"], "iam-user")
        accounts = self.json("aws", "accounts")["accounts"]
        self.assertEqual(accounts[0]["name"], "acme-prod")
        self.assertIsNone(accounts[0]["profileProblem"])

    def test_project_default_then_run_override(self):
        self.add_prod()
        self.ok("aws", "account", "add", "acme-dev", "--type", "iam-user",
                "--profile", "acme-dev-keys", "--region", "eu-west-1")
        project = self.json("project", "create", "--name", "ACME")["project"]["projectId"]
        self.ok("aws", "use", "acme-prod", "--project", project)
        started = self.ok("start", "ACME-1 deploy on AWS", "--orchestrator", "claude_alt",
                          "--project", project)
        run_id = next(line.split()[1] for line in started.stdout.splitlines()
                      if line.startswith("run "))
        shown = self.json("aws", "show", "--run", run_id)["effective"]
        self.assertEqual(shown, {"account": "acme-prod", "source": "project"})
        self.ok("aws", "use", "acme-dev", "--run", run_id)
        shown = self.json("aws", "show", "--run", run_id)["effective"]
        self.assertEqual(shown, {"account": "acme-dev", "source": "run"})
        brief = self.ok("brief", run_id).stdout
        self.assertIn("AWS account: acme-dev (run) — profile acme-dev-keys", brief)
        self.ok("aws", "use", "none", "--run", run_id)
        self.assertEqual(self.json("aws", "show", "--run", run_id)["effective"]["source"],
                         "project")

    def test_an_account_in_use_is_not_removed_without_force(self):
        self.add_prod()
        project = self.json("project", "create", "--name", "ACME")["project"]["projectId"]
        self.ok("aws", "use", "acme-prod", "--project", project)
        refused = self.sb.fde("aws", "account", "remove", "acme-prod")
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn(f"project {project}", refused.stderr)
        self.ok("aws", "account", "remove", "acme-prod", "--force")

    def test_unknown_account_cannot_be_selected(self):
        project = self.json("project", "create", "--name", "ACME")["project"]["projectId"]
        refused = self.sb.fde("aws", "use", "nope", "--project", project)
        self.assertEqual(refused.returncode, 4)
        self.assertIn("no AWS account named 'nope'", refused.stderr)

    def test_verify_uses_the_profile_and_reports_the_identity(self):
        self.add_prod()
        stub = self.sb.bindir / "aws"
        stub.write_text("#!/bin/sh\necho '{\"Account\": \"111122223333\", \"Arn\": "
                        "\"arn:aws:sts::111122223333:assumed-role/"
                        "AWSReservedSSO_ReadOnly_0123456789abcdef/p\"}'\n")
        stub.chmod(0o755)
        result = self.json("aws", "verify", "acme-prod")
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["account"], "111122223333")


class TestRunScopedRendering(unittest.TestCase):
    """mcp-sync --run renders the selected account into that run only."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.shared = self.root / "shared"
        (self.shared / "config").mkdir(parents=True)
        (self.shared / "fde-toolkit/plugins/fde-core").mkdir(parents=True)
        self.runs = self.root / "runs"
        self.projects = self.root / "projects"
        bindir = self.root / "bin"
        bindir.mkdir()
        for tool in ("uvx", "aws"):
            (bindir / tool).write_text("#!/bin/sh\nexit 0\n")
            (bindir / tool).chmod(0o755)
        self.env = {
            **os.environ,
            "HOME": str(self.root / "home"),
            "PATH": f"{bindir}:{os.environ['PATH']}",
            "CLAUDE_SHARED": str(self.shared),
            "FDE_RUNS_DIR": str(self.runs),
            "FDE_PROJECTS_DIR": str(self.projects),
            "FDE_MCP_CATALOG": str(CATALOG),
            "FDE_MCP_USER_CONFIG": str(self.root / "mcp-user-config.json"),
            "FDE_MCP_SECRETS_DIR": str(self.root / "secrets"),
            "FDE_MCP_GENERATED_DIR": str(self.root / "generated"),
            "FDE_MCP_HEALTH_FILE": str(self.root / "health.json"),
            "FDE_AWS_ACCOUNTS_FILE": str(self.root / "aws-accounts.json"),
            "FDE_AGY_BIN": "definitely-not-installed",
        }
        (self.root / "home").mkdir()
        (self.shared / "config" / "agents.json").write_text(json.dumps({"agents": {
            "claude_work": {"kind": "claude", "profile": "work", "label": "Claude work"}}}))
        # Globally the aws server is enabled and verified on a DIFFERENT profile.
        (self.root / "mcp-user-config.json").write_text(json.dumps({
            "schemaVersion": 2, "servers": {"aws": {"enabled": True, "values": {
                "awsProfile": "global-profile", "endpointRegion": "us-east-1",
                "operationRegion": "us-west-2"}}}}))
        (self.root / "health.json").write_text(json.dumps({"schemaVersion": 2, "servers": {
            "aws": {"initialize": 200, "authenticated": True, "outcome": "ok",
                    "tools": [{"name": "aws___search_documentation", "readOnlyHint": True},
                              {"name": "aws___call_aws"}]}}}))
        (self.root / "aws-accounts.json").write_text(json.dumps({
            "schemaVersion": 1, "accounts": {"acme-prod": aws.validate_entry("acme-prod", PROD)}}))

    def tearDown(self):
        self.tmp.cleanup()

    def make_run(self, run_id, manifest_extra=None, project=None):
        run_dir = self.runs / run_id
        (run_dir / "mcp").mkdir(parents=True)
        (run_dir / "roles.json").write_text(json.dumps(
            {"assignments": {"orchestrator": "claude_work", "solutioning": "claude_work"},
             "confirmedAt": "2026-01-01T00:00:00Z"}))
        (run_dir / "plan.json").write_text(json.dumps({"stages": ["solutioning"]}))
        manifest = {"runId": run_id, **(manifest_extra or {})}
        if project:
            (self.projects / project).mkdir(parents=True)
            (self.projects / project / "project.json").write_text(json.dumps(
                {"projectId": project, "awsAccount": "acme-prod"}))
            manifest["projectId"] = project
        (run_dir / "manifest.json").write_text(json.dumps(manifest))
        return run_dir

    def sync(self, run_id):
        result = subprocess.run([sys.executable, str(MCP_SYNC), "--run", run_id],
                                capture_output=True, text=True, env=self.env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def aws_args(self, run_dir):
        path = run_dir / "mcp" / "claude-work.mcp.json"
        if not path.is_file():
            return None
        server = json.loads(path.read_text())["mcpServers"].get("aws")
        return server and server["args"]

    def test_the_project_account_is_rendered_for_its_run(self):
        run_dir = self.make_run("run-p", project="acme-1234")
        self.sync("run-p")
        args = self.aws_args(run_dir)
        self.assertIsNotNone(args)
        self.assertEqual(args[args.index("--profile") + 1], "acme-prod-ro")
        self.assertEqual(args[args.index("--region") + 1], "eu-west-1")
        self.assertIn("--read-only", args)
        effective = json.loads((run_dir / "mcp" / "effective.json").read_text())
        self.assertEqual(effective["awsAccount"]["name"], "acme-prod")
        self.assertEqual(effective["awsAccount"]["source"], "project")
        user = json.loads((self.root / "mcp-user-config.json").read_text())
        self.assertEqual(user["servers"]["aws"]["values"]["awsProfile"], "global-profile")

    def test_no_selection_keeps_the_global_profile(self):
        run_dir = self.make_run("run-g")
        self.sync("run-g")
        args = self.aws_args(run_dir)
        self.assertEqual(args[args.index("--profile") + 1], "global-profile")

    def test_a_removed_account_withholds_the_server_instead_of_falling_back(self):
        run_dir = self.make_run("run-x", {"awsAccount": "deleted-account"})
        result = self.sync("run-x")
        self.assertIsNone(self.aws_args(run_dir))
        self.assertIn("deleted-account", result.stdout)


if __name__ == "__main__":
    unittest.main()
