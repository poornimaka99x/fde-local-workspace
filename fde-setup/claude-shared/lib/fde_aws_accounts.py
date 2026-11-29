"""fde_aws_accounts — named AWS accounts the `aws` MCP server can be pointed at.

An account here is a NAME for an AWS CLI profile that already exists on this
machine, plus what FDE should expect to find behind it. It is never a
credential: SSO tokens live in ~/.aws/sso/cache and IAM-user keys in
~/.aws/credentials, both written by the AWS CLI, and neither is read, copied or
returned by this module. What it reads from those files is which profile names
exist and which KIND of profile each is.

Selection is data on the project and the run:

    run manifest  "awsAccount"  -> wins when set
    project.json  "awsAccount"  -> the default for its runs
    neither                     -> the operator's global `aws` server settings

`overlay_values` turns the chosen account into the `aws` server's userConfig
values, which `mcp-sync --run` renders into that run's own MCP config. The
global configuration is never changed by selecting an account for a run.

Python 3, standard library only.
"""
from __future__ import annotations

import configparser
import datetime as _dt
import json
import os
import pathlib
import re
import subprocess

SCHEMA_VERSION = 1
SERVER = "aws"
AUTH_TYPES = ("sso", "iam-user")
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
PROFILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.@+=-]{0,63}$")
REGION_RE = re.compile(r"^[a-z]{2}(?:-gov|-iso[a-z]?)?-[a-z]+-\d$")
ACCOUNT_ID_RE = re.compile(r"^\d{12}$")
ROLE_RE = re.compile(r"^[A-Za-z0-9+=,.@_-]{1,64}$")
LABEL_MAX = 120
VERIFY_TIMEOUT_SECONDS = 30
# The values this module may set on the aws server. Anything else in its
# userConfig stays the operator's global choice.
OVERLAY_FIELDS = ("awsProfile", "endpointRegion", "operationRegion",
                  "expectedAccountId", "expectedRoleName")


class AwsAccountError(Exception):
    def __init__(self, code, message, hint=None):
        super().__init__(message)
        self.code, self.message, self.hint = code, message, hint


# ------------------------------------------------------------------- paths --

def _home():
    return pathlib.Path(os.environ.get("HOME", pathlib.Path.home()))


def shared_root():
    return pathlib.Path(os.environ.get("CLAUDE_SHARED", _home() / ".claude-shared"))


def accounts_path():
    value = os.environ.get("FDE_AWS_ACCOUNTS_FILE")
    return pathlib.Path(value) if value else shared_root() / "config" / "aws-accounts.json"


def aws_config_path():
    value = os.environ.get("AWS_CONFIG_FILE")
    return pathlib.Path(value).expanduser() if value else _home() / ".aws" / "config"


def aws_credentials_path():
    value = os.environ.get("AWS_SHARED_CREDENTIALS_FILE")
    return pathlib.Path(value).expanduser() if value else _home() / ".aws" / "credentials"


def _now():
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _write_private(path, data):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".tmp{os.getpid()}")
    handle = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(handle, (json.dumps(data, indent=2, sort_keys=True) + "\n").encode("utf-8"))
    finally:
        os.close(handle)
    os.replace(tmp, path)


# ---------------------------------------------------------------- registry --

def load():
    path = accounts_path()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"schemaVersion": SCHEMA_VERSION, "accounts": {}}
    except (OSError, json.JSONDecodeError) as exc:
        raise AwsAccountError("accounts-unreadable", f"{path} could not be read: {exc}",
                              "Fix or remove the file; nothing else depends on it.")
    if not isinstance(raw, dict) or raw.get("schemaVersion") != SCHEMA_VERSION \
            or not isinstance(raw.get("accounts"), dict):
        raise AwsAccountError("accounts-unreadable",
                              f"{path} is not a schema {SCHEMA_VERSION} AWS account file.")
    return raw


def save(doc):
    _write_private(accounts_path(), doc)


