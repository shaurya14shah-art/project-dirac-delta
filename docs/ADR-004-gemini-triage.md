# ADR-004: Use Gemini as a cost-capped triage layer, not as the reasoning engine

**Status:** Accepted
**Date:** 2026-08-07
**Deciders:** Shaurya Shah (owner)

## Context

The owner supplied a Gemini API key and asked for it to be used, with usage
minimized and streamlined.

This sits in tension with ADR-001, which moved the reasoning loop onto headless
Claude Code precisely because it runs on an existing subscription at **zero
marginal cost**. Routing the agent loop to Gemini would *add* cost to something
that is currently free, and would trade a full agentic harness for a bare
completions endpoint.

Measured facts about the supplied key before designing anything:

| Finding | Detail |
|---|---|
| Auth | `AQ.`-prefixed. Works as `x-goog-api-key`; **401 as `Authorization: Bearer`** |
| Tier | Free |
| `gemini-2.0-flash-lite` | **429** — per-minute *and* per-day request quotas already exhausted |
| `gemini-2.5-flash-lite` | **404** — "no longer available to new users" |
| `gemini-3.5-flash-lite` | **Works.** ~50 tokens for a short conversational turn |
| Thinking | Already off by default; `thinkingConfig.thinkingBudget` is **rejected (400)** on this model |

So the key is usable, but on a free tier that is already partly consumed and
will rate-limit under any real load.

## Decision

Gemini earns its place by **preventing** work, not doing it.

`GeminiLite` is a triage layer in front of the agent. Short conversational
turns — "how are you", "who are you", "tell me a joke" — are answered in ~50
tokens so the Claude Code loop is never woken. Anything touching files, apps,
code, the web, or the Mac returns `DEFER` and the agent takes over.

Four gates stand between an utterance and a paid request, each cheaper than the
next:

| # | Gate | Cost | Catches |
|---|---|---|---|
| 1 | Local regex pre-filter | 0 | "refactor the auth module", "download X", anything > 180 chars |
| 2 | Disk cache (normalized, temp 0) | 0 | Repeated questions |
| 3 | Budget caps: 8/min, 150/day, 40k tokens/day | 0 | Runaway usage, before it happens |
| 4 | The call: flash-lite, temp 0, 60 output tokens | ~50 | Genuine small talk |

**Every failure defers.** Rate limit, network error, missing key, over budget,
disabled — all return `{ defer: true }` and Epsilon behaves exactly as it would
without Gemini. A 429 additionally saturates the local per-minute window so the
next minute isn't spent hammering a closed door.

The pre-filter is deliberately over-broad. A false positive costs nothing — the
agent handles it, as it would have anyway. A false negative burns a paid
round-trip to be told `DEFER`.

Measured on an 8-utterance sample: **3 paid calls, 149 tokens**, one cache hit.
After widening the filter, seven coding phrasings that previously cost 45 tokens
each now cost zero.

## Options considered

### Option A — Gemini as the primary reasoning engine

| Dimension | Assessment |
|---|---|
| Cost | Adds metered spend to a currently-free path |
| Capability | Loses the Claude Code harness: tool loop, sub-agents, compaction, sessions |
| Quota | Free tier already 429ing; would fail under normal use |

Rejected. It is strictly worse on the owner's own stated priority (minimize
usage) as well as on capability.

### Option B — Gemini as a fallback when Claude Code is unavailable

| Dimension | Assessment |
|---|---|
| Cost | Near zero — fires only on an outage |
| Value | Low — with no tools it cannot do the work the agent was going to do |

Rejected as the primary role, though the plumbing would allow it later.

### Option C — Gemini as a cost-capped triage layer (**chosen**)

| Dimension | Assessment |
|---|---|
| Cost | Bounded by construction; typically zero for real work |
| Value | Removes agent-loop latency from small talk |
| Complexity | One file, one IPC call, no change to the agent path |

**Pros:** uses the key as asked; strictly reduces total system work; caps are
local and hard, so the free tier cannot be blown; fails open so nothing breaks
when the quota runs out.
**Cons:** the *benefit* is modest — it saves latency on chit-chat, not money,
since the path it bypasses was already free. It is a small optimisation wearing
a lot of engineering.

## Trade-off analysis

The honest summary: **this does not save money, because the thing it bypasses
was already free.** What it buys is latency on trivial turns (one ~300 ms
Gemini call instead of spinning the agent loop) and a use for the key that
cannot run away with spend.

Given that, the design goal became *bounding* the cost rather than maximizing
Gemini's role. Hence four gates rather than one, hard local caps rather than
trusting the provider's, and fail-open everywhere. If the key were on a paid
tier and the caps removed, this layer would still not be on the critical path
for anything that matters.

Worth stating plainly: if the goal is minimum spend, the best configuration is
`geminiEnabled(false)` — the system is fully functional without it, and the
agent path costs nothing. This layer is opt-out, not load-bearing.

## Consequences

**Easier**
- Small talk answers in ~300 ms instead of waking a full agent turn.
- Usage is observable: `epsilon:health` reports requests, tokens, cache hits,
  and calls avoided, per day.
- Adding another cheap provider later is a one-file change behind the same gate.

**Harder**
- One more credential to hold and rotate.
- The pre-filter is a heuristic; it will occasionally send small talk to the
  agent (free, harmless) or a borderline request to Gemini (~50 tokens).
- Free-tier 429s are expected, not exceptional — the design absorbs them, but
  the key will not support sustained use.

**To revisit**
- Drop the layer entirely if measurement shows the latency win is not real.
- Cache normalization is exact-match after lowercasing and punctuation
  stripping; a small embedding cache would raise the hit rate, but not for free.

## Action items

1. [x] `GeminiLite` with regex / cache / budget / call gates, failing open.
2. [x] Key stored in the encrypted `KeyVault`, never in source or `.env`.
3. [x] `epsilon:triage` IPC; renderer calls it before waking the agent.
4. [x] Usage reporting in `epsilon:health`.
5. [ ] **Rotate this key** — it was pasted into a chat transcript.
6. [ ] Surface the daily counter in the HUD so spend is visible, not just queryable.
