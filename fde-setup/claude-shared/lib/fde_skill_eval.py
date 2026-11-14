"""fde_skill_eval — advisory skill checks with NVIDIA SkillEvaluator.

SkillEvaluator (https://github.com/NVIDIA/SkillEvaluator, Apache-2.0,
experimental) scores an Agent Skills folder and scans it for secrets, PII,
risky code and smuggled Unicode. FDE uses only its keyless Tier 1 path:

    skillevaluator tier1 <skill> --no-llm -r json

Three rules hold here, and the tests hold them:

  Keyless and local. `--no-llm` is always passed and every model/provider
  credential is removed from the child environment, so no skill text is sent
  to a model provider. The first run downloads the pinned tool and its pinned
  scanners; after that it works from the uv cache.

  Pinned. The tool is fetched from an exact upstream commit, never "latest"
  and never the unrelated `skillevaluator` placeholder on PyPI.

  Advisory. A score, a finding or a failed scan is reported and recorded. It
  never authorizes, refuses or activates anything. Approval decisions stay
  where they are. A clean result says the skill TEXT passed static checks; it
  says nothing about how any client or session behaves.

Upstream marks catalogue-governance findings (missing author, NVIDIA section
names) as failures. Those are publication rules for NVIDIA's catalogue, so FDE
keeps them apart from security findings and from the quality score.

Python 3, standard library only.
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import pathlib
import re
import shlex
import shutil
import subprocess
import tempfile

SCHEMA_VERSION = 1

UPSTREAM_URL = "https://github.com/NVIDIA/SkillEvaluator"
PINNED_TAG = "v0.8.0"
PINNED_COMMIT = "8149356e4476a1497fb334727f13f699c6fa6ba5"
PYTHON_VERSION = "3.13"
DEFAULT_MIN_SCORE = 70
DEFAULT_TIMEOUT_SECONDS = 600
REPORT_NAME = "skillevaluator-tier1.json"

# Set to a command line (shlex-split) to use a different SkillEvaluator, e.g.
# a local checkout: "uv run --directory /path/SkillEvaluator skillevaluator".
COMMAND_ENV = "FDE_SKILLEVALUATOR_CMD"

# Upstream Tier 1 validators whose findings are security findings.
SECURITY_VALIDATORS = frozenset({
    "Security Scan", "Secrets Detection", "PII Scan", "Code Risk Analysis",
    "Unicode Smuggling Detection", "Dependency Vulnerability Audit",
    "Code Integrity & Hygiene",
})
BLOCKING_SEVERITIES = ("critical", "high")

# SkillSpector marks a scan "partial" when a skill names a path it cannot open
# inside the skill folder (often a mention of a repository doc). Everything
# else in that scan ran, so FDE reports it as its own state rather than as a
# scanner failure. Any other reason stays "incomplete".
_REASON_RE = re.compile(r"\[[a-z_]+; ([a-z_]+)")
REFERENCE_ONLY_REASONS = frozenset({"reference_missing"})

# Never handed to the evaluator: model-provider credentials and selectors. If
# any of these reached it, upstream would switch its LLM checks on.
_STRIPPED_ENV_PREFIXES = ("SKILL_EVAL_", "SKILLSPECTOR_", "NVIDIA_", "OPENAI_", "ANTHROPIC_",
                          "AZURE_OPENAI", "GEMINI_", "GOOGLE_API", "OPENROUTER_", "HF_")
_STRIPPED_ENV_NAMES = frozenset({"NGC_API_KEY", "LITELLM_API_KEY", "OLLAMA_HOST"})

BOUNDARY = ("Advisory static checks of skill text (SkillEvaluator Tier 1, --no-llm). "
            "They do not prove agent behaviour or that any client enforces a permission.")


class SkillEvalError(Exception):
    def __init__(self, code, message, detail=None):
        super().__init__(message)
        self.code, self.message, self.detail = code, message, detail


def _now():
    return _dt.datetime.now(_dt.timezone.utc).astimezone().isoformat(timespec="seconds")


# --------------------------------------------------------------- the tool --

def pinned_spec():
    return f"skillevaluator[security] @ git+{UPSTREAM_URL}@{PINNED_COMMIT}"


def resolve_command(environ=None):
    """The command that runs SkillEvaluator, and where it came from."""
    environ = os.environ if environ is None else environ
    override = (environ.get(COMMAND_ENV) or "").strip()
    if override:
        return shlex.split(override), "override"
    uvx = shutil.which("uvx", path=environ.get("PATH"))
    if not uvx:
        raise SkillEvalError(
            "skillevaluator-unavailable", "SkillEvaluator needs uv (uvx), which is not on PATH.",
            detail=f"Install uv (https://docs.astral.sh/uv/) or set {COMMAND_ENV}.")
    return [uvx, "--quiet", "--python", PYTHON_VERSION, "--from", pinned_spec(),
            "skillevaluator"], "pinned"


def tool_record(source):
    return {"name": "skillevaluator", "url": UPSTREAM_URL, "tag": PINNED_TAG,
            "commit": PINNED_COMMIT if source == "pinned" else None, "source": source,
            "mode": "tier1 --no-llm"}


def child_environment(environ=None):
    environ = os.environ if environ is None else environ
    return {name: value for name, value in environ.items()
            if name not in _STRIPPED_ENV_NAMES
            and not name.startswith(_STRIPPED_ENV_PREFIXES)}


# ----------------------------------------------------------------- skills --

def discover_skills(paths):
    """Every directory holding a SKILL.md under the given paths, once each.

    Rollback copies (`.versions`) and dependency folders are not skills anyone
    is using, so they are not scored.
    """
    found = {}
    for raw in paths:
        root = pathlib.Path(raw)
        if root.is_symlink():
            continue
        if (root / "SKILL.md").is_file():
            found[str(root.resolve())] = root
            continue
        if not root.is_dir():
            raise SkillEvalError("not-a-skill-path", f"{root} is neither a skill nor a directory.")
        for current, directories, names in os.walk(root, followlinks=False):
            directories[:] = sorted(d for d in directories
                                    if d not in (".versions", "node_modules", ".git", "__pycache__")
                                    and not (pathlib.Path(current) / d).is_symlink())
            if "SKILL.md" in names:
                here = pathlib.Path(current)
                found[str(here.resolve())] = here
    return [found[key] for key in sorted(found)]


def _skill_label(skill_dir, base=None):
    skill_dir = pathlib.Path(skill_dir)
    if base is not None:
        try:
            return str(skill_dir.resolve().relative_to(pathlib.Path(base).resolve()))
        except ValueError:
            pass
    return skill_dir.name


# ----------------------------------------------------------- summarising --

def summarise_report(report, *, min_score=DEFAULT_MIN_SCORE):
    """FDE's reading of one upstream Tier 1 report."""
    quality = (report.get("quality_summary") or [{}])[0] or {}
    score = quality.get("overall_score")
    security, governance, quality_count = [], 0, 0
    reasons = set()
    incomplete = list(report.get("incomplete_scans") or [])
    for result in report.get("results") or []:
        validator = result.get("validator")
        incomplete.extend(result.get("incomplete_scans") or [])
        if validator in SECURITY_VALIDATORS:
            if result.get("status") == "incomplete":
                if validator not in incomplete:
                    incomplete.append(validator)
                errors = ((result.get("legacy") or {}).get("errors") or [])
                found = {m for text in errors for m in _REASON_RE.findall(str(text))}
                reasons |= found or {"unknown"}
            for finding in result.get("findings") or []:
                if str(finding.get("severity", "")).lower() in BLOCKING_SEVERITIES:
                    security.append({"validator": validator,
                                     "severity": finding.get("severity"),
                                     "check": finding.get("check_name"),
                                     "message": finding.get("message"),
                                     "file": finding.get("file_path"),
                                     "line": finding.get("line_number")})
        elif validator in ("QUALITY", "SCRIPT_LINT"):
            quality_count += len(result.get("findings") or [])
        else:
            governance += len(result.get("findings") or [])
    # A finding outranks an unfinished scan: what was found is still found.
    if security:
        security_state = "findings"
    elif incomplete and reasons and reasons <= REFERENCE_ONLY_REASONS:
        security_state = "partial-references"
    elif incomplete:
        security_state = "incomplete"
    else:
        security_state = "clean"
    return {
        "score": score, "grade": quality.get("grade"),
        "meetsMinScore": None if score is None else score >= min_score,
        "security": security_state, "securityFindings": security,
        "incompleteScans": sorted(set(incomplete)),
        "incompleteReasons": sorted(reasons),
        "qualityFindings": quality_count, "governanceFindings": governance,
        "upstreamStatus": report.get("overall_status"),
    }