def validate_entry(name, entry):
    """A cleaned entry, or AwsAccountError naming the first problem."""
    if not isinstance(name, str) or not NAME_RE.match(name):
        raise AwsAccountError("invalid-name",
                              f"{name!r} is not a usable account name",
                              "Lower-case letters, digits and hyphens, e.g. acme-prod-readonly.")
    auth = entry.get("authType")
    if auth not in AUTH_TYPES:
        raise AwsAccountError("invalid-auth-type",
                              f"authType must be one of {', '.join(AUTH_TYPES)}")
    profile = entry.get("awsProfile")
    if not isinstance(profile, str) or not PROFILE_RE.match(profile):
        raise AwsAccountError("invalid-profile", f"{profile!r} is not an AWS CLI profile name")
    region = entry.get("operationRegion")
    if not isinstance(region, str) or not REGION_RE.match(region):
        raise AwsAccountError("invalid-region", f"{region!r} is not an AWS region")
    endpoint = entry.get("endpointRegion") or "us-east-1"
    if not REGION_RE.match(endpoint):
        raise AwsAccountError("invalid-region", f"{endpoint!r} is not an AWS region")
    account_id = entry.get("expectedAccountId") or ""
    if account_id and not ACCOUNT_ID_RE.match(account_id):
        raise AwsAccountError("invalid-account-id", "an AWS account id is 12 digits")
    role = entry.get("expectedRoleName") or ""
    if role and not ROLE_RE.match(role):
        raise AwsAccountError("invalid-role", f"{role!r} is not an IAM role or user name")
    label = (entry.get("label") or "").strip()[:LABEL_MAX]
    return {"label": label or name, "authType": auth, "awsProfile": profile,
            "operationRegion": region, "endpointRegion": endpoint,
            "expectedAccountId": account_id, "expectedRoleName": role}


def add(name, entry, *, replace=False):
    doc = load()
    clean = validate_entry(name, entry)
    if name in doc["accounts"] and not replace:
        raise AwsAccountError("account-exists", f"an AWS account named '{name}' already exists",
                              "Use update, or remove it first.")
    previous = doc["accounts"].get(name) or {}
    clean["createdAt"] = previous.get("createdAt") or _now()
    clean["updatedAt"] = _now()
    if previous.get("lastVerification"):
        same_target = all(previous.get(k) == clean.get(k)
                          for k in ("awsProfile", "expectedAccountId", "expectedRoleName"))
        if same_target:
            clean["lastVerification"] = previous["lastVerification"]
    doc["accounts"][name] = clean
    save(doc)
    return clean


def remove(name):
    doc = load()
    if name not in doc["accounts"]:
        raise AwsAccountError("unknown-account", f"there is no AWS account named '{name}'")
    entry = doc["accounts"].pop(name)
    save(doc)
    return entry


def get(name, doc=None):
    doc = doc or load()
    entry = doc["accounts"].get(name)
    if entry is None:
        known = ", ".join(sorted(doc["accounts"])) or "none registered"
        raise AwsAccountError("unknown-account", f"there is no AWS account named '{name}'",
                              f"Known: {known}. Add one with: fde aws account add")
    return entry


# ----------------------------------------------------- local AWS CLI profiles --

def _read_ini(path):
    parser = configparser.RawConfigParser(strict=False, interpolation=None)
    try:
        parser.read(path, encoding="utf-8")
    except (OSError, configparser.Error):
        return None
    return parser


def local_profiles():
    """{profile: {"kind": sso|iam-user|assume-role|process|other}}.

    Reads section names and the NAMES of keys only. No value from the
    credentials file leaves this function, and no SSO token is read at all."""
    profiles = {}
    config = _read_ini(aws_config_path())
    if config is not None:
        for section in config.sections():
            if section == "default":
                name = "default"
            elif section.startswith("profile "):
                name = section[len("profile "):].strip()
            else:
                continue  # sso-session, services, ...
            keys = set(config.options(section))
            if keys & {"sso_session", "sso_start_url", "sso_account_id"}:
                kind = "sso"
            elif "role_arn" in keys:
                kind = "assume-role"
            elif "credential_process" in keys:
                kind = "process"
            elif keys & {"aws_access_key_id"}:
                kind = "iam-user"
            else:
                kind = "other"
            profiles[name] = {"kind": kind}
    credentials = _read_ini(aws_credentials_path())
    if credentials is not None:
        for section in credentials.sections():
            if "aws_access_key_id" in set(credentials.options(section)):
                current = profiles.get(section, {}).get("kind")
                if current in (None, "other"):
                    profiles[section] = {"kind": "iam-user"}
    return profiles


def profile_problem(entry, profiles=None):
    """Why this account's profile cannot work as declared, or None."""
    profiles = local_profiles() if profiles is None else profiles
    found = profiles.get(entry["awsProfile"])
    if found is None:
        how = ("aws configure sso --profile " if entry["authType"] == "sso"
               else "aws configure --profile ") + entry["awsProfile"]
        return f"profile '{entry['awsProfile']}' is not configured on this machine; run: {how}"
    if entry["authType"] == "sso" and found["kind"] != "sso":
        return (f"profile '{entry['awsProfile']}' is a {found['kind']} profile, "
                f"not an SSO profile")
    if entry["authType"] == "iam-user" and found["kind"] not in ("iam-user", "process"):
        return (f"profile '{entry['awsProfile']}' is a {found['kind']} profile, "
                f"not an IAM-user (access key) profile")
    return None


