# Agent Epsilon — Ecosystem Architecture (v46.1)

Status: implemented in `electron/core/`.
Supersedes the v45 design in which the renderer called OpenRouter directly.

---

## 1. Requirements

### Functional

| # | Requirement |
|---|---|
| F1 | Credentials work reliably and are never extractable from the shipped app. |
| F2 | Epsilon is *truly agentic*: it plans, calls tools, reads the results, self-corrects, and iterates until the task is done — not a single prompt/response with fire-and-forget side effects. |
| F3 | Epsilon operates across ecosystems: filesystem, shell, macOS apps, keyboard/mouse, clipboard, a real browser, the web, and the 3D Dirac-Delta workspace. |
| F4 | Multiple agents run concurrently and independently (multi-terminal, sub-agents). |
| F5 | Conversations persist and resume across app restarts. |
| F6 | Epsilon writes, runs, and debugs code, and downloads files onto the Mac. |
| F7 | Hands-free: the operator says "Epsilon" and it responds, with barge-in to interrupt. |
| F8 | Full control of the machine by default, with narrower modes one command away. |

### Non-functional

| # | Requirement |
|---|---|
| N1 | **Zero marginal API cost.** The reasoning loop must run on the user's existing Claude subscription, not metered API credits. |
| N2 | First token < 2s on a warm process. |
| N3 | A crash in the reasoning engine must not take down the HUD. |
| N4 | Single-user desktop app; no server, no horizontal scale requirement. |

N1 is the constraint that determines the whole design.

---

## 2. The decisive choice: Claude Code as the runtime

The v45 build hand-rolled an agent loop against the OpenRouter HTTP API. That
approach fails F2 and N1 simultaneously: it burns metered credits per token,
and the "loop" was not a loop at all (see §6).

Claude Code is already installed on this machine (`claude` 2.1.220) and
authenticated against the user's subscription. Run headlessly it is a complete,
production-grade agent harness: a real tool-calling loop with observation
feedback, context compaction, sub-agents, permission gating, session
persistence, and a built-in tool set (Read/Write/Edit/Bash/Glob/Grep/WebSearch/
WebFetch/Task).

So Epsilon does not *implement* an agent runtime. Epsilon **is a holographic
front-end over a headless Claude Code process**, extended with an MCP server
that grants it the macOS desktop.

```
┌──────────────────────── Electron renderer (untrusted) ─────────────────────────┐
│  Dirac-Delta 3D workspace   │   Epsilon HUD / chat / canvas / voice dots       │
│                        EpsilonBrain.js  (thin IPC client — holds no secrets)   │
└──────────────────────────────────┬─────────────────────────────────────────────┘
                                   │ contextIsolated IPC  (epsilon:*)
┌──────────────────────────────────┴─────────────────────────────────────────────┐
│                        Electron main process (trusted)                         │
│                                                                                │
│   AgentOrchestrator ──── spawns//supervises N ──▶ ClaudeCodeSession             │
│         │                                              │                       │
│         │ PolicyEngine (allow/deny per tool)           │ NDJSON duplex stdio    │
│         │ KeyVault (safeStorage; ancillary keys only)  │                       │
│         │ EpsilonBridge (unix socket)                  ▼                       │
│         │                                    ┌──────────────────────┐          │
│         └───────────── serves ──────────────▶│  claude -p           │          │
│                                              │  --input-format      │          │
│                                              │      stream-json     │          │
│                                              │  --output-format     │          │
│                                              │      stream-json     │          │
│                                              └───────┬──────────────┘          │
└──────────────────────────────────────────────────────┼─────────────────────────┘
                                                       │ spawns (--mcp-config)
                                          ┌────────────┴──────────────┐
                                          │  epsilon-desktop MCP      │
                                          │  (stdio JSON-RPC)         │
                                          │  apps · keyboard · clip · │
                                          │  browser · voice · scene  │
                                          └───────────────────────────┘
```

**Trust boundary:** the renderer is treated as hostile. It can *request*
actions; it can never read a credential, and it cannot execute anything the
PolicyEngine has not cleared.

---

## 3. Components