# --------------------------------------------------------------- running --

def evaluate_skill(skill_dir, out_dir, *, command, min_score=DEFAULT_MIN_SCORE,
                   timeout=DEFAULT_TIMEOUT_SECONDS, environ=None):
    out_dir = pathlib.Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    argv = [*command, "tier1", str(skill_dir), "--no-llm", "--min-score", str(min_score),
            "-r", "json", "-o", str(out_dir)]
    entry = {"skill": str(skill_dir), "report": None}
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout,
                              env=child_environment(environ), stdin=subprocess.DEVNULL,
                              cwd=tempfile.gettempdir(), check=False)
    except subprocess.TimeoutExpired:
        entry.update(state="error", message=f"SkillEvaluator did not finish within {timeout}s")
        return entry
    except OSError as exc:
        entry.update(state="error", message=f"SkillEvaluator could not be started: {exc}")
        return entry
    report_path = out_dir / REPORT_NAME
    try:
        report = json.loads(report_path.read_text(encoding="utf-8"))
        if not isinstance(report, dict):
            raise ValueError("report is not an object")
    except (OSError, ValueError) as exc:
        tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
        entry.update(state="error", exitCode=proc.returncode,
                     message=f"no readable Tier 1 report ({exc})", detail=" | ".join(tail))
        return entry
    entry.update(state="evaluated", exitCode=proc.returncode, report=str(report_path))
    entry.update(summarise_report(report, min_score=min_score))
    return entry


