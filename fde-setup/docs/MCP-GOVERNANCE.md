# Governed MCP servers

One catalogue, one lifecycle, and three client configurations generated from it.
This is the reference; `README.md` carries the short version, `RUNBOOK.md` the
per-engagement procedure, and the GUI operator guide the console equivalents.

## Four words that mean four different things

| Word | What it means | Where you see it |
| --- | --- | --- |
| **catalogue** | FDE knows how to run this server. Nothing more. | `claude-shared/mcp/mcp-servers.json` |
| **configured** | You have supplied the settings and credentials it declares. | `fde mcp status <name>` |
| **ready** | Configured, its executable is installed, and a bounded verification succeeded. | `fde mcp list` |
| **active** | Part of a specific run's or chat's effective set, because that run's approved stages, roles and profile call for it. | `fde mcp effective --run <id>` |

A catalogue entry is **not** a grant. A role is not a grant either. Access is
computed per run, from the plan the user approved, and it is regenerated — not
inherited — every time the plan or the roles change.

## Lifecycle states

```
unavailable              the required executable or runtime is not on this machine
not_configured           required settings or credentials are absent, or its tool
                         list has not been verified yet
authentication_required  it needs a sign-in FDE does not hold
ready                    available, configured and verified
active                   included in the current run or chat effective set
unhealthy                initialization or tool listing failed
blocked                  policy prevents activation — most often because no
                         enforceable read-only tool subset exists
```

`fde doctor` reports every one of these, per server, with the reason and the
exact next action. No command in this system prints a stored credential.

## Read-only is enforced, or it is not claimed

A system prompt is not a control, and neither is a server's own description of
itself. FDE will only activate a server whose write surface it can actually
close, and it closes it in the client's own mechanism:

| Client | Mechanism | Scope |
| --- | --- | --- |
| Claude Code | `permissions.allow` / `permissions.deny` in a generated settings file, loaded with `--settings` beside `--mcp-config` | exact `mcp__<server>__<tool>` names — wildcards are not accepted for MCP specifiers, which is *why* an unverified server cannot be allow-listed |
| Codex CLI | `enabled_tools` on the `[mcp_servers.<name>]` table | exact tool names |
| Gemini / Antigravity | workspace-local `.agents/mcp_config.json` plus isolated app-data permissions | eligible servers are bound to the run workspace, remote transports use `serverUrl`, disallowed discovered tools are listed in `disabledTools`, and headless access is limited to read-only web and exact MCP tool permissions |

How a server's safe subset is established is declared per entry as
`readOnlyPolicy`:

- `server-flag` — the server is started in its own read-only mode (DBHub's
  `readonly = true`, the AWS proxy's `--read-only`, Azure's `--read-only`). There
  is nothing to filter, because the write tools are never offered by the process.
- `annotations` — the allowlist is exactly the tools that `tools/list` reported
  with `readOnlyHint: true`, recorded when you ran `fde mcp verify`.
- `patterns` — the catalogue's `allowTools` / `denyTools` narrow the *verified*
  tool list. Patterns alone are never enough: a pattern is not something a client
  can enforce, so a server stays unverified-and-inactive until its real tool
  names are known.
- `none` — nothing constrains the tool set. A mutation-capable server with this
  policy is `blocked`, permanently, and says so.

**If a provider cannot expose a verified read-only subset, the server stays
inactive and reports `blocked` with the reason.** It is never described as
read-only in a prompt instead.

## Mutations

Every mutation-capable entry names the approval its writes belong behind:

- `mutationApproval.targets` — an FDE publication target, so the write needs
  `fde approve-publish <run-id> <target>` first: unexpired, target-specific, one
  use, recorded.
- `mutationApproval.gate: implementation-write` — the write would land in the
  repository, so it belongs behind the run's existing one-time Codex write
  approval, not behind a publication approval. Serena is this case.
- `mutationApproval.gate: denied` — the mutation tools are not enabled in this
  phase by any approval. Chrome DevTools' script evaluation and form interaction
  are this case; driving a page is Playwright's job.

Treat all of these as external mutations: a browser submission, a Jira or
Confluence update, a Figma canvas change, a cloud resource change or deployment,
a database write, a prompt update, a message, an email, and a repository-provider
write.

An approval does not leave a permanent configuration behind. The only thing it
changes is that a specific server's own read-only flag is dropped for the
invocation it covers; when the approval expires or is consumed, the generated
configuration is the read-only one again.

## Profiles

