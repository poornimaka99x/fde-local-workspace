# Measured FDE quality and efficiency

## Configuration provenance

Run the controller against the installation you intend to inspect:

```bash
fde config provenance --source-root /path/to/fde-setup/claude-shared \
  --workflow forward-deployed-engineer --stage quality-review --json
```

This compares configuration bytes, reports SHA-256 digests and changed JSON
paths, and optionally includes the existing resolver's installed effective
capability decisions. It never prints configuration values, reads credential
files, starts an MCP server, installs anything or changes policy. Source-only,
installed-only, invalid, formatting-only and substantive differences are
distinct. `--check` returns nonzero for any difference. Operator-only files may
legitimately differ; this is a review signal, not an instruction to overwrite.

The effective view covers controller-managed invocations. A desktop session's
own tools, sandbox and approval settings are outside that attestation. Use
`fde mcp effective --run <id>` for connector bindings and `fde config show` for
the full capability explanation. Running chats retain their starting surface.

## Specialist authority

`fde-core/agents/permissions.json` declares each agent's tool policy. Six
review-only specialists have native `tools: Read, Grep, Glob` declarations.
They return findings; the orchestrator collects missing evidence and saves the
review artifact. Other specialists explicitly inherit the parent surface.
The audit rejects undeclared inheritance, stale contract entries and tool drift.
It reports declared authority separately from errors. Native client enforcement
still needs runtime verification; inheritance is not specialist isolation.

## Capability selection

Workflow defaults keep the browser research fallback and technical documentation
where relevant. Repository indexes, wiki, symbol navigation, design, business,
cloud, database and trace connectors are offered as optional capabilities.
Select only the tools needed for the approved task, using existing stage/run
overrides. No connector is installed or authenticated by selection.

Use direct reads for known files; ProjectAtlas for indexed navigation, Serena
for references, and OpenWiki for existing explanations verified against source.
Playwright drives UI flows; DevTools diagnoses them. Select both only when both
jobs exist. Select the actual cloud, not every cloud. Evo remains opt-in for
measurable experiments, with the existing budget and approval boundaries.

## Task handoffs and traceability

The engage skill links the versioned handoff schema. Save a task text file and
JSON sidecar under the run, then:

```bash
fde handoff validate <run-id> tasks/<task-id>.json --json
```

The validator checks the run ID, bounded task and evidence paths, content hashes,
requirement/check coverage, declared ownership, review-only constraints and
finite budgets. It is a preflight used by the skill, not a new authorization
gate or an automatic interceptor of legacy `fde invoke` calls. Frozen routing,
tool availability, write approvals and publication approvals remain authoritative.

One orchestrator owns reconciliation. Parallel workers resolve separate
uncertainties; concurrent writers use disjoint ownership and separate worktrees.
Preserve requirement IDs from business outcome through design, code and tests.

## Evaluation and calibration

`config/evaluation-suite.json` seeds eight realistic scenarios. The harness
evaluation skill describes recording real attempts and independent judgments.

```bash
fde evaluate --results /path/to/candidate/results.json \
  --baseline /path/to/baseline/results.json --json
```

The command verifies evidence hashes, requires every check and contiguous
attempt numbers, and reports first-attempt and eventual acceptance, missing
cases, safety failures, known cost provenance and optional quality/time metrics.
Missing metrics remain null. Safety failures survive retries; case-level
acceptance regressions block baseline comparison. Reported and estimated
relative cost units are labelled and never described as money.

This command aggregates submitted judgments; it neither launches models nor
proves their semantic correctness. Establish baseline and candidate results on
identical isolated fixtures before claiming an improvement. Keep the prompt,
inputs, outputs, versions and adjudication alongside each result. Feed findings
into `fde routing report`; policy updates remain reviewed decisions.

## Skill checks (SkillEvaluator)

`fde skills eval` runs NVIDIA SkillEvaluator's keyless Tier 1 checks over
skill folders: a quality score (default minimum 70) plus secret, PII, code
risk, dependency and Unicode smuggling scans. FDE pins upstream
`v0.8.0` (`8149356e`) and fetches it with `uvx` from that exact commit,
not from the unrelated `skillevaluator` placeholder on PyPI. The first run
downloads the tool and its pinned scanners. After that, the uv cache serves them.

```bash
fde skills eval                         # every installed plugin
fde skills eval --plugin fde-core       # one plugin
fde skills eval ./path/to/skill --json  # any folder holding SKILL.md
fde skills eval --strict                # exit 1 on security findings/incomplete scans (CI)
fde plugins add <source> --skill-eval   # also check an import before activation
```

Rules:

- **Keyless.** `--no-llm` is always passed. Model-provider credentials
  (`NVIDIA_*`, `OPENAI_*`, `ANTHROPIC_*`, `SKILL_EVAL_*`, `SKILLSPECTOR_*`, …)
  are removed from the child environment, so no skill text goes to a model.
- **Advisory.** Results are reported and, for imports, recorded in the plugin
  lock as `skillEvaluation`. They never refuse, approve or activate anything.
  An evaluator that is missing is recorded as `unavailable`. The one exception:
  if the staged tree changes while it is scanned, the import stops, because
  the tree would no longer be the one that was inspected.
- **Security states.** `clean`, `findings` (critical/high from a security
  validator), `partial-references` (the scan completed, but SkillSpector could
  not open a path the skill mentions, often a repository doc), and
  `incomplete` (a scanner did not finish). `incomplete` is never reported as
  clean.
- **Governance is separate.** Upstream fails skills on NVIDIA catalogue rules
  (missing author, required section names). FDE counts these as
  `governanceFindings`. They do not affect the security state.

Reports go to `~/.claude-shared/skill-evals/` (or `--out`): the upstream
`skillevaluator-tier1.json` per skill and FDE's `fde-skill-eval.json` summary.
A clean result covers static checks of the skill text only. It does not show
how an agent behaves or that a client enforces a permission. Tiers 2–3
(duplicate detection, live agent runs) are not wired in. They need a model
provider and, for Tier 3, Docker.
Set `FDE_SKILLEVALUATOR_CMD` to use a local checkout instead of the pin.

## Promotion

1. Run the configuration audit and affected regression tests in a throwaway install.
2. Inspect provenance against the intended installation.
3. Review `install.sh --update --dry-run`; workflow and evaluation policy changes
   are confirmation-protected, like routing policy.
4. Update the installation through the installer, preserving operator overrides.
5. Repeat audit and provenance, then start new sessions for changed tool surfaces.

No live model benchmark or client enforcement claim follows from unit tests
alone. Track those separately from deterministic controller regression results.