def evaluate(paths, out_root, *, base=None, min_score=DEFAULT_MIN_SCORE,
             timeout=DEFAULT_TIMEOUT_SECONDS, environ=None):
    """Score every skill under `paths`. Returns the summary; never raises on findings."""
    command, source = resolve_command(environ)
    out_root = pathlib.Path(out_root)
    skills = discover_skills(paths)
    results = []
    for index, skill_dir in enumerate(skills, start=1):
        label = _skill_label(skill_dir, base)
        slot = out_root / f"{index:03d}-{skill_dir.name}"
        entry = evaluate_skill(skill_dir, slot, command=command, min_score=min_score,
                               timeout=timeout, environ=environ)
        entry["name"] = label
        results.append(entry)
    totals = {
        "skills": len(results),
        "evaluated": sum(1 for r in results if r["state"] == "evaluated"),
        "errors": sum(1 for r in results if r["state"] == "error"),
        "securityFindings": sum(1 for r in results if r.get("security") == "findings"),
        "securityIncomplete": sum(1 for r in results if r.get("security") == "incomplete"),
        "securityPartialReferences": sum(1 for r in results
                                         if r.get("security") == "partial-references"),
        "belowMinScore": sum(1 for r in results if r.get("meetsMinScore") is False),
    }
    summary = {
        "schemaVersion": SCHEMA_VERSION, "advisory": True, "boundary": BOUNDARY,
        "tool": tool_record(source), "minScore": min_score, "evaluatedAt": _now(),
        "outputDir": str(out_root), "totals": totals, "skills": results,
    }
    out_root.mkdir(parents=True, exist_ok=True)
    (out_root / "fde-skill-eval.json").write_text(json.dumps(summary, indent=2) + "\n",
                                                  encoding="utf-8")
    return summary


def needs_attention(summary):
    t = summary["totals"]
    return bool(t["errors"] or t["securityFindings"] or t["securityIncomplete"])


def lock_record(summary):
    """The compact form kept in a plugin lock: enough to see, not the report."""
    return {
        "advisory": True, "tool": summary["tool"], "evaluatedAt": summary["evaluatedAt"],
        "minScore": summary["minScore"], "totals": summary["totals"],
        "skills": [{key: entry.get(key) for key in
                    ("name", "state", "score", "grade", "security", "incompleteScans",
                     "incompleteReasons", "message")}
                   for entry in summary["skills"]],
    }
