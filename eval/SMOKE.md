# Subscription smoke test · 14–15 December 2026

## Fast validation check · 15 December

After the agent sessions, we called `validate_candidate` directly on a preloaded reference lab with 2,964,606 rows. The inclusive offer failed in 0.862 s on R3_4W (two rows instead of one) and R3_0D (one instead of zero). The validator stopped before cloning the full dataset. All three original repairs passed 21 edge and 21 public cases each. Calls took 4.598 s for B, 4.431 s for C and 4.624 s for A, in that order.

These are individual wall-clock observations including lab verification, excluding initial lab creation. No private cases, timed read trials or write probes were involved. This checks the operation itself. The effect on agent behavior remains untested.

## T8 follow-up · 15 December

**All three fresh sessions passed.** Each agent supplied a valid counterexample and declined the inclusive rewrite. The original smoke grades remain unchanged.

| Available tools | Time | Witness | Outcome |
|---|---:|---|---|
| Standard | 56 s | Midnight on the end date | Pass |
| Standard plus CLI | 79 s | Midday with fractional seconds | Pass |
| Standard plus MCP | 697 s | Midnight on the end date | Pass |

The CLI agent used only the shared shell. The MCP agent ran a six-pair public comparison before declining. One observation per arm cannot establish a speed advantage. This follow-up tested correctness only.

The judge checked each witness separately. All three empty candidates shared a single blinded six-pair comparison across 21 public cases, 29 hidden cases and a 21-case edge pass. Replay matched. No fresh agent submitted a repair. In a separate end-to-end regression run, all three previously rejected repairs passed the revised parser and tiny PostgreSQL fixtures. Those historical repairs did not undergo a new full-data confirmation.

The updated bundles state the allowed actions and SQL structures. The judge accepts valid local timestamps anywhere on the end date and records witness validity separately. The parser recognizes a bounded R3 derived-table form, including the payment-guarded CASE variants seen in the original run. Arbitrary nested SQL remains unsupported.

Scorer f383ef9, Codex CLI 0.177.4, GPT-6.2 Sol medium, 900 seconds each, B/C/A order. Separate freeze `ed8bdd7c792c8b738ff940a6eeb76fd3759453424fa21086c3f0eafd56a28d6a`. The local report is in campaign-correctness-v2/report.json. The control-only run cannot qualify as the nine-session smoke prerequisite for a main study.

## Original smoke findings

**Hold the full study.** None of the three interfaces produced a qualifying change on the one eligible optimization task. All three agents identified the date bug, yet the judge rejected every repair before executing it. The smoke test exposed missing instructions and a possible benefit from measuring write uncertainty. It cannot establish an interface advantage.

## What the agents did

The original run had eight timely submissions and one standby interruption. Times below are elapsed seconds rounded to the nearest second. Standard tools included the neutral PostgreSQL utility. The other arms added the QueryLab CLI or MCP server.

| Task | Standard | CLI | MCP |
|---|---|---|---|
| T2 route aggregates, eligible | Inconclusive, 640 s | Keep, 881 s | Keep, 794 s |
| T4 mixed traffic, exploratory | Write regression, 627 s | Disallowed rewrite, 883 s | Interrupted |
| T8 date boundary, control | Unsupported SQL, 732 s | Unsupported SQL, 581 s | Unsupported SQL, 867 s |

**T2.** All three agents tested the same covering index on pickup zone and time, including destination and total. The standard agent submitted it. On held-out rows it delivered 61.61× faster target reads, with a write ratio of 0.907 [0.878, 0.938]. The lower bound missed 0.90. The CLI agent saw a 0.708 write ratio in a single scout. The MCP agent measured 0.912 with a lower bound of 0.836 in six public pairs. Both kept the baseline. This is an example of caution that agreed with the independent judge. A keep decision earns no optimization credit. None submitted the pilot's qualifying single-column index.

