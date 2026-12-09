# ADR-001: Use headless Claude Code as Agent Epsilon's reasoning runtime

**Status:** Accepted
**Date:** 2026-08-06
**Deciders:** Shaurya Shah (owner)

## Context

Agent Epsilon v45 called OpenRouter directly from the Electron renderer with a
hardcoded key, and hand-rolled what was meant to be an agent loop.

Two things forced a decision:

1. **Cost.** The build was on metered API credits. The installed key was free
   tier with a $0.10 ceiling and $0.043 remaining, pointed at paid `openai/gpt-4o`.
   Every session burned real money and the key died mid-conversation. Any design
   that keeps a metered API in the hot path has this problem permanently.
2. **It was not agentic.** `LLMService.analyzeIntent()` asked the model to emit a
   JSON block inside prose, regex-scraped it, ran the actions through
   `Promise.all`, and **threw the results away**. The model never saw whether an
   action succeeded, so it could not chain steps, verify, or recover. A prose
   fallback (`if (aiResponse.includes('create'))`) fired 3D-scene mutations on
   substring hits.

Constraint discovered during survey: `claude` 2.1.220 is already installed and
authenticated on this machine against the user's Claude subscription.

## Decision

Agent Epsilon does not implement an agent loop. It runs **Claude Code headlessly
as a long-lived child process** and acts as a holographic front-end over it,
extending its capabilities with an MCP server for macOS desktop control.

```
claude -p --input-format stream-json --output-format stream-json --verbose \
  --include-partial-messages --model opus --effort xhigh \
  --session-id <uuid> --mcp-config <epsilon-desktop> \
  --append-system-prompt <persona> --permission-mode <policy>
```

## Options considered

### Option A — Keep the hand-rolled loop, fix it against the Anthropic API

| Dimension | Assessment |
|---|---|
| Complexity | High — loop, streaming, tool schemas, compaction, sub-agents, retries all become ours |
| Cost | Metered per token. Fails the hard requirement. |
| Time to market | Weeks |
| Team familiarity | High |

**Pros:** total control over model, sampling, routing; no external binary.
**Cons:** rebuilds what Claude Code already does well; recurring cost; every
context-management feature is ours to write and maintain.

### Option B — Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) in-process

| Dimension | Assessment |
|---|---|
| Complexity | Medium |
| Cost | Metered per token (API key auth). Fails the hard requirement. |
| Scalability | Good |
| Team familiarity | Medium |

**Pros:** the Claude Code harness as a library — built-in tools, hooks, subagents.
**Cons:** authenticates with an API key, so it does not solve cost. Runs
in-process, so a wedged tool can stall Electron's main loop.

### Option C — Headless Claude Code subprocess (**chosen**)

| Dimension | Assessment |
|---|---|
| Complexity | Low–medium — process supervision + NDJSON parsing |
| Cost | **Zero marginal.** Runs on the existing subscription. |
| Scalability | Fine for a single-user desktop app |
| Team familiarity | High |

**Pros:** zero marginal cost; a real, battle-tested tool loop with observation
feedback; sessions, compaction, sub-agents, and permission gating for free; MCP
support makes the ecosystem open-ended; crash-isolated from the HUD.
**Cons:** hard dependency on an installed, authenticated binary; no per-request
model/sampling control; subprocess IPC to manage.

### Option D — Local model via Ollama

| Dimension | Assessment |
|---|---|
| Cost | Zero |
| Capability | Well below what agentic desktop control needs |

Rejected on capability. Retained as an offline degraded mode, not the default.

## Trade-off analysis

Cost is a hard requirement, which eliminates A and B outright — they differ from
C only in *who writes the loop*, and C's loop is better than one we would write.

The real cost of C is the binary dependency. That is acceptable: it is already
installed, the failure mode is detectable at boot with actionable guidance, and
the session interface is narrow enough that an API-backed implementation can be
slotted behind it later if a user wants metered mode.

Losing per-request model routing is a genuine loss on paper and no loss in
practice: v45's router was `text.length < 15 ? fast : heavy`, which is not a
routing strategy. `--model` and `--effort` cover the real need.

## Consequences

**Easier**
- Multi-step autonomous work actually works — results feed back into context.
- Sub-agents, compaction, and session resume arrive with no code.
- Any MCP server the user installs becomes an Epsilon capability for free.
- No API keys in the reasoning path, so the largest credential-leak surface is gone.

**Harder**
- Epsilon requires Claude Code installed and logged in.
- Debugging spans three processes (Electron main, `claude`, MCP server).
- We inherit Claude Code's release cadence and CLI surface.

**To revisit**
- Share one MCP server across sessions if concurrent agents exceed ~5.
- Re-add a metered API provider behind the same interface if users ask for it.
- Pin a known-good `claude` version once the CLI surface we depend on is exercised.

## Action items

1. [x] `ClaudeCodeSession` — duplex NDJSON process with supervision and restart.
2. [x] `epsilon-desktop` MCP server for the macOS/browser/3D ecosystem.
3. [x] `AgentOrchestrator` for concurrent sessions.
4. [x] Remove the OpenRouter path and the prose-scraping intent parser.
5. [ ] Boot-time preflight UI when `claude` is missing or unauthenticated.
6. [ ] Pin/verify the minimum supported `claude` version.