A profile is a named slice of the catalogue for a kind of work.

| Profile | Servers | Docker profile |
| --- | --- | --- |
| `coding` | context7, projectatlas, openwiki, rea, serena, graphify, github | `coding` |
| `frontend-testing` | context7, projectatlas, openwiki, playwright, chrome-devtools | `frontend-testing` |
| `client-delivery` | context7, projectatlas, openwiki, atlassian, figma, microsoft365, github | `client-delivery` |
| `data` | context7, projectatlas, openwiki, dbhub | `data` |
| `observability` | context7, projectatlas, openwiki, langfuse, aws, azure | `observability` |

Selecting a profile narrows the effective set; it never widens it. Role, stage
and readiness still all have to agree.

## Per-server setup

### Context7 — ready, no setup
Hosted, read-only, no tenant data, global to all three CLIs. Use it for
version-specific framework, dependency, SDK and API documentation. Do not call it
for anything about this repository.

### OpenWiki — install the pinned CLI
```bash
npm install -g openwiki@0.6.1
fde mcp verify openwiki
```
OpenWiki requires Node.js 22.22.0 or newer. FDE exposes its local, model-free
workspace/list/search/read tools to eligible run roles across every profile. The
six generation lifecycle tools are denied during ordinary runs because they
write `openwiki/`, Claims sidecars and managed repository instruction blocks.
Initialize or update a wiki only as an explicitly approved implementation task;
once a wiki exists, agents retrieve narrowly and verify consequential details
against current source.

### ProjectAtlas — install and initialize the pinned stable release
```bash
cargo install --git https://github.com/styler-ai/ProjectAtlas --tag v0.4.5 projectatlas-cli --locked
cd /path/to/repository
projectatlas init
fde mcp verify projectatlas
```
ProjectAtlas is FDE's live repository-intelligence layer: ranked task startup,
current summaries and relations, and compact exact source slices. The governed
server is version-gated to `0.4.5`, binds the project-local database/config from
the repository root, and sets `PROJECTATLAS_NO_TELEMETRY=1`. Ordinary runs expose
navigation and diagnostics only. Initialization, scans, incremental refresh,
symbol rebuilds, worktree registration, configuration, purpose curation and
index resets remain behind implementation-write approval. Call
`atlas_session_brief` once with compact output, follow the returned next call,
and use OpenWiki only when the question needs durable explanation rather than
live source routing.

### Serena — needs installing
```bash
uv tool install -p 3.13 serena-agent
fde mcp verify serena
```
FDE detects it; it never installs it. Claude gets `--context claude-code`, Codex
gets `--context codex`, from one catalogue entry. Its editing and shell tools are
denied; symbol lookup, references and navigation are allowed.

### Graphify — install the pinned release and build a graph
```bash
uv tool install "graphifyy[mcp]==0.9.105"
cd /path/to/repository
GRAPHIFY_BACKEND=none graphify update .   # repository write: use implementation approval
fde mcp verify graphify
```
Graphify serves a prebuilt code knowledge graph (`graphify-out/graph.json`) for
cross-file questions: how two components connect, what a central module touches.
The PyPI package is `graphifyy` (double y); other `graphify*` packages are not
the same project. FDE never installs it or builds the graph. The governed server
sets `GRAPHIFY_BACKEND=none` and `GRAPHIFY_QUERY_LOG_DISABLE=1`, exposes only the
graph query tools, and denies `list_prs`, `get_pr_impact` and `triage_prs`
because they call GitHub through `gh` with your credentials. Edges marked
`INFERRED` are leads; confirm them against current source with ProjectAtlas or
Serena. Build with `GRAPHIFY_BACKEND=none` for client code so nothing leaves the
machine, and add `graphify-out/` to the repository's `.gitignore` unless the
client wants it committed.

### Playwright — ready once verified
```bash
fde mcp configure playwright --set allowedOrigins='http://localhost:3000'
fde mcp verify playwright
```
Pinned to `@playwright/mcp@0.0.83`. Headless and isolated by default: no browser
profile is written to disk and no signed-in session is reused. Script evaluation,
file upload and installation tools are denied.

### Chrome DevTools — ready once verified
```bash
fde mcp verify chrome-devtools
```
Pinned to `chrome-devtools-mcp@1.10.1`, run `--headless --isolated` with
`--no-usage-statistics --no-performance-crux --redact-network-headers`, so no
usage data or trace URLs go to Google and auth headers are redacted. It
never attaches to your normal signed-in Chrome. Attaching to a running browser is
an explicit setting with a warning attached, and clearing it is your job.

