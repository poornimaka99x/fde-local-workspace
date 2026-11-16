# Configuration runbook

If you just want to get running, read [START-HERE.md](START-HERE.md) first — it
is the 30-minute path. This runbook is the detail behind it, including the phases
that need someone else's approval.

Work through in order. Each phase is usable before you start the next, so stop
anywhere and you still have something that works.

Time estimates assume nothing goes wrong, which it will.

---

## Phase 0 — install (15 min)

```bash
cd fde-setup            # the canonical clone
./install.sh work msc alt bedrock
exec $SHELL -l
cc-which
fde doctor
```

Sign in once per profile — `cc-work`, `cc-msc`, `cc-alt` open a browser flow.
For `cc-bedrock`, run it then `/setup-bedrock` inside it and follow the wizard.

**Check:** `cc-which` lists four profiles. `fde doctor` prints a status table and
exits 0. Anything marked `BROKEN*` is a required component and blocks the rest.

### Optional: rtk, the output compressor

`quiet` filters test and build output on its own. Where `rtk` is installed it
hands off to it instead, because rtk knows 100+ dev commands properly rather
than by regex:

```bash
brew install rtk
rtk --version
fde doctor            # the "rtk output compressor" row should read ok
```

**Do not run `rtk init -g`.** Global hooks rewrite every agent's `git`, `ls` and
file reads as well as its test output — including the reads a review agent cites
when it blocks a merge, and a finding has to quote what is actually in the file.
`quiet` calls rtk directly for the dev loop and leaves the evidence path alone;
`fde doctor` warns if global hooks appear in your Claude settings. Nothing breaks
if rtk is absent, and `QUIET_NO_RTK=1 quiet <cmd>` bypasses it per call.

Re-running the installer later is safe: `./install.sh --update` never deletes,
shows a diff before replacing anything you have customised, backs up what it
replaces into `~/.claude-shared/.backups/<timestamp>/`, and leaves client
contexts, intake, run history, credentials and profile settings alone.
`--dry-run` shows exactly what it would do.

To move an installation to the newest reviewed stable FDE release, use
`./install.sh --update --latest-stable --dry-run`, review the result, then rerun
without `--dry-run`. Stable means the highest `vMAJOR.MINOR.PATCH` (or
`MAJOR.MINOR.PATCH`) tag on the checkout's `origin`; prerelease tags are
excluded. The release's curated plugin pins are installed as reviewed. This
does not silently replace a curated subset with the latest contents of each
plugin's separate upstream repository.

---

## Phase 1 — Bedrock, properly (10 min)

Choose the AWS profile and region in Configuration → AI accounts when adding or
editing the Claude on Bedrock account. The controller validates and exports both
values for verification and every launch; no hand edit of `agents.json`, the
shell, or `env.sh` is needed.

```bash
aws configure list-profiles | grep bedrock-dev
fde doctor | grep -i bedrock
```

`fde accounts verify claude_bedrock` asks AWS STS using the selected profile and
region. It prints no credentials.

**Check:** `cc-bedrock` starts and the session banner names Bedrock, eu-west-1.

---

### Optional — OmniRoute as a session-limit fallback

OmniRoute is never assigned in a plan. When a Claude session or usage limit is
hit, FDE offers it, and uses it only after you type `USE OMNIROUTE <run-id>`,
for that limit hit only. It sends the run's conversation and code to the
providers in your combo, so build that combo from providers approved for client
work. `auto` and `auto/*` are refused because they can reach keyless free providers.

Setup, once, on this machine (`omniroute-fde` ships with FDE):

