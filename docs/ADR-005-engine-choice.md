# ADR-005: Multiple selectable reasoning engines, defaulting off Claude quota

**Status:** Accepted
**Date:** 2026-08-08
**Deciders:** Shaurya Shah (owner)

## Context

ADR-001 put the reasoning loop on headless Claude Code for "zero marginal
cost". That was true of dollars and false of everything else: `claude auth
status` reports `authMethod: claude.ai`, `subscriptionType: pro`, so every turn
spent the owner's Claude Pro allowance. The HUD compounded it by displaying a
hardcoded `NVIDIA / Llama-3.1-405B` regardless of what was running. The owner
asked, reasonably, to stop spending that quota.

The hard part is that Claude Code *is* the agentic capability — the tool loop,
observation feedback, sub-agents, session resume. Moving off it means writing
that loop.

## Decision

Four selectable engines behind one interface, defaulting to NVIDIA NIM with a
local Ollama fallback. Claude Code stays available but is never auto-selected.

`ToolLoopSession` implements the loop the other engines lack: call the model,
run the tools it asks for, **feed the results back into context**, iterate to a
terminal message. It emits the same events as `ClaudeCodeSession`, so the
orchestrator and HUD cannot tell them apart. `ToolHost` supplies the tools
Claude Code used to provide (read/write/edit/list/glob/grep/bash) and speaks
MCP to the existing `epsilon-desktop` server, so all 31 desktop tools work on
every engine — 38 tools total.

Every model listed was probed for genuine structured `tool_calls` first:

| Model | Tool calls | Latency |
|---|---|---|
| `nvidia/nemotron-3-super-120b-a12b` (default) | ✓ | 2.5s |
| `nvidia/llama-3.3-nemotron-super-49b-v1.5` | ✓ | 17s |
| `nvidia/nemotron-3-ultra-550b-a55b` | ✓ | 3.3s (often 503; pool retries) |
| `meta/llama-3.3-70b-instruct` | ✓ | 86s cold |
| `z-ai/glm-5.2` | ✓ | 214s — listed, but impractical |
| `gemma4:latest` (Ollama) | ✓ | local |
| `qwen2.5-coder:14b` | ✗ writes calls as prose | local |

`deepseek-ai/deepseek-v4-pro` from the supplied snippet does not exist on NIM
(410, and no `deepseek-v*` in the 99-model catalogue).

**Key pooling.** All four supplied NVIDIA keys see the same catalogue, so they
are not model-specific — they are a pool, rotated on 429/503. This is load
bearing, not theoretical: Nemotron Ultra returned 503 on key 1 and succeeded on
key 2 in 3.3s.

**Small-context engines get fewer tools.** 38 tool schemas consumed most of
gemma4's context, so it hit `finish_reason: length` before it could write an
answer. Local engines get a curated 16-tool allowlist.

## Options considered

**A — Stay on Claude Code.** Best capability, but fails the request outright.
**B — One replacement engine.** Simpler, but locks in a single provider's
availability; NIM 503s often enough that a fallback is not optional.
**C — Selectable engines behind one interface (chosen).** More surface, but the
loop is written once and every engine reuses it, including any added later.

## Consequences

**Easier** — no Claude quota is spent by default; billing is visible in `/diag`
next to every choice; engines are switchable by picker or by phrase ("use
nemotron ultra", "run local"); a new OpenAI-compatible provider is a registry
entry.

**Harder** — multi-step autonomy is weaker than Claude Code, particularly
locally; `ToolLoopSession` is now ours to maintain; vision is dropped on
non-Claude engines rather than silently mangled.

**To revisit** — streaming token output (currently whole-message); parallel
tool execution is implemented but untested at width; `glm-5.2` should be
dropped unless its latency improves.

## Action items

1. [x] `ToolLoopSession`, `ToolHost`, engine registry, key pooling.
2. [x] Engine + model picker in `/diag`, with billing shown per engine.
3. [x] Phrase-based switching with word-boundary matching and aliases.
4. [x] Truthful engine label in the HUD.
5. [ ] Streaming deltas for non-Claude engines.