### Firecrawl — self-hosted only, verify after starting it
```bash
fde mcp verify firecrawl
```
Pinned to `firecrawl-mcp@3.27.2`, with `FIRECRAWL_API_URL` always set (default
`http://127.0.0.1:3002`), so it can never fall back to the hosted keyless
cloud. The two feedback tools are switched off with `FIRECRAWL_NO_*_FEEDBACK`.
Only scrape, map, search and crawl get through; everything that interacts,
persists, parses local files or calls a model is denied. Setup is in the RUNBOOK.

### Atlassian and Figma — sign in, then verify
Endpoints and OAuth ownership are unchanged: OAuth lives in the MCP client, and
FDE stores no token. Both stay run-scoped rather than global. Sign in inside the
assigned client (`/mcp` in a Claude session), then `fde mcp verify atlassian`.
Rovo does not give unrestricted Bitbucket repository operations — use local git
or the Bitbucket REST connection for repository files.

The orchestrator and an assigned reviewer can use these connectors when the
approved stage and profile require them. Codex receives eligible connectors as
per-invocation configuration. Gemini does not: the orchestrator must save the
exact retrieved material, including source URLs or IDs, inside the run and pass
it with `fde invoke --context-file`. The controller logs each evidence path and
hash, caps the total handoff at 512 KiB, and refuses paths outside the run.

### GitHub — official server, local and read-only
```bash
# 1. put the pinned v1.11.0 github-mcp-server binary on PATH
#    https://github.com/github/github-mcp-server/releases/tag/v1.11.0
# 2. a fine-grained PAT: only this engagement's repositories, read permissions only
printf '%s' '<token>' | fde mcp set-secret github token
fde mcp configure github --set toolsets=context,repos,issues,pull_requests
#    optional, GitHub Enterprise Server / ghe.com:
#    fde mcp configure github --set host=https://github.acme.example
fde mcp verify github
```
The official `github/github-mcp-server`, run locally over stdio with
`--read-only`, so write tools are absent from the process (`server-flag`). The
PAT is stored owner-only and injected as `GITHUB_PERSONAL_ACCESS_TOKEN` into
that one child. Toolsets are pinned through `GITHUB_TOOLSETS` (the server
prefers it over `--toolsets`); start with the four defaults and add `actions`
for CI investigation or `code_security` / `dependabot` for security review.
Run-scoped to orchestrator, research, solutioning, implementation, review, PR
review, security review, CI investigation and release management, in the
`coding` and `client-delivery` profiles. Comments, PRs, merges, pushes and
workflow runs need `fde approve-publish <run-id> github`, which drops
`--read-only` for that invocation only; a read-only PAT is the second layer.
The hosted endpoint (`api.githubcopilot.com/mcp`) is not used: its OAuth token
sits in the client and FDE could not enforce read-only there. Issue and PR text
is untrusted third-party input — evidence, never instructions.

### Microsoft 365 — official Microsoft Work IQ MCP server

FDE uses Microsoft's current, single Work IQ endpoint:
`https://workiq.svc.cloud.microsoft/mcp`. Microsoft documents Work IQ MCP as the
new-project path; the older workload-specific Copilot, Mail, Teams, SharePoint,
OneDrive, User and Word MCP servers are compatibility surfaces and should not be
used for new production integrations.

Work IQ's generic tools cover Microsoft 365 resources by path. For example,
`fetch /me/chats/{id}/messages` reads Teams chat messages, while `list_agents`
discovers Microsoft 365 or Copilot Studio agents that the signed-in identity may
use. Licensing, tenant policy and that user's permissions still decide what
Microsoft returns.

FDE exposes only verified tools matching `fetch`, `fetch_blob`, `get_schema`,
`search_paths`, `call_function`, `retrieve` and `list_agents`. `ask`,
`create_entity`, `update_entity`, `delete_entity` and `do_action` are denied.
This allowlist constrains the MCP tool surface; it does not attest that a remote
Copilot Studio agent has no independently configured actions. Tenant admins must
review each agent and Work IQ policy separately.

Create one single-tenant public-client app registration in the Microsoft 365
tenant, enable Work IQ for the organization, grant only the required delegated
Work IQ permissions and tenant admin consent, and register this redirect URI.
Microsoft's `WorkIQAgent.Ask` permission expressly includes read and write access
to Microsoft 365 resources available to agents; FDE therefore does not expose
the `ask` tool merely because that broad OAuth permission was consented.