# ---------------------------------------------------------------- verify --

def _caller_role(arn):
    """The role or user name an ARN names, or ''."""
    match = re.match(r"^arn:aws[\w-]*:sts::\d{12}:assumed-role/([^/]+)/", arn or "")
    if match:
        name = match.group(1)
        # SSO permission sets surface as AWSReservedSSO_<PermissionSet>_<hash>.
        sso = re.match(r"^AWSReservedSSO_(.+)_[0-9a-f]{16}$", name)
        return sso.group(1) if sso else name
    match = re.match(r"^arn:aws[\w-]*:iam::\d{12}:user/(?:.*/)?([^/]+)$", arn or "")
    return match.group(1) if match else ""


def verify(name, *, runner=subprocess.run):
    """Ask STS who this profile is, compare with what was declared, and record it.

    Returns {"ok", "account", "arn", "role", "problems", "hint", "checkedAt"}.
    The ARN is an identifier, not a secret; no credential is touched."""
    doc = load()
    entry = get(name, doc)
    result = {"ok": False, "account": None, "arn": None, "role": None,
              "problems": [], "hint": None, "checkedAt": _now()}
    problem = profile_problem(entry)
    if problem:
        result["problems"].append(problem)
    else:
        try:
            completed = runner(
                ["aws", "sts", "get-caller-identity", "--profile", entry["awsProfile"],
                 "--region", entry["operationRegion"], "--output", "json"],
                capture_output=True, text=True, timeout=VERIFY_TIMEOUT_SECONDS)
        except FileNotFoundError:
            completed = None
            result["problems"].append("the AWS CLI is not installed on this machine")
            result["hint"] = "brew install awscli"
        except subprocess.TimeoutExpired:
            completed = None
            result["problems"].append("AWS did not answer within "
                                      f"{VERIFY_TIMEOUT_SECONDS}s")
        if completed is not None and completed.returncode != 0:
            stderr = (completed.stderr or "").strip()
            if entry["authType"] == "sso" and re.search(
                    r"sso|token.*(expired|invalid)|refresh", stderr, re.IGNORECASE):
                result["problems"].append("the SSO session has expired or was never started")
                result["hint"] = f"aws sso login --profile {entry['awsProfile']}"
            else:
                result["problems"].append("AWS refused the profile's credentials: "
                                          + stderr.splitlines()[-1][:200] if stderr else
                                          "AWS refused the profile's credentials")
        elif completed is not None:
            try:
                identity = json.loads(completed.stdout or "{}")
            except json.JSONDecodeError:
                identity = {}
            result["account"] = identity.get("Account")
            result["arn"] = identity.get("Arn")
            result["role"] = _caller_role(result["arn"])
            if entry["expectedAccountId"] and result["account"] != entry["expectedAccountId"]:
                result["problems"].append(
                    f"the profile signs in to account {result['account']}, not the expected "
                    f"{entry['expectedAccountId']}")
            if entry["expectedRoleName"] and result["role"] != entry["expectedRoleName"]:
                result["problems"].append(
                    f"the profile acts as '{result['role']}', not the expected "
                    f"'{entry['expectedRoleName']}'")
    result["ok"] = not result["problems"]
    entry["lastVerification"] = {k: result[k] for k in
                                 ("ok", "account", "role", "problems", "hint", "checkedAt")}
    doc["accounts"][name] = entry
    save(doc)
    return result


# -------------------------------------------------------------- selection --

def selection_for(run_manifest=None, project_doc=None):
    """(account name or None, where it came from: run | project | global)."""
    for source, doc in (("run", run_manifest), ("project", project_doc)):
        value = (doc or {}).get("awsAccount")
        if isinstance(value, str) and value:
            return value, source
    return None, "global"


def overlay_values(name, doc=None):
    """The aws server's userConfig values for this account."""
    entry = get(name, doc)
    return {field: entry.get(field, "") for field in OVERLAY_FIELDS}


def describe(doc=None, profiles=None):
    """Every account with its profile check, for `fde aws accounts --json` and the console."""
    doc = doc or load()
    profiles = local_profiles() if profiles is None else profiles
    out = []
    for name in sorted(doc["accounts"]):
        entry = dict(doc["accounts"][name])
        entry["name"] = name
        entry["profileProblem"] = profile_problem(entry, profiles)
        out.append(entry)
    return out