### 3.1 `ClaudeCodeSession` — the brain

One long-lived child process per agent:

```
claude -p
  --input-format stream-json --output-format stream-json --verbose
  --include-partial-messages       # token-level streaming into the HUD
  --model opus --effort xhigh      # deep reasoning for agentic work
  --session-id <uuid>              # stable, resumable identity
  --mcp-config <epsilon desktop server>
  --append-system-prompt <Epsilon persona>
  --permission-mode <from PolicyEngine>
```

Why a **persistent duplex process** rather than one `claude -p "..."` per turn:

| | Spawn-per-turn | Persistent duplex |
|---|---|---|
| Turn latency | ~1.5–3s process + MCP boot | ~0 |
| Conversation state | Re-read from disk via `--resume` | In memory |
| MCP servers | Re-handshaked every turn | Booted once |
| Prompt cache | Cold-ish each spawn | Warm |
| Interrupt mid-task | Kill the process | Graceful, in-band |

The session translates the NDJSON event stream into a normalized event bus the
HUD consumes: `text_delta`, `thinking`, `tool_start`, `tool_result`, `turn_end`,
`error`. It also owns restart-on-crash with exponential backoff (N3).

### 3.2 `epsilon-desktop` MCP server — the ecosystem

Claude Code brings files, shell, and web. Everything that makes Epsilon a
*JARVIS* rather than a coding agent is added here as MCP tools:

| Pack | Tools |
|---|---|
| `apps` | `list_apps`, `open_app`, `focus_app`, `close_app`, `list_windows` |
| `input` | `type_text`, `press_key`, `click` |
| `clipboard` | `clipboard_read`, `clipboard_write` |
| `browser` | `browser_navigate`, `browser_read`, `browser_click`, `browser_type` — an **offscreen** window the user never sees, for reading the web. Showing the user a page is `open_url`, which hands it to their own browser. The in-app overlay was removed in v46.6. |
| `voice` | `speak` |
| `files` | `download_file`, `list_downloads`, `reveal_in_finder` |
| `coding` | `open_in_editor`, `run_in_terminal`, `open_url` |
| `screen` | `screenshot` — the agent can look at what the user sees, and verify its own GUI work |
| `system` | `system_info`, `network_status`, `notify` |
| `workspace` | `scene_add`, `scene_delete`, `scene_transform`, `workspace_mode` — the 3D Dirac-Delta workspace as a first-class tool surface |
| `canvas` | `render_artifact` |

31 tools in total, joining Claude Code's own 30 for 61 available to each agent.

**Coding** needs almost nothing from this server: Claude Code already brings
Read/Write/Edit/Glob/Grep/Bash, and `sovereign` mode leaves Bash unrestricted, so
`npm`, `git`, `cargo`, `pytest`, and the rest just work. What the server adds is
the part a headless harness cannot do — `run_in_terminal` opens a *visible*
window for dev servers and installers (output goes to the operator's screen, not
back to the model, so plain Bash stays the right tool when the result must be
read), and `open_in_editor` puts a freshly scaffolded project in front of them.

The MCP server is a **separate process**, so a hung AppleScript cannot block
either Electron's main loop or Claude's reasoning. Tools that need Electron
objects (BrowserWindow, WebContentsView, the 3D scene) round-trip over a unix
domain socket to `EpsilonBridge` in the main process.

Why MCP rather than a bespoke tool protocol: Claude Code already knows how to
discover, schema-validate, permission-gate, and retry MCP tools. And it makes
the ecosystem open — any third-party MCP server the user adds (GitHub, Linear,
Notion, Slack, Gmail) becomes an Epsilon capability with no code change. That is
what "multi-ecosystem" means here.

### 3.3 `PolicyEngine` — the authority boundary

The v45 system prompt said *"Full terminal power… DO NOT ask"* and piped model
output straight into `exec()`. The authority is now explicit, enforced by the
harness through `--permission-mode` / `--allowedTools` / `--disallowedTools`,
and switchable at runtime.