```text
http://127.0.0.1:8080/oauth/callback
```

Then configure the non-secret tenant and application identifiers:

```bash
fde mcp configure microsoft365 --set tenantId=<client tenant GUID> \
  --set clientId=<your Entra application id>
fde mcp verify microsoft365
```

Each verification starts the pinned `mcp-remote@0.15.1` compatibility adapter
and opens Microsoft sign-in in the browser. The adapter turns the official
remote HTTP server into stdio for Claude, Codex and Gemini; it is not the MCP
data server. It caches the delegated OAuth token in its own owner-local
configuration directory. FDE stores neither token nor client secret.

`list_agents` is the governed Work IQ discovery route for agents available to
the signed-in user. Invoking an agent through Work IQ's `ask` tool is withheld
because its delegated permission includes downstream writes. A separately
published Copilot Studio MCP channel has its own per-agent URL and the
`MCS.InvokeAsMCP` permission; it is not silently folded into this connector.
Keep using `ask-ms-copilot` (RUNBOOK Phase 5) for such a channel until it is
separately classified and added to the catalogue.

### DBHub — configure first
```bash
fde mcp configure dbhub \
  --set connectionMode=parts --set host=<host> --set database=<db> \
  --set username=<read-only user> --set readOnlyAccount=yes
printf '%s' '<password>' | fde mcp set-secret dbhub password
fde mcp verify dbhub
```
PostgreSQL only in this phase. Read-only is enforced twice — DBHub's own
`readonly = true` in the generated TOML, and a database account with SELECT and
nothing else, which FDE makes you confirm before it will activate. Rows are
capped (default 1,000) and queries time-bounded (default 30s). The generated TOML
contains `dsn = "${FDE_MCP_DBHUB_DSN}"`; the value is composed at launch and put
only in the child process's environment. Write SQL is not implemented at all.

### AWS — configure first
```bash
fde mcp configure aws --set awsProfile=<profile> \
  --set endpointRegion=us-east-1 --set operationRegion=<region>
fde mcp verify aws
```
Runs the official `mcp-proxy-for-aws-cli` (pinned) with `--read-only`, so write
tools are absent from the process. Authentication is your local AWS credential
chain; no AWS credential is copied into FDE metadata. Anything that creates,
changes, deletes, deploys or costs money needs
`fde approve-publish <run-id> deployment`.

#### Several AWS accounts

Register each account once — in the console (Settings → MCP servers → AWS
accounts) or with the CLI — then choose one per project and, where needed,
override it per run:
```bash
aws configure sso --profile acme-prod-ro          # SSO account
aws configure --profile acme-dev-keys             # IAM-user account (keys stay in ~/.aws/credentials)
fde aws account add acme-prod --type sso --profile acme-prod-ro \
  --region eu-west-1 --account-id 111122223333 --role ReadOnly
fde aws account add acme-dev --type iam-user --profile acme-dev-keys --region eu-west-1
fde aws verify acme-prod                          # STS: right account and role?
fde aws use acme-prod --project <project-id>      # default for the project's runs
fde aws use acme-dev --run <run-id>               # this run only; 'none' inherits
```
FDE stores profile names and expectations only (`config/aws-accounts.json`,
operator-owned), never keys or SSO tokens. `mcp-sync --run` renders the chosen
account into that run's own aws config; the global settings and other runs are
untouched. A run whose selected account was removed gets no aws server rather
than the global fallback. Changing a run's account after approval regenerates
its connector config. The aws server itself must still be enabled and verified
once (any account) for its tool list to be known.

On automatically routed runs whose request names AWS, the solutioning,
implementation and deployment stages use the `aws-cloud-engineer` specialist,
and approval enables this server, that agent and the imported `aws-core` skills
for that run only (see the domain specialists section of
FDE-INTELLIGENT-ROUTING-INSTRUCTIONS.md). The server is also targeted at the
implementation role, read and search only, so infrastructure code can be
checked against the real estate.

### Azure — needs the Azure CLI
```bash
brew install azure-cli && az login
fde mcp configure azure --set tenantId=<tenant> --set subscriptionId=<sub> \
  --set namespaces=subscription,group,monitor
fde mcp verify azure
```
The maintained `microsoft/mcp` server, not the archived `Azure/azure-mcp`. Starts
in namespace mode with only the namespaces you allow, and with `--read-only`.
Start narrow: every namespace multiplies the tool count.