```bash
npm install -g omniroute
omniroute-fde env        # writes a hardened ~/.omniroute/.env: loopback-only binding,
                         # REQUIRE_API_KEY=true, generated secrets, encryption at rest,
                         # 1-day call-log retention; never rotates an existing secret
omniroute serve --daemon
omniroute-fde providers  # the commands to connect Anthropic API, Bedrock (eu-west-1)
                         # and optionally Azure OpenAI, keys read from stdin
omniroute-fde combo --model anthropic/<id> --model bedrock/<id> --model azure-openai/<id>
omniroute-fde account --name gateway
pbpaste | fde accounts set-secret omniroute_gateway   # an OmniRoute API key from the dashboard
fde accounts verify omniroute_gateway
```

The combo is `fde-fallback` with the **Priority** strategy. `omniroute-fde`
accepts only `anthropic`, `bedrock` and `azure*` targets, and refuses
subscription-OAuth, free, keyless and `auto` targets. In the dashboard, switch
off compression, the semantic cache, the zero-latency optimizations and stealth
or TLS spoofing. Every FDE request also sends `x-omniroute-compression: off`.

- **Orchestrator:** `fde-start` lists OmniRoute next to your other signed-in
  Claude accounts. If you resume a run that is still on OmniRoute, it asks again
  and offers the way back to a Claude account.
- **Implementation:** your own Claude accounts still fail over automatically.
  When none is left, `fde invoke` stops with exit code 75, and the orchestrator
  asks you. Your typed phrase is piped to `--use-omniroute`. The approved route
  stays frozen, and the combo chooses the model.

### Optional — public-web research with self-hosted Firecrawl

Firecrawl turns public pages into clean Markdown. Use it for research at
volume, or on Bedrock, where Anthropic's native web search isn't available. FDE
supports **self-hosted only**. The MCP server always gets `FIRECRAWL_API_URL`,
so it never falls back to the hosted or keyless Firecrawl cloud. FDE never
starts or installs Firecrawl itself.

```bash
git clone --branch <release-tag> --depth 1 https://github.com/firecrawl/firecrawl
cd firecrawl
cat > docker-compose.override.yaml <<'YAML'
services:
  api:
    ports: !override
      - "127.0.0.1:3002:3002"      # the default publishes an unauthenticated API on every interface
YAML
docker compose up -d
curl -s -X POST http://127.0.0.1:3002/v2/scrape -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com"}' | head -c 200
fde mcp verify firecrawl                       # the URL defaults to http://127.0.0.1:3002
```

- **Search:** set `SEARXNG_ENDPOINT` in the instance's `.env` so search is
  reliable. Scrape, map and crawl don't need it.
- **Exposed tools:** scrape, map, search and crawl only. Interaction, monitors,
  cloud agents, local-file parsing and LLM extraction are denied.
- **Where it's offered:** an optional server in intake, research and
  solutioning. It's also available through the new `web-research` profile.
- **Not for client pages:** pages behind a login, or on a client tenant, stay
  with Playwright under its own approvals.
- **Sharing the instance:** if it leaves this machine, add TLS and
  authentication first (`USE_DB_AUTHENTICATION`). Then store the key in the
  server's API key field.
- **Licensing:** Firecrawl itself is AGPL-3.0. Running it internally is fine;
  offering it to others as a network service brings source obligations.

### Optional — grounded repository memory with OpenWiki

OpenWiki is useful when an engagement repository already has a generated wiki
and agents need a narrow, grounded answer about architecture or cross-module
behaviour. Install the pinned version explicitly; FDE never installs it for you:

```bash
npm install -g openwiki@0.6.1   # Node.js 22.22.0 or newer
fde mcp verify openwiki
```

Normal FDE runs expose only OpenWiki's local list, search and read tools. Its
generation lifecycle is deliberately withheld because it writes repository
documentation and Claims metadata. Create or refresh a wiki only inside an
approved implementation task, then use retrieval just in time rather than
loading the whole wiki into every agent context.

### Optional — live repository navigation with ProjectAtlas

ProjectAtlas complements OpenWiki rather than replacing it: use ProjectAtlas to
route a task through the current code graph and retrieve exact source; use
OpenWiki for durable architecture and workflow explanations. FDE pins the stable
ProjectAtlas release and never installs or initializes it automatically:

```bash
cargo install --git https://github.com/styler-ai/ProjectAtlas --tag v0.4.5 projectatlas-cli --locked
cd /path/to/engagement-repository
projectatlas init             # repository write: use implementation approval
fde mcp verify projectatlas
```

Run FDE from that exact repository root because the governed server binds
`.projectatlas/projectatlas.db` and `.projectatlas/config.toml` relative to its
working directory. Normal sessions set `PROJECTATLAS_NO_TELEMETRY=1` and expose
only navigation and diagnostic tools. Start once with a compact
`atlas_session_brief`, execute its returned next call, and prefer the smallest
exact slice. Refresh a stale index with `projectatlas watch --once` only inside
an approved implementation task.

### Optional — code knowledge graph with Graphify

Graphify answers cross-file structure questions from a prebuilt graph. FDE pins
`graphifyy` 0.9.105 and never installs it or builds the graph:

```bash
uv tool install "graphifyy[mcp]==0.9.105"
cd /path/to/engagement-repository
GRAPHIFY_BACKEND=none graphify update .   # repository write: use implementation approval
fde mcp verify graphify
```

Run FDE from that repository root, because the server reads
`graphify-out/graph.json` relative to its working directory. Ordinary runs get
the graph query tools only. The GitHub PR tools are denied. Rebuild a stale
graph with `GRAPHIFY_BACKEND=none graphify update .` only inside an approved
implementation task.

From the console, the run's **Session** tab has a **Build graph** button that
does the same build for the run's working folder (`fde graph <run-id> --build`
in a terminal). `fde graph <run-id>` shows the graph and connector state.

### Optional — GitHub issues, PRs and Actions

For engagements hosted on GitHub. FDE runs the official `github-mcp-server`
v1.11.0 locally with `--read-only`; it never installs it.

```bash
# put the v1.11.0 release binary on PATH, then:
printf '%s' '<fine-grained, read-only PAT>' | fde mcp set-secret github token
fde mcp configure github --set toolsets=context,repos,issues,pull_requests
fde mcp verify github
```

Scope the PAT to this engagement's repositories only. Add `actions` to the
toolsets for CI investigation. Any write (comment, PR, merge, push, workflow
run) needs `fde approve-publish <run-id> github`. Details: `docs/MCP-GOVERNANCE.md`.

---

## Phase 2 — Atlassian (30 min)

This is the highest-value connection: it is where your PO lives.

**2.1 API token** — id.atlassian.com → Security → Create API token. Put it in
`~/.claude-shared/env.sh` with your site URL and email, then
`source ~/.claude-shared/env.sh`. This is for the `confluence` CLI; the MCP
server authenticates separately over OAuth.

**2.2 Verify the REST path works:**

```bash
confluence spaces          # should list your spaces
confluence search "architecture"
```

If this fails, fix it before going further — a REST failure is a credentials
problem you can debug in minutes.

**2.3 The MCP server.** The endpoint is
`https://mcp.atlassian.com/v2/mcp` over HTTP. It is deliberately **not**
in anyone's global config: it is role-scoped, so it reaches the identities
assigned as orchestrator, researcher and reviewers for a run, written by
`mcp-sync --run <run-id>` when you approve the combined plan and roles. There is
no permanently privileged account.

Rovo's OAuth token belongs to the MCP client, not to FDE, which has a consequence
worth knowing before you rely on it: FDE cannot ask the server what tools it has,
so it cannot hand the client a read-only allowlist for it. Atlassian therefore
reaches an approved run with every tool it offers, and its writes are stopped at
publication by `fde approve-publish <run-id> jira|confluence` rather than at the
tool call. `fde mcp status atlassian` says exactly this, and so does the run's own
`mcp/README.md`. If you know the read tool names your tenant exposes, close the
gap once:

```bash
fde mcp configure atlassian --set allowTools=getJiraIssue,searchConfluencePages
```

From then on the allowlist is enforced in each client's own mechanism, like every
other governed server.

To use it, start the interactive workflow and approve its combined proposal:

```bash
fde-start --orchestrator bedrock
# give the request, select roles, type APPROVE PLAN <run-id>, then /exit
# the same conversation resumes with Atlassian available
```

Expect an OAuth consent screen; on a corporate site your admin may have to
approve the app.

**Bitbucket Cloud** *is* reachable under an API token with the right scopes and
the site linked to your organisation — check your own tenant. Even so, keep
local git as the primary interface to repositories; the connector is for work
items and pages.

Reads are fine once the combined proposal is approved. **Writes are not**: Jira,
Confluence and Bitbucket writes need `fde approve-publish <run-id> <target>`,
every time. Every Atlassian call is logged to the run's `events.jsonl`.

**Check:** in the orchestrator's session, ask it to find a Jira epic by key.

---

## Phase 3 — engagement context (20 min, do not skip)

```bash
cc-bedrock
/client-context acme
```

Fill in stakeholders (Dana, Rafi), the decisions already made with dates, the
constraints, and **the vocabulary** — Acme's own nouns for their domain
objects. Every later stage inherits this file. Skipping it is why agent output
sounds generic.

Also decide and write down, in that file, the system of record per artefact:

| Artefact | Lives in |
|---|---|
| Business requirements, client-facing docs | SharePoint |
| Technical docs, ADRs, anything the PO reads | Confluence |
| Work breakdown | Jira |
| Code, repo docs | Bitbucket |

Ambiguity here is what makes agent output land in the wrong place.

Note that `/engage` will not read this file until you have assigned roles for the
run. That is deliberate.

---

## Phase 4 — Microsoft, the manual path (20 min)

Do this one first even though you want the automated path, because it works
today and needs nobody's approval.

```bash
# from a Copilot Notebook, a Teams recap, an Outlook thread — copy, then:
pbpaste | ms-intake - --title "Returns discovery call" --kind meeting
#  ...or a Word export from a Notebook:
ms-intake ~/Downloads/Notebook.docx --title "Returns policy review"
```

It files to `~/.claude-shared/intake/` with a provenance header, and the
researcher reads that directory. Add `--space ENG` to push to Confluence too.

`.docx` needs pandoc or python-docx:

```bash
brew install pandoc          # or: pip install python-docx --break-system-packages
fde doctor | grep -i docx
```

**Check:** run `ms-intake`, then ask a Claude session about the content without
pasting it again.

---

## Phase 5 — Microsoft Copilot, the automated path (a few days, mostly waiting)

Microsoft 365, Teams and available agent access is the run-scoped `microsoft365`
connector. It uses Microsoft's official Work IQ MCP endpoint; setup is in
docs/MCP-GOVERNANCE.md. This phase covers a separately published Copilot Studio
agent channel.

Microsoft Copilot here means **Microsoft 365 Copilot / Copilot Studio**. GitHub
Copilot is not part of this ecosystem; `ask-copilot` is a stub that says so and
nothing here touches `~/.copilot`.

**5.1 Confirm you can.** You need a Copilot Studio licence and a Power Platform
environment you can publish in. Ask your admin two things: can you publish an
agent, and can an external client call it. Either answer being no stops this
phase; the manual path still works.

**5.2 Build the agent** in Copilot Studio. Keep it narrow — one agent over the
SharePoint sites and Graph content you actually need. A broad agent is harder to
get approved and worse at answering.

Point it at SharePoint sites as knowledge sources. **Teams meeting transcripts
are the hard case** — check what your tenant's licensing exposes before designing
around them; if it is difficult, that content comes in via `ms-intake`, which is
a perfectly good answer.

**5.3 Publish and enable a channel.** You will get either a Direct Line secret or
a token endpoint URL.