| Mode | Shell | Files | Prompts | For |
|---|---|---|---|---|
| `readonly` | none | read only | n/a | watching, research, dictation |
| `guarded` | read-only allowlist | workspace roots | fails closed | untrusted or exploratory work |
| **`sovereign`** *(default)* | unrestricted | whole account | none | real engineering work |

`sovereign` sends **no allowlist at all** rather than an exhaustive one — a
finite list would silently cap tools nobody enumerated, including third-party
MCP servers added later.

The remaining restraint lives in the persona, not the harness: Epsilon is told
to confirm before destructive, irreversible, or wide-blast-radius actions. That
is a behavioral norm and not a security control, which is stated plainly in
[ADR-003](ADR-003-full-control.md) along with the prompt-injection exposure it
accepts. Switching modes relaunches each agent — permission flags are launch
arguments — and conversations survive via `--resume`.

### 3.3b `WakeWord` — hands-free activation

One continuous recognizer for the whole app, driving a small state machine:

```
dormant ──"epsilon…"──▶ armed ──utterance──▶ dispatch ──▶ dormant
   ▲                      │
   └──── 8s timeout ──────┘
```

Two details carry the experience:

- **Same-breath commands.** "Epsilon, open Safari" dispatches immediately with
  the trailing clause as the command. A bare "Epsilon" arms and waits.
- **Barge-in.** "Epsilon, stop" is matched against *interim* results, so it
  lands mid-sentence instead of after the recognizer finalizes the phrase.

The listener is torn down — not paused — while TTS speaks, because a suspended
recognizer keeps buffering and replays macOS `say` output back in as a command.
The recognizer also stops itself roughly every minute, so `onend` restarts it.
The mic button becomes "listen now": a press arms directly, skipping the wake
word. A hairline at the top of the HUD shows dormant, and breathes when armed.

### 3.3c `GeminiLite` — the cheap front door

Small talk does not need an agent. `GeminiLite` answers short conversational
turns on `gemini-3.5-flash-lite` in ~50 tokens so the Claude Code loop stays
asleep, and returns `DEFER` for anything touching files, apps, code, the web,
or the Mac. Four gates, each cheaper than the next:

| # | Gate | Cost |
|---|---|---|
| 1 | Local regex pre-filter (over-broad on purpose) | 0 |
| 2 | Disk cache, normalized, temp 0 | 0 |
| 3 | Hard caps: 8/min, 150/day, 40k tokens/day | 0 |
| 4 | The call: 60 output tokens max | ~50 |

Every failure path — 429, network, missing key, over budget — defers, so the
system is identical to having no Gemini at all. The supplied key is free-tier
and already partly consumed, which the design absorbs rather than fights.
Honest accounting of what this does and does not buy is in
[ADR-004](ADR-004-gemini-triage.md): it saves latency on trivial turns, not
money, because the path it bypasses was already free.

### 3.3d `ContextGraph` + `/mem` — what Epsilon has touched

Every tool call already streams through the orchestrator on its way to the HUD.
`ContextGraph` taps that stream and folds it into a graph — sessions, turns,
files, directories, commands, URLs, apps — which `/mem` renders as an
Obsidian-style force graph with a live context sidebar and a file-access list.

It costs **nothing**: no model is asked to summarize anything, so opening `/mem`
is a disk read, not an inference. Writes are debounced, nodes are capped at
1200 with least-recently-touched eviction, and the whole thing fails silently
rather than ever breaking a turn.

Two details that took iteration:

- **Canonical paths.** macOS symlinks `/tmp` → `/private/tmp`, and a path is
  usually recorded *before* the command that creates it runs — so `realpath`
  throws and the same file lands twice. Resolution walks up to the nearest
  existing ancestor and re-attaches the remainder.
- **Truth at display time.** Existence, size, and file-vs-directory are
  re-checked when the snapshot is built, not when the event arrived. Otherwise
  a directory created mid-turn shows as a missing file forever.

### 3.3e Speech input — `PushToTalk` + `SpeechToText`

One explicit chain, no guessing:

```
press mic → record → (press again, or 1.5s silence) → transcribe → send as text → response
```

The transcript is submitted through exactly the same path as typing, so there
is no second code path to keep working.