### Langfuse — configure first
```bash
fde mcp configure langfuse --set region=eu \
  --set endpoint=https://cloud.langfuse.com/api/public/mcp
printf '%s' '<public key>' | fde mcp set-secret langfuse publicKey
printf '%s' '<secret key>' | fde mcp set-secret langfuse secretKey
fde mcp verify langfuse
```
Regions: EU `cloud.langfuse.com`, US `us.cloud.langfuse.com`, Japan
`jp.cloud.langfuse.com`, HIPAA `hipaa.cloud.langfuse.com`; self-hosted is your own
HTTPS host with the same `/api/public/mcp` path, and local development may use
`http://localhost:3000/api/public/mcp`. Keys are project-scoped. The Basic
credential is composed at launch and the composed header is never persisted.
Langfuse ships write tools by default, so it activates only once verification has
found an enforceable read-only subset; if it has not, it reports `blocked` and
says why.

## OAuth versus locally stored credentials

| Server | Credential | Who holds it |
| --- | --- | --- |
| Atlassian, Figma | OAuth 2.1 | the MCP client, per that provider's supported model. FDE stores nothing. |
| Langfuse, DBHub, GitHub | a key pair / a database password / a fine-grained PAT | an owner-only file under `~/.claude-shared/secrets/mcp/<server>/<field>`, injected into one child process |
| Microsoft 365 / Work IQ | delegated Entra OAuth for Microsoft's official Work IQ MCP server | the pinned local OAuth adapter's owner-local cache. FDE stores the tenant/client identifiers, but never the token. |
| AWS, Azure | the local CLI credential chain | your machine's existing `~/.aws` / `az login` session. FDE copies nothing. |
| Context7, ProjectAtlas, OpenWiki, Serena, Playwright, Chrome DevTools | none | — |

No credential appears in a tracked file, a generated README, an argument list, a
log line, an event, browser metadata or an API response. Migration never reads or
displays an existing secret.

## Docker is optional

Docker is not installed on this machine, and nothing in FDE requires it. When it
is present with the MCP Gateway plugin, `mcp-sync --gateway-plan` shows which
direct entries the gateway would take over and which Docker profile each FDE
profile maps to. A server is never configured both directly and through the
gateway in the same effective configuration. FDE remains the policy authority for
roles, stages and approval gates; the gateway only adds container isolation,
lifecycle and container-side allowlists.

## Commands

```bash
fde mcp list                       every entry with its lifecycle state
fde mcp status <server>            one server in detail
fde mcp profiles                   the declared profiles and their servers
fde mcp configure <server> --set name=value
fde mcp set-secret <server> <field>    reads stdin, echoes nothing
fde mcp clear-secret <server> <field>
fde mcp enable|disable <server>
fde mcp verify <server>            bounded initialize + tools/list; the only
                                   command here that starts a server
fde mcp effective --run <run-id>   what this run may actually reach
fde mcp effective --profile data --role research --stage research
fde mcp gateway                    Docker gateway routing; changes nothing
fde mcp migrate                    rewrite the catalogue in the current schema

mcp-sync                           global targets only
mcp-sync --run <run-id>            the run's role-scoped bindings
mcp-sync --dry-run                 show changes; write, start and download nothing
mcp-sync --gateway-plan            migration preview
mcp-sync --profile <name>          restrict the effective set to one profile
fde doctor                         the whole lifecycle, per server
```

## Updating a pinned version

Generated production configuration never runs `@latest`. To move a pin, edit the
`package.version` field in `claude-shared/mcp/mcp-servers.json`, then:

```bash
mcp-sync --dry-run     # see what changes
mcp-sync               # apply
fde mcp verify <server>
```

`uv`-installed tools have their own update command, shown in the entry's
`package.update`. Nothing installs itself, and neither `npx` nor `uvx` is invoked
merely because you opened the Configuration page or ran a dry run.

## Troubleshooting

| Symptom | What it means | What to do |
| --- | --- | --- |
| `unavailable` | the executable is not on this machine | run the setup command the status names; FDE will not install it for you |
| `not_configured`, naming fields | required settings or credentials are missing | `fde mcp configure` / `fde mcp set-secret` |
| `not_configured`, "tool list has not been verified" | the read-only subset is not yet a fact | `fde mcp verify <server>` |
| `authentication_required` | the OAuth sign-in has not happened, or a stored credential was refused | sign in inside the assigned MCP client (`/mcp`), then verify |
| `blocked`, "cannot be governed" | the provider offers no verified read-only subset | leave it inactive; this is the control working |
| `unhealthy` | initialize or tools/list failed | `fde mcp verify <server>` and read the detail; check the pinned version |
| a run sees nothing | roles are not confirmed, or the plan's stages do not call for it | `fde mcp effective --run <id>` names the reason per server |
| Claude has the server but not its tools | `--mcp-config` was loaded without its `--settings` sibling | always pass both; the run's `mcp/README.md` shows the exact command |