A Direct Line secret is a *service-side* credential — Microsoft's guidance is that
exposed clients get conversation-scoped tokens instead. An env file sourced from
your shell rc is readable by every process you run, which is exactly the shape
they warn about. So it goes in the Keychain:

```bash
security add-generic-password -a "$USER" -s fde-copilot-directline -w
# paste the secret at the prompt; it is not echoed and not in your shell history
```

If your tenant gives you a token endpoint instead, put that in `env.sh`:

```bash
export COPILOT_TOKEN_ENDPOINT="https://..."
```

**5.4 Test:**

```bash
ask-ms-copilot --check      # says where the credential came from, never what it is
ask-ms-copilot "which SharePoint documents describe the returns process?"
```

Empty response usually means the agent is not published, or the channel is not
enabled — not that the script is wrong.

**Check:** the researcher answers Microsoft-estate questions without you pasting
anything.

---

## Phase 5b — projects and input attachments (5 min, optional)

Runs stand on their own. A project is only a grouping — a name, a description and
the repositories the work concerns — for when one engagement produces many runs.

```bash
fde project create --name "Returns modernisation" \
  --description "Store and web returns" \
  --repo ~/code/returns-api --repo ~/code/returns-web
fde projects
fde start "ACME-142 returns orchestration" --project returns-modernisation-a1b2
```

The repository paths must already exist. FDE reads about them; it does not
clone, initialise, modify or delete a repository, and there is no project
deletion. Runs made before you had projects keep working and show as unassigned.

Give a run its input documents the same way you give it the ask:

```bash
fde attach <run-id> ~/Downloads/requirements.pdf
fde attachments <run-id>
```

The file is copied into `<run-dir>/inputs/files/` under a generated name, hashed,
and recorded in `inputs/attachments.jsonl` with an `attachment.added` line in the
run log. The original is not moved or changed. Symlinks, directories and devices
are refused.

Every one of these commands takes `--json` for a program reading the run —
`docs/FDE-CONTROLLER-CONTRACTS.md` has the shapes and the exit codes.

## Phase 6 — run the pipeline (15 min)

```bash
fde-start
# or: fde-start --orchestrator bedrock
```

Choose the orchestrator, then state the request in the chat. It proposes the
smallest suitable plan and the specialist roles it needs. Select an account
identity for every required role; identities have no fixed role between runs.
The orchestrator shows one combined summary. Type
`APPROVE PLAN <run-id>` exactly to approve the plan and assignments together.
Before that approval it must not read Jira, Confluence, SharePoint, a repository
or client context.

When the orchestrator asks, type `/exit`. The launcher resumes the same Claude
session with the generated run-scoped MCP configuration. It then uses its normal
configured tools autonomously inside the approved plan and asks you whenever
intent, scope, target, authority, destructive effect or acceptance criteria are
ambiguous. The separate Codex-write, deployment, publication, destructive and
scope-expansion gates remain in force.

The plan decides everything downstream: the role question only asks for roles the
plan needs, `fde status` shows only the artifacts in scope, and `fde invoke`
refuses a stage that is not in it. `fde shapes` lists the common shapes. The
controller commands remain available for automation and troubleshooting, but
`fde-start` is the normal interactive entry point.

It will **stop and ask you** if the researcher finds a gap that would change the
design. That is the pipeline working, not failing.

Track it with `fde status <run-id>`, advance it with `fde resume <run-id> --next`.

**If the orchestrator hits its usage limit**, `fde-start` notices when the Claude
session ends on a limit message and offers the other signed-in Claude accounts.
Pick one and it reassigns the orchestrator, carries the conversation across and
resumes it; pick `w` to wait and later run `fde-start --resume <run-id>`. It never
switches on its own, and with no terminal it exits with status 75 and prints the
command instead.

