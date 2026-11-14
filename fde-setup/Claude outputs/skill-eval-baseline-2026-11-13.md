# SkillEvaluator baseline — 2026-11-13

`fde skills eval` · SkillEvaluator v0.8.0 (8149356e) · Tier 1, `--no-llm` · advisory. Static checks of skill text only.

65 skills · score 72.0–90.2 (none below 70) · security: 24 clean, 24 partial (path mentions), 13 findings, 4 incomplete

## Needs a look

| Skill | Score | State | Top finding |
|---|---|---|---|
| addy-agent-skills/api-and-interface-design | 88.5 | findings | Tool Misuse: DELETE /api/tasks/:id |
| addy-agent-skills/security-and-hardening | 85.5 | findings | YARA Match: Model; disable security |
| addy-agent-skills/source-driven-development | 86.0 | findings | YARA Match: model; ignore previous instructions |
| archify/archify | 88.8 | incomplete | unknown |
| egm/egm-brainstorm | 88.5 | incomplete | reference_missing, static_parse_limit |
| egm/egm-draft | 88.5 | findings | Prompt Injection: <!-- Provide a high-level summary of the feature, th |
| evo/discover | 72.0 | findings | System Prompt Leakage: output prompt |
| evo/npm/discover | 72.0 | findings | System Prompt Leakage: output prompt |
| evo/npm/optimize | 87.5 | findings | System Prompt Leakage: output prompt |
| evo/npm/subagent | 86.2 | findings | System Prompt Leakage: output prompt |
| evo/optimize | 87.5 | findings | System Prompt Leakage: output prompt |
| evo/subagent | 86.2 | findings | System Prompt Leakage: output prompt |
| fde-core/agent-config-audit | 88.5 | incomplete | unknown |
| fde-core/agents-sync | 84.8 | findings | Agent Snooping: ~/.gemini/settings.json |
| fde-core/brag | 76.2 | incomplete | analyzer_runtime_error, reference_missing |
| fde-user/humanizer | 77.5 | findings | Anti-Refusal: without warning |
| rea/reverse-engineer-anything | 84.8 | findings | SkillSpector aggregate risk score 53/100 exceeds the policy threshold |

Most findings are pattern matches on text that *describes* attacks or templates (e.g. HTML comments flagged as prompt injection). Triage each before acting.

## All scores

| Skill | Score | Grade | Security |
|---|---|---|---|
| addy-agent-skills/api-and-interface-design | 88.5 | B | findings |
| addy-agent-skills/debugging-and-error-recovery | 84.8 | B | clean |
| addy-agent-skills/deprecation-and-migration | 88.5 | B | clean |
| addy-agent-skills/documentation-and-adrs | 88.5 | B | partial-references |
| addy-agent-skills/performance-optimization | 86.2 | B | partial-references |
| addy-agent-skills/security-and-hardening | 85.5 | B | findings |
| addy-agent-skills/source-driven-development | 86.0 | B | findings |
| archify/archify | 88.8 | B | incomplete |
| egm/egm-bootstrap | 82.5 | B | partial-references |
| egm/egm-brainstorm | 88.5 | B | incomplete |
| egm/egm-draft | 88.5 | B | findings |
| egm/egm-drift-report | 87.2 | B | clean |
| egm/egm-resolve | 89.8 | B | partial-references |
| egm/egm-review | 82.5 | B | partial-references |
| egm/egm-review-loop | 85.5 | B | partial-references |
| evo/discover | 72.0 | C | findings |
| evo/finetuning | 88.5 | B | partial-references |
| evo/infra-setup | 87.2 | B | clean |
| evo/npm/discover | 72.0 | C | findings |
| evo/npm/infra-setup | 87.2 | B | clean |
| evo/npm/optimize | 87.5 | B | findings |
| evo/npm/report | 88.5 | B | partial-references |
| evo/npm/ship | 86.0 | B | clean |
| evo/npm/subagent | 86.2 | B | findings |
| evo/optimize | 87.5 | B | findings |
| evo/report | 88.5 | B | partial-references |
| evo/ship | 86.0 | B | clean |
| evo/subagent | 86.2 | B | findings |
| fde-core/agent-config-audit | 88.5 | B | incomplete |
| fde-core/agents-sync | 84.8 | B | findings |
| fde-core/brag | 76.2 | C | incomplete |
| fde-core/ci-diagnose | 76.2 | C | clean |
| fde-core/client-context | 80.0 | B | clean |
| fde-core/context-budget | 86.0 | B | partial-references |
| fde-core/crosscheck | 79.5 | C | partial-references |
| fde-core/design-system | 81.5 | B | clean |
| fde-core/design-to-code | 79.0 | C | clean |
| fde-core/eli5 | 78.5 | C | clean |
| fde-core/engage | 89.8 | B | partial-references |
| fde-core/evo-experimentation | 86.8 | B | partial-references |
| fde-core/feature-specs | 83.8 | B | partial-references |
| fde-core/handover | 86.0 | B | partial-references |
| fde-core/harness-evaluation | 86.8 | B | partial-references |
| fde-core/implementation | 86.8 | B | partial-references |
| fde-core/jira-delivery | 75.0 | C | partial-references |
| fde-core/mcp-usage | 88.0 | B | partial-references |
| fde-core/product-discovery | 84.2 | B | clean |
| fde-core/quality-gates | 86.8 | B | partial-references |
| fde-core/release-observability | 80.2 | B | clean |
| fde-core/repo-init | 87.2 | B | partial-references |
| fde-core/retrospective | 88.5 | B | clean |
| fde-core/scm-pr-review | 73.8 | C | clean |
| fde-core/task-init | 84.2 | B | clean |
| fde-core/tdd-evidence | 86.8 | B | clean |
| fde-core/ui-prototype | 81.5 | B | clean |
| fde-core/verification-evidence | 89.8 | B | partial-references |
| fde-user/humanizer | 77.5 | C | findings |
| fde-user/i-have-adhd | 90.2 | A | partial-references |
| ponytail/ponytail | 84.8 | B | clean |
| ponytail/ponytail-audit | 84.2 | B | clean |
| ponytail/ponytail-debt | 84.2 | B | partial-references |
| ponytail/ponytail-gain | 83.5 | B | clean |
| ponytail/ponytail-help | 87.2 | B | clean |
| ponytail/ponytail-review | 88.5 | B | clean |
| rea/reverse-engineer-anything | 84.8 | B | findings |