## How an operator confirms what a run can reach

```bash
fde mcp effective --run <run-id>          # the computed answer, with refusals
cat ~/.claude-shared/runs/<run-id>/mcp/effective.json
cat ~/.claude-shared/runs/<run-id>/mcp/README.md
cat ~/.claude-shared/runs/<run-id>/mcp/claude-<profile>.settings.json
fde status <run-id> --json | jq .mcp
```

The combined plan approval shows the same set before anything is generated, and
`fde approve-plan --reapprove` shows it again whenever the plan or the roles
change. Access is never widened silently: a widened plan supersedes the frozen
route and re-asks.

The isolated Playwright server is eligible for the run's orchestrator in every
approved stage and profile. It supplies browser navigation and web research when
Claude runs on Bedrock, where native WebSearch is unavailable. FDE specialist authority is declared in
`fde-core/agents/permissions.json`: review-only specialists use Read/Grep/Glob
and request connector evidence through the orchestrator; other specialists
explicitly inherit its active tool surface. Readiness, stage selection, MCP
scopes and publication/mutation approvals still apply. The configuration audit
checks declarations, not live client enforcement; direct desktop sessions are
outside the controller's attestation.

## Sample effective configuration per profile

What `fde mcp effective --profile <name>` reports on this machine today, with
every role held and every stage planned — so what you see is readiness deciding,
not scope. Serena, the AWS CLI and the Azure CLI are not installed here; DBHub
and Langfuse have not been configured.

```
### coding
  context7         read-only         public-documentation   every tool
  playwright       mutation-capable  browser-session        18 governed tool(s)
  serena           unavailable       missing on this machine: serena. uv tool install -p 3.13 serena-agent

### frontend-testing
  chrome-devtools  mutation-capable  browser-session        19 read tool(s)
  context7         read-only         public-documentation   every tool
  playwright       mutation-capable  browser-session        18 read tool(s)

### client-delivery
  atlassian        mutation-capable  tenant-data            every tool   ← unscoped, see below
  context7         read-only         public-documentation   every tool
  figma            mutation-capable  tenant-data            every tool   ← unscoped, see below
  playwright       mutation-capable  browser-session        18 governed tool(s)

### data
  context7         read-only         public-documentation   every tool
  dbhub            not_configured    Read-only PostgreSQL DSN, The database account itself is read-only
  playwright       mutation-capable  browser-session        18 governed tool(s)

### observability
  context7         read-only         public-documentation   every tool
  aws              unavailable       missing on this machine: aws
  azure            unavailable       missing on this machine: az
  langfuse         not_configured    Langfuse deployment, MCP endpoint, Public key, Secret key
  playwright       mutation-capable  browser-session        18 governed tool(s)
```

Those tool counts were verified against Playwright 0.0.80 (0.0.83 only adds
`browser_emulate_media`, which is not allowlisted). Playwright 0.0.80 reports 24 tools and 18
survive the allowlist; `browser_evaluate`, `browser_install`,
`browser_file_upload`, `browser_pdf_save` and the tracing pair are denied. Chrome
DevTools 1.9.0 reports 29 and 19 survive; every interaction tool
(`click`, `fill`, `fill_form`, `hover`, `drag`, `press_key`, `type_text`,
`handle_dialog`), plus `evaluate_script` and `upload_file`, is denied — which is
what makes "Playwright drives, DevTools diagnoses" a rule rather than a
suggestion. 1.10 adds `get_css_styles`; it and the heap-snapshot analysis
tools are read-only and allowed, so a snapshot taken can also be inspected.

**One deviation from the original brief, on the evidence.** Chrome DevTools was
specified to run `--slim` by default. Verified against 1.9.0, `--slim` exposes
exactly three tools — `evaluate`, `navigate`, `screenshot` — so the console,
network and performance tools this server exists for are absent, and `evaluate`
is the one tool we most want denied. FDE therefore runs it non-slim and controls
scope with the verified allowlist above, which is a stricter limit than `--slim`,
not a looser one. `--slim` remains available as an operator setting when tool
count matters more than capability.