**Start a second task and it asks for roles again.** It will not reuse these.
Only you saying "same as the previous task" makes `--same-as <run-id>` valid.

---

## Phase 6a — Evo benchmark optimization (optional, explicit opt-in)

Use Evo only for a measurable optimization problem after the implementation
plan and repository-write scope are approved. The official plugin is pinned at
`v0.8.0`, but its CLI and hooks are installed per host rather than silently:

```bash
uv tool install 'evo-hq-cli==0.8.0'
evo install claude-code --version 0.8.0
evo install codex --version 0.8.0 --no-trust-hooks
evo doctor claude-code
evo doctor codex
```

In Configuration → Capabilities, select the Evo plugin, its discover/optimize/
report/ship skills, three specialist agents, lifecycle hooks and FDE's
`evo-experimentation` guardrail only for the `vertical-slice` stage. Review
Codex hooks before trusting them. Do not enable Evo globally.

Before discovery, record the primary metric and direction, benchmark command,
correctness gates, maximum experiment budget and selected FDE implementation
model/effort. Use the local worktree backend, `EVO_TELEMETRY=0`, autonomous off,
subagents-only on and one resource-safe round first. A remote backend requires
deployment/cost approval. Independently rerun the winning benchmark and gates;
shipping or opening a PR still requires review/reconciliation and SCM
publication approval.

---

## Phase 6b — let the controller pick the model (5 min, optional)

By default you choose the model and effort. `--routing auto` hands that one
decision to the controller: you still choose the account, because authentication,
organisational access and provider choice are yours, and it selects a concrete
model and effort from that account plus the smallest useful set of specialist
tasks.

```bash
# What would it choose, and why? Creates nothing, writes nothing, reads nothing
# connected — not even the Jira item the request names.
fde routing preview --orchestrator work --strategy balanced --requirement-stdin <<<'
ACME-142 Add a paginated /orders endpoint to the NestJS API; 50 per page, keep the
existing response envelope.'

fde start --routing auto --strategy balanced --orchestrator work -- 'ACME-142 ...'
```

Strategies: `balanced` (the default), `quality_first`, `cost_first`. All three
respect the quality floor — `cost_first` buys the cheapest choice that still
clears it, never one below it. Security, authentication, production,
destructive, migration, compliance and payment work carries a high or critical
floor whatever the request's complexity score said, and an assessment the engine
is unsure about is routed one tier *higher* along with the question that would
settle it.

Everything is a preview until you approve it. `APPROVE PLAN <run-id>` now
approves the plan, the roles and the route together, and freezes the exact route
you were shown — if it recomputed differently in the meantime, the approval is
refused and you are shown the revision. After that:

```bash
fde routing show <run-id>                      # the route as it stands
fde routing explain <run-id> --task-id review-1  # why this, why not the others
fde routing override <run-id> --task-id review-1 --model opus --effort high \
  --reason 'an auth design needs the stronger model'
```

An override is recorded with who, when, the old value, the new value and the
reason, and nothing is overwritten. It will not go below a task's quality floor,
and raising a tier, an effort or an account makes you type
`APPROVE ROUTING <run-id>`.

If you change the plan or reassign a role after approving, the frozen route no
longer describes the run and every invocation is refused until you approve
again. `fde status` tells you which, and:

```bash
fde plan <run-id> --add presentation     # un-approves the plan; then:
fde approve-plan <run-id>

fde roles <run-id> --reassign --set review=<identity>   # plan stays approved:
fde approve-plan <run-id> --reapprove
```

The old freeze is kept on the record as a superseded approval, not deleted.

### When an attempt fails

Retries are bounded and have to be earned. `fde invoke` records each attempt; you
say what it produced:

```bash
fde routing outcome <run-id> --task-id solutioning-1 --status fail \
  --classification transient-provider --evidence "provider returned 529"
fde routing attempts <run-id>          # every attempt, and what each cost
```