**Why the old design never worked.** It relied on `webkitSpeechRecognition`,
which in Electron fails with `network` — no credentials for Google's speech
endpoint — and then returns *nothing*, with no error. Speaking simply did
nothing, forever.

**Why not NVIDIA, despite having a key for it.** Measured, not assumed:
`integrate.api.nvidia.com` has no transcription endpoint (404) and its
99-model catalogue contains no ASR model. NVIDIA's ASR lives on NVCF as Riva
**gRPC** functions (`ai-canary-1b-asr`, `ai-parakeet-ctc-0_6b-asr`, and others,
all ACTIVE), which a plain JSON POST cannot drive — every shape returns 500.
Using them means bundling the Riva protobuf client. The provider interface is
ready for it; the work is not done.

Transcription therefore runs on Gemini, verified end-to-end through the app's
own IPC: a 5-second recording returned *"Open Safari and tell me the weather in
Vadodara."* for ~89 tokens. `swiftc` is present on this machine, so a native
offline `SFSpeechRecognizer` helper is the obvious next provider — it would be
free, private, and work without a network.

### 3.3f `SkillLibrary` + the `/` menu — procedures Epsilon keeps

A skill is a folder holding one `SKILL.md`: frontmatter (`name`, `description`,
`when`) over a body of numbered steps. Nothing in it executes — it is text the
model reads — so "Epsilon wrote itself a skill" never means "Epsilon granted
itself privileges". A skill can only ask for tools the `PolicyEngine` already
allows.

The token discipline is the design:

| | cost per turn |
|---|---|
| `name — description` for every skill, injected into the system prompt | ~15 tokens each (≈400 for the 8 built-ins) |
| the body | **0** until `skill_read` fetches it, which happens only when a skill is about to be used |

Loading every body every turn would cost more than the skills save, so it is
progressive disclosure or nothing. Four MCP tools drive it — `skill_list`,
`skill_read`, `skill_create`, `skill_delete` — which is how Epsilon writes new
ones at the user's request.

Two roots share one namespace: **built-in** skills ship read-only inside the
bundle, **user** skills are written to `userData/skills`. A user skill shadows a
built-in of the same name rather than replacing it, so deleting the copy
restores the original and a built-in can never be destroyed.

`CommandRegistry` (renderer) is the matching half: one table holding every `/`
command, with skills folded in at lookup time. The palette, `/help` and the
parser are three readers of that one table, which is why they cannot disagree
about what exists — the previous if-chain could not be enumerated at all, so
nothing could list it. Commands are either `ui` (handled locally, zero tokens)
or `prompt` (expands to a sentence for the agent). Opening the menu, filtering
it and arrowing through it never touches a model.

### 3.4 `KeyVault` — credentials

The reasoning path needs **no API key at all** (N1). The vault therefore exists
only for ancillary services — NVIDIA Riva TTS/STT, weather — plus optional
non-Claude fallback providers.

Keys are stored under `app.getPath('userData')`, encrypted with Electron
`safeStorage` (macOS Keychain-backed), never bundled by Vite, never sent to the
renderer. The renderer receives only `{configured, exposed, hint, lastOk,
lastError}`. On first run the vault migrates from `$ENV` → `.env` → the
previously hardcoded `NeuralConfig.js` constants, flagging the last group
`exposed: true` permanently, because those keys shipped inside the `.dmg`.

### 3.5 `AgentOrchestrator` — multi-agent

Owns the session map. The HUD's existing "spawn sub-agent" and "split terminal"
gestures each get a real, independent `ClaudeCodeSession` with its own session
id and its own policy scope. Claude Code's built-in `Task` tool provides
in-session sub-agent fan-out on top of that.

---

## 4. Data flow — one turn

```
user speaks / types
  └─ renderer: epsilon:send { sessionId, text }
      └─ main: AgentOrchestrator.send()
          └─ ClaudeCodeSession.write(NDJSON user message)
              └─ claude: plans → emits tool_use
                  └─ MCP: open_app("Xcode") → EpsilonBridge → AppleScript
                      └─ result flows BACK INTO the model's context   ◀── F2
                          └─ claude: observes, decides next step, iterates
              └─ NDJSON events stream out continuously
          └─ normalized events → IPC → HUD (text, reasoning, tool chips)
```

