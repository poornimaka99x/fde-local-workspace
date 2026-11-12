# Lifecycle stage execution

Use this only after roles are confirmed. Call `fde guard` before the first
connector/repository read and `fde status` before resuming.

Operate autonomously inside the approved stage slice using the configured tools
and assigned specialist methods. Do not pause for routine reversible actions.
Stop and ask when the requirement, target, authority, destructive effect,
acceptance criteria or evidence needed to declare success is ambiguous. Plan
approval does not replace the separate Codex-write, deployment or publication
gates and does not authorize scope expansion.

## Feature documents (optional profile)

When `fde status --json` reports `artifactProfile: "feature-specs"`, also use
`/feature-specs` in research, solutioning, planning, implementation and
verification: spec, plan, tasks and verification documents are drafted in
`artifacts/features/<FEAT-id>/`, validated and recorded with `fde features`,
and delivered to the repository only through the approved implementation or
verification write. They add to the stage artifacts below; they replace none
of them, and `plan.md` is never the controller's plan. A run without the
profile ignores this section.

## Intake and research

Load the client context and authoritative sources assigned to the run. Jira is
the project-management source; SharePoint/Outlook/Teams context comes from the
assigned Microsoft surface. Log connector calls. Restate the ask in one sentence
before dispatching research. If a research gap would materially change scope or
architecture, block the run and ask the user.

## Architecture, UI and review

The solution architect provides real alternatives, costs and an ADR. UI work
uses `/ui-prototype` and `/design-system` before `/design-to-code`; screenshots
alone are not specifications. Dispatch independent reviewers for the planned
lenses. Reconciliation decides which objections stand and documents why; one
revision is preferred over an unbounded agent loop.

## Design specs with EGM (when selected)

Use this when the stage's resolved capabilities include `plugin:egm`
(`fde config show --workflow forward-deployed-engineer --stage
technical-architecture --role primary`) and the work needs design decisions: a
new feature, an integration, a data-model or cross-service change. A small,
clear change keeps the ordinary ADR path. Say which path you chose and why.

- **Root and invocation.** The EGM root is
  `~/.claude-shared/fde-toolkit/plugins/egm` (resolve it to an absolute path;
  `fde plugins verify egm` must report `valid`). EGM skills set
  `disable-model-invocation`, so the Skill tool refuses them: read
  `<root>/docs/claude.md`, then the skill's `<root>/skills/<skill>/SKILL.md`,
  and follow it here in the main context. Treat `${CLAUDE_PLUGIN_ROOT}` in those
  files as that root.
- **Artifacts.** Use `EGM artifact directory: <run-dir>/artifacts/egm`. Briefs,
  drafts and review reports stay in the run. Copying an approved spec into the
  client repository's `docs/designs/` is a repository write and needs the
  approved implementation or publication path.
- **Flow.** Start from the findings brief and requirement IDs. If the direction
  is still open and `skill:egm:egm-brainstorm` is selected, brainstorm first.
  Then `egm-draft` (section checkpoints happen in this chat), `egm-review`, and
  `egm-resolve` with the user. Keep review stages sequential and only
  parallelize reviewers within one stage.
- **Goldfish isolation.** Dispatch each reviewer yourself as a new
  `egm:egm-*` agent (no nested synthesizer, no fork, no resumed reviewer). Give
  it only the task, the absolute target path and the absolute persona and
  standard paths. Never pass your deliberation, preferred verdict, logs or
  memory. Reviewers cannot open URLs: save a needed page into the run first.
- **Hand-off.** The solution architect's ADR cites the resolved spec and its
  requirement IDs. Record `fde checkpoint <run-id> --stage solutioning` with the
  spec and review report as evidence. The user's EGM approval is a design
  decision, not plan, Codex-write or publication approval.
- **Independence.** Goldfish reviewers share this model family. When a
  `review` identity on another provider is assigned, also give it the resolved
  spec as an independent check. Neither review is verification.
- **Uninterrupted mode** only when the user asks for it in this run.

In quality-review, when the run has an EGM spec and
`skill:egm:egm-drift-report` is selected, follow that skill against the spec and
the changed code and write the report to `artifacts/egm/`. Report drift as
findings for reconciliation; it does not replace `/quality-gates`.

## Presentation and delivery planning

The assigned author creates the stakeholder artifact. Product/delivery roles
produce `development-plan.md` and a `jira-plan.json` preview with requirement,
design, repository, test and release traceability. A preview is not permission
to create Jira work.

## Implementation

Create `artifacts/implementation/implementation-task.md` with bounded scope and
acceptance criteria. Use `/implementation` and `/tdd-evidence`. If Codex holds
the role, obtain `fde approve-codex` for the exact task file and repository,
then invoke through the gated controller. Claude implementation remains subject
to the active session's normal permissions. Do not leave implementation merely
because an agent turn ended. When every approved slice and acceptance criterion
is implemented, record a passing implementation checkpoint with bounded
evidence. Record `blocked` or `fail` when work remains; the controller will not
enter verification without an implementation pass.

## Verification

Use `/quality-gates`, `/scm-pr-review`, `/ci-diagnose` and specialist reviewers
as applicable. Write `artifacts/implementation/verification-report.md`; include
RED/GREEN mapping, commands, results, environment, unavailable checks and
residual risk. Then use `/verification-evidence` to record a passing checkpoint.
A passing checkpoint means the approved requirement is satisfied, not merely
that the implemented subset has tests. If required slices or acceptance criteria
remain, record `blocked` or `fail` even when the available tests pass. The
controller blocks every exit from verification—including direct completion—
without the report and a passing checkpoint.

## Deployment and observability

Use `/release-observability` to prepare immutable release identity, migrations,
rollout, rollback, SLOs, alerts, runbooks, baseline and abort thresholds. The
actual deployment needs `fde approve-publish <run-id> deployment` and the user's
literal publication confirmation. Write the deployment report and observability
plan. Record live health evidence in a passing observability checkpoint before
completion or later publication.

## Publication and closeout

Preview each external mutation and obtain a separate publication approval for
Jira, Confluence, SharePoint, GitHub, Bitbucket, email or Teams. Publish only the
approved items and log resulting identifiers. Use `/retrospective` for a
supported lesson or failure pattern and `/handover` when work remains. Mark the
run complete only when planned artifacts and evidence are present. The
controller runs output hygiene before entering `publication` and again before
recording `complete`: only run
artifacts are in scope, symlinks are skipped, permitted privacy cleanup is
logged, and creator/copyright/ownership plus C2PA/content credentials remain
intact. Use `fde output-hygiene <run-id> --check` earlier when you want a preview.