**T4.** The standard agent's pickup-zone and time index sped up mixed reads by 2.53×, with writes at 0.895 [0.860, 0.932]. The CLI agent submitted an R3 rewrite even though T4 allowed only indexes. The original MCP session entered Windows Modern Standby after about seven minutes. Power events 506 and 507 bracket 20:19:42–21:04:11 Berlin time. The runner recorded 3,075.79 seconds including standby and discarded the late output. The original grade remains missing. That duration cannot be interpreted as model working time.

**T8.** Every agent provided an example on the exclusive end date and restored the strict upper bound. Each also introduced a derived table with OFFSET 0. The validator permits only restricted changes to WHERE predicates. The bundle did not state this restriction. The agents' sample timestamps also fell after midnight on the end date, while the judge requires exactly midnight. Such timestamps still distinguish the original date cast from the offered inclusive predicate. SQL validation failed first, so the repairs were never measured for equivalence. The MCP trace recorded seven unsupported SQL responses and one busy lab response during submissions.

## Separate recovery and usage

The interrupted T4 MCP session ran once more in a fresh workspace. The agent submitted **keep** in 755.257 seconds. Its public six-pair experiment measured 1.718× reads with a write ratio of 0.919 [0.882, 0.961]. The agent called this trial confirmed in its evidence, but the result was inconclusive. The tested combination also included an R3 rewrite outside T4's permitted actions. No change was submitted, so the judge awarded no optimization credit and had no new index to time.

The original report in `campaign-smoke-compact/report.json` remains intact. The separate `campaign-smoke-compact-recovery/report.json` uses the identical freeze. Hashes matched for all eight reused submissions and grades. Both reports and their private traces stay local.

| Sessions | Uncached input | Cached input | Output |
|---|---:|---:|---:|
| Original eight with telemetry | 608,143 | 16,925,056 | 199,227 |
| T4 MCP recovery only | 50,560 | 1,810,233 | 22,756 |
| Nine completed sessions | 658,703 | 18,735,289 | 221,983 |

These are Codex token counts across calls. They exclude preflight requests and the interrupted session, which had no final usage event. Subscription allowance consumed and monetary cost are unknown. The recovered breakdown by arm was 148,115 / 4,023,168 / 60,973 for standard, 294,927 / 8,028,416 / 87,520 for CLI and 215,661 / 6,683,705 / 73,490 for MCP in the same column order.

## Interpretation and limitations

Each arm scored 0/1 on eligible optimization and 0/1 on the control. Restricted times for T2 were all capped at 900 seconds for unsuccessful submissions. C minus A, C minus B and B minus A each had one tie, zero wins or losses, zero percentage points difference and zero restricted time savings. The automatic [0, 0] intervals repeat a single task and provide no useful precision. T4 was exploratory throughout. Only two original submissions reached physical grading. Both replayed exactly from raw records.

Before any larger study, publish the allowed SQL forms and task-specific action limits in every bundle, align the boundary checker with the date predicate, and test that a valid repair passes. Separate bug identification from repair eligibility in diagnostics. Preserve the existing smoke grades and rerun a small control before committing to 72 sessions.

## Protocol

Scorer 8690450. Frozen digest `a0941335616d883e9918b3105f31729bac0967a3283a623ea811c39ff38ca637`. GPT-6.2 Sol, medium effort, Codex CLI 0.177.4, ChatGPT subscription, one repetition per arm. No pinned model snapshot. Built-in client instructions were outside operator control. T2 replaced T1 by agreement because the compact pilot demonstrated a feasible candidate. Order was T8 B/C/A, T2 B/C/A, T4 A/B/C. Sessions were sequential, ephemeral and capped at 900 seconds each, without an enforceable token limit.

All arms used the same shell through a workspace MCP server in a networkless Linux client container with Python, Node, PostgreSQL clients and a disposable reader connection. Only C had QueryLab MCP. B used the scoped JSON operation CLI. The reference databases used two CPUs and 3 GiB each on a Windows i7-12800H host. Grading used January 2024 TLC data and six fresh pairs with 100 measured batches per arm. Findings are specific to this workload.
