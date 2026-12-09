# ADR-002: Move credentials and privileged execution out of the renderer

**Status:** Accepted
**Date:** 2026-08-06
**Deciders:** Shaurya Shah (owner)

## Context

In v45 every credential lived in `src/ai/NeuralConfig.js` as a string literal:
one OpenRouter key and three NVIDIA keys. That file is imported by renderer code,
so Vite inlines it into `dist/assets/*.js`, which ships inside the `.dmg`. The
same is true of the `VITE_`-prefixed values in `.env` — the `VITE_` prefix is an
explicit instruction to inline into the client bundle.

Verified at time of writing: the OpenRouter key was still live (free tier, $0.10
limit, $0.043 remaining) and the NVIDIA keys were live. So this is not a
hypothetical leak — four working credentials were distributed with the app.

The same trust confusion applied to execution. The renderer could call
`window.macBridge.runCommand(cmd)`, which reached a raw `exec()` in the main
process with no validation, while the system prompt instructed the model to use
"full terminal power" and "DO NOT ask". `browser-control` interpolated
model-supplied `selector` and `value` straight into `executeJavaScript`, so text
scraped from a visited page could execute in the agent's browser context. The
main `BrowserWindow` ran with `webSecurity: false`.

## Decision

Treat the renderer as untrusted.

1. **No credential is ever readable from the renderer.** Keys live only in the
   main process, on disk under `app.getPath('userData')`, encrypted with
   Electron `safeStorage`. The renderer's view is `{configured, exposed, hint,
   lastOk, lastError}` — enough to render a settings panel, insufficient to
   authenticate.
2. **No secret is bundled.** `NeuralConfig.js` keeps only endpoints and model
   names. `VITE_*` key variables are removed from `.env`.
3. **Every privileged action goes through the PolicyEngine**, which classifies
   tools into read / write / act / dangerous. Arbitrary `Bash` and anything
   outside declared workspace roots are denied by default; a curated set of
   read-only shell commands is allowed. Denial is deliberate rather than a
   prompt — a headless session has no one to ask, so it fails closed.
4. **Tool arguments are parameters, never concatenated into code.** Browser
   interaction takes a selector and a value as bound arguments.
5. `webSecurity` is re-enabled on the main window.

## Options considered

### Option A — `.env` without the `VITE_` prefix

| Dimension | Assessment |
|---|---|
| Complexity | Very low |
| Security | Keeps keys out of the *client* bundle, but `.env` still ships next to the app and any renderer-reachable IPC that returns a key re-leaks it |
| Cost | Free |

**Pros:** a one-line change.
**Cons:** solves bundling only. Keys sit in plaintext on disk and the trust
boundary stays undefined.

### Option B — OS keychain via `safeStorage`, main-process only (**chosen**)

| Dimension | Assessment |
|---|---|
| Complexity | Low — Electron ships `safeStorage` |
| Security | Encrypted at rest under the OS user account; unreadable from the renderer by construction |
| Cost | Free |
| Team familiarity | Medium |

**Pros:** the right boundary, cheap; degrades gracefully where encryption is
unavailable; supports a masked hint for the settings UI.
**Cons:** vault is machine-bound (a copied vault will not decrypt — correct
behavior, but needs a clear error).

### Option C — Remote key broker

| Dimension | Assessment |
|---|---|
| Complexity | High — a service to build, host, and secure |
| Cost | Ongoing hosting |

Rejected. Wrong shape for a single-user desktop app, and it introduces a server
where none existed.

## Trade-off analysis

B is strictly better than A at essentially the same cost; the only reason to
prefer A would be if `safeStorage` were unavailable, which is handled as a
fallback rather than a design.

The interesting decision is not storage but **scope**: ADR-001 moves the
reasoning path onto the user's Claude subscription, which removes the need for
an LLM API key altogether. The vault is therefore a small surface — NVIDIA
TTS/STT, weather, and optional fallback providers — not the center of the
system. That is the largest security win available: the best-protected secret is
the one that no longer exists.

For the already-leaked keys, the choice was silently dropping them (upgrading
users break) versus migrating them (app keeps working, leaked keys stay in use).
Chosen: migrate, but stamp them `exposed: true` permanently so the health
surface keeps prompting for rotation. Working software plus honest, persistent
disclosure beats a silent break.

## Consequences

**Easier**
- Shipping builds without leaking credentials.
- Rotating a key: one settings write, no rebuild.
- Reasoning about blast radius — there is one trust boundary and it is the IPC layer.

**Harder**
- Adding a provider now means touching the main process, not editing a constant.
- The vault does not travel between machines (deliberate).
- Dangerous-tier actions are blocked rather than executed, which is more friction
  than v45's unconditional execution. That friction is the point — but until the
  approval modal exists, the only way past it is switching to autonomous mode,
  which is coarser than it should be.

**Amended 2026-08-08 — keychain encryption is off by default.**
`safeStorage` blocks the main process while macOS decides whether to prompt,
and an ad-hoc-signed build gets a new code identity on every rebuild, so the
prompt recurs. Appearing behind a fullscreen window, it froze the entire app —
no UI, no microphone, no IPC, no error. The vault is now a 0600 file in the
per-user data directory, which resists every threat the login keychain does
except a process already running as the user. `EPSILON_USE_KEYCHAIN=1` restores
encryption and should become the default once the app has a stable Developer ID
signature, where the prompt happens once. This is a real reduction in at-rest
protection, accepted because an app that reliably fails to launch is worse.

**To revisit**
- Re-enable keychain encryption once signed with a Developer ID.
- An in-HUD approval modal so dangerous-tier tools can prompt instead of failing
  closed, with per-command memory.
- A rotation reminder for entries still flagged `exposed`.
- Whether the NVIDIA voice path is worth keeping at all, given macOS has a
  native speech engine and dropping it would empty the vault entirely.

## Action items

1. [x] `KeyVault` on `safeStorage`, main-process only.
2. [x] Migrate from `$ENV` → `.env` → legacy `NeuralConfig.js`, flagging bundled keys `exposed`.
3. [x] Strip secrets from `NeuralConfig.js` and `.env`.
4. [x] `PolicyEngine` with read/write/act/dangerous tiers, failing closed.
5. [x] Re-enable `webSecurity`; parameterize browser tool arguments.
6. [ ] **Rotate all four exposed keys** — they are in the wild, and this is the owner's action, not the code's.
7. [ ] Settings panel for viewing credential status and pasting replacements.
8. [ ] In-HUD approval modal (`canUseTool` hook) to replace fail-closed denial.