The arrow marked **F2** is the entire difference from v45, where tool results
were discarded and the model never learned whether its action succeeded.

---

## 5. Persistence

| State | Where | Why |
|---|---|---|
| Conversation | Claude Code's own session store, keyed by `--session-id` | Free, resumable with `--resume`, survives restarts |
| Long-term memory | `CLAUDE.md` + a `memory/` dir in the Epsilon workspace | Claude Code reads these automatically; no retrieval code to write |
| Credentials | `epsilon-vault.json` (safeStorage) | §3.4 |
| UI/session index | `epsilon-sessions.json` | Map HUD terminals → session ids |

Replacing v45's `MemoryCore` (substring match over the last 100 entries,
persisted by shelling out `echo '<json>' > file`) with plain Markdown that the
agent reads and writes with its own file tools is both simpler and strictly more
capable.

---

## 6. What was wrong with v45 (and is now fixed)

| Defect | v45 | v46 |
|---|---|---|
| Keys in `NeuralConfig.js`, bundled into `dist/` and the `.dmg` | Extractable by anyone | Main-process vault, `safeStorage` |
| OpenRouter key: free tier, $0.10 cap, $0.043 left, pointed at paid `gpt-4o` | Dies mid-session | Subscription; no metered spend |
| No tool loop — actions parsed from prose JSON, run via `Promise.all`, results **discarded** | Cannot chain or self-correct | Real loop with observation feedback |
| `_parseIntent` fallback fires scene mutations on substring hits (`"create"` in prose) | Random side effects | Removed; typed tool schemas |
| `mac:run-command` = raw `exec()` on model output, prompt says "DO NOT ask" | Arbitrary RCE | PolicyEngine, `Bash` tier = ask |
| `browser-control` interpolates scraped `selector`/`value` into `executeJavaScript` | Injection from page content | Parameterized MCP tool |
| `webSecurity: false` on the main window | — | Re-enabled |
| `MultiAgentManager` instantiated, never called | Dead code | Real orchestrator |

---

## 7. Trade-offs

**Depending on the `claude` binary.** Epsilon now requires Claude Code installed
and authenticated. Mitigation: detect at boot and show actionable guidance; the
provider interface stays pluggable so an API-key path can be re-added for users
who want it. Accepted because it is precisely what buys N1.

**Losing per-token control.** We no longer choose the model per request or tune
sampling. `--model` and `--effort` are the knobs. Acceptable — the routing logic
in v45 (`text.length < 15 ? fast : heavy`) was not adding value.

**Process count.** Each agent is 2+ OS processes (claude + MCP). At the 3–5
concurrent agents this UI realistically shows, that is fine. If it ever isn't,
the MCP server is shareable across sessions.

**Subprocess IPC over in-process calls.** More moving parts than v45's direct
`fetch`. Bought: crash isolation (N3), a hung AppleScript cannot freeze the HUD,
and the reasoning engine is independently upgradable.

---

## 8. What to revisit

- **Shared MCP server** across sessions once concurrent agents exceed ~5.
- **Streaming voice**: TTS currently waits for a complete sentence. Chunking on
  clause boundaries from `text_delta` would cut perceived latency a lot.
- **Interactive approval**: an in-HUD modal (`canUseTool`) so `guarded` becomes
  genuinely usable and full control becomes a choice rather than the only
  workable setting. This is the main thing standing between "acceptable" and
  "safe" — see [ADR-003](ADR-003-full-control.md).
- **Untrusted-content handling**: `browser_read`, `WebFetch`, and
  `download_file` pull in text that can address the agent. With full control a
  successful injection runs as the user. A reduced-privilege sub-agent for
  open-web reading is the likely shape.
- **Tool-call audit log** on disk, independent of the conversation transcript.
- **Third-party MCP catalogue** surfaced in the HUD, so users can add GitHub /
  Linear / Notion without editing JSON.