There are five classifications — `transient-provider`, `invalid-contract`,
`failed-validation`, `failed-checkpoint`, `blocked-environment` — and none of
them is "the answer was not what I wanted". A transient provider failure buys one
retry at the same model. `blocked-environment` (a missing context folder, a
refused read, a tool not granted) always retries at the same model, because a
bigger model hits the same wall: fix the environment first. Anything else climbs
one rung of the frozen ladder. When the approved
retry count, the escalation ceiling or the cost ceiling is reached, the
controller stops and tells you, rather than spending past what you approved.
Every attempt keeps its own artifact, so the cheap attempt that failed is still
there as the reason the expensive one was allowed.

Implementation has one automatic recovery path: when Claude explicitly reports
that the assigned account reached a session, usage, or rate limit, FDE classifies
the attempt as `transient-provider` and continues with the next available Claude
account that has implementation capability. The continuation inspects and keeps
partial working-tree changes. It does not bypass the approved provider,
model/effort route, retry count, or cost ceiling, and every failover remains in
the attempt and event ledgers.

Token counts are not available through this invocation path, so they are recorded
as unavailable rather than as zero. If you have provider figures, pass them:
`--usage-file usage.json` stores only the allowlisted numeric fields.

### Reading back what it cost

```bash
fde routing report                     # everything with a routing record
fde routing report --project <id> --since 2026-09-01
```

Bands, strategies, retries, escalations, estimated cost consumed against
estimated cost at approval, and calibration recommendations. The recommendations
are **for you to read**: nothing in this toolkit updates its own routing policy,
and a pattern seen fewer than five times is reported as insufficient evidence
rather than as advice.

### Design panels

```bash
fde design-panel create <run-id> --routing auto --brief "…" \
  --participant claude_work:flow --participant claude_msc:visual
```

Fills in each participant's model and effort from the same policy. Who is in the
panel is never routed — that is the operator's decision and the whole basis of
the panel's independence — and a model you pin yourself is left exactly as you
set it.

Costs are shown in **cost units** — relative weights from
`~/.claude-shared/config/routing-policy.json`, not money. There are no provider
prices in this toolkit, and every figure is labelled an estimate. Edit that file
to match your own entitlements and costs; `./install.sh` shows you a diff before
it would replace it.

Runs created without `--routing auto` behave exactly as they always have, and
runs created before this existed keep working untouched.

---

## Phase 7 — implementation, behind the gate (10 min)

Assigning Codex the implementation role does **not** authorise it to write. That
is a separate, just-in-time approval:

```bash
fde approve-codex <run-id> implementation \
  --task-file artifacts/implementation/implementation-task.md \
  --repo ~/work/client-returns \
  --commands "pytest -q"
```

You are shown the run, repository, branch and worktree, writable root, task
summary, the SHA-256 of the task file, whether network was requested, and what it
may run. You type `APPROVE CODEX <run-id>`.

The approval is one-time, expires in 30 minutes, and is bound to those exact
bytes. Then:

```bash
fde invoke <run-id> chatgpt_codex artifacts/implementation/implementation-task.md --write
```

`ask-codex` re-hashes the file, refuses if it changed, refuses if the approval
expired or was already used, marks it consumed *before* the process starts, and
runs Codex in a `workspace-write` sandbox bounded to the approved root with
network off.

After the full approved implementation scope is complete, record the stage
checkpoint before moving to verification:

```bash
fde checkpoint <run-id> --stage implementation --status pass \
  --evidence artifacts/implementation/implementation-task.md
fde resume <run-id> --next
```

If any approved slice or acceptance criterion remains, record `blocked` or
`fail`; do not use `pass` for a tested subset.

If Codex needs network, another repository, or a wider writable root: stop and
approve a new, narrower task. Never widen an existing approval. There is no
`--yolo` and no `danger-full-access` in this toolkit, and `fde doctor` fails if
one ever appears.

After independent verification, record the evidence before release progression:

```bash
fde checkpoint <run-id> --stage verification --status pass \
  --evidence artifacts/implementation/verification-report.md \
  --command "pytest -q"
```

The controller refuses the deployment gate if the report or passing checkpoint
is missing. Use `/tdd-evidence`, `/quality-gates`, `/scm-pr-review` and
`/ci-diagnose` as applicable; an unavailable check is recorded, never silently
treated as a pass.

---

## Phase 8 — deploy and establish observability

Use `/release-observability` to prepare an immutable release identity, migration
and rollback steps, rollout thresholds, SLOs, alerts and runbooks. Deployment is
an external mutation and requires its own approval:

```bash
fde approve-publish <run-id> deployment --summary "<environment and release>"
# you type: APPROVE PUBLISH <run-id>
```

Write `artifacts/deployment/deployment-report.md` and
`artifacts/observability/observability-plan.md`. Record live rollout health as a
passing observability checkpoint before the run completes or publishes later
artifacts.

---

## Phase 9 — publish, behind the other gate (5 min)

A plan existing is not a reason to create anything. `jira-plan.json` is a
preview. When you actually want it out there:

```bash
fde output-hygiene <run-id> --check
fde approve-publish <run-id> jira --summary "8 stories under ACME-142" \
  --items artifacts/delivery-plan/jira-preview.txt
# you type: APPROVE PUBLISH <run-id>

confluence create ENG "ADR 004: Token exchange" \
  ~/.claude-shared/runs/<run-id>/artifacts/architecture/adr.md --parent 123456
```

One target, one approval. What was approved is recorded in the run's
`publication-manifest.json`.

The `publication` transition applies the bounded hygiene policy before the
state is recorded, so external publication reads the cleaned artifact. The
`complete` transition runs it again to cover artifacts created during
publication. Each pass writes hashed evidence under `artifacts/evidence/`.
Creator/copyright/ownership fields, visible watermarks and C2PA/content
credentials are never removed.

For optional deeper inspection, run the linked `watermarks-remover` service on
loopback and add this to `~/.claude-shared/env.sh`:

```bash
export WATERMARKS_SERVICE_URL="http://127.0.0.1:8765"
```

FDE sends supported artifacts only to `/inspect/batch`; it never calls the
service's `/clean` endpoint. Remote service URLs are refused unless you also set
`FDE_ALLOW_REMOTE_HYGIENE_SERVICE=1`, because inspection uploads artifact bytes
to that endpoint.

---

## Phase 10 — close the loop (optional)

Once the pipeline earns its keep, add a weekly scheduled task that reads Jira and
Confluence and writes you a state-of-the-engagement brief. That is what turns a
set of tools into something that notices drift without being asked.

---

## Verify the whole thing

```bash
# syntax-check only the actual shell scripts (several bin/ files are Python)
for f in install.sh shell/*.sh shell/claude-profile-new claude-shared/bin/*; do
  head -1 "$f" | grep -q bash && bash -n "$f" && echo "ok   $f"
done
python3 -m unittest discover -s tests -v
python3 fde-toolkit/plugins/fde-core/scripts/audit_agent_config.py \
  --plugin-root fde-toolkit/plugins/fde-core --shared-root claude-shared
fde doctor
```

The test suite runs entirely against a temporary home directory and a stub Codex
binary, so it never reads or writes your real configuration. Where a real `codex`
is installed it additionally exercises the genuine sandbox.

## Two things to verify yourself

1. **Bitbucket scopes.** Rovo MCP supports Bitbucket Cloud under specific API
   token scopes with the site linked to your organisation. Whether *your* tenant
   is set up that way is a question for your admin. Local git works regardless.
2. **Copilot Studio's channel options.** The exact menu path, and whether you get
   a secret or a token endpoint, varies by tenant and changes between releases.
   `ask-ms-copilot` handles both; you just need to know which you have.
