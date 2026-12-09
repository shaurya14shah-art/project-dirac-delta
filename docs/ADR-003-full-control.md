# ADR-003: Grant Epsilon full control of the machine by default

**Status:** Accepted
**Date:** 2026-08-07
**Deciders:** Shaurya Shah (owner, and the only user of this machine)

## Context

v46 shipped with `guarded` as the default policy: arbitrary `Bash` denied, a
curated read-only shell allowlist, and file access confined to `~/AG`.

That default made Epsilon unable to do the thing it is for. It could not
`npm install`, run a test suite, start a dev server, `git commit`, scaffold a
project, or reach a repo outside one directory. Every real engineering task
ended with the agent explaining that a tool was blocked. Worse, the only escape
hatch was `autonomous`, which flipped *everything* at once — so in practice the
choice was "can't work" or "no limits", with nothing in between and no reason
to ever pick the first.

The owner asked for full control, plus the ability to write code and download
files. This ADR records what that means concretely and what it costs.

## Decision

**`sovereign` is the default policy mode.** Every tool, every directory on the
user's account, no permission prompts. Concretely:

- `--permission-mode bypassPermissions`
- **No `--allowedTools` allowlist at all.** A finite list would silently cap any
  tool we forgot to enumerate — including third-party MCP servers the user
  installs later. Sending nothing is both simpler and more correct here.
- `--add-dir` covering `$HOME`, `/tmp`, and the usual project roots
- Session `cwd` is `$HOME` rather than a sandbox directory

`guarded` and `readonly` remain, one command away (`/policy guarded`), and the
HUD always shows which mode is live.

The restraint that remains is **in the persona, not the harness**: Epsilon is
told to confirm before destructive, irreversible, or wide-blast-radius actions —
deleting data, force-pushing, rewriting history, system configuration, spending
money, sending messages as the user. That is a behavioral norm, not a gate. It
will hold most of the time and it is not a security control.

## Options considered

### Option A — Keep `guarded` default, require an explicit opt-in per session

| Dimension | Assessment |
|---|---|
| Safety | Highest |
| Usability | Poor — the opt-in becomes reflexive within a day |
| Honesty | Good |

**Pros:** smallest blast radius; a deliberate moment before power is granted.
**Cons:** a prompt a user always says yes to is theatre, not a control. It also
fails the actual request.

### Option B — Interactive approval modal per dangerous call

| Dimension | Assessment |
|---|---|
| Safety | High, and *granular* — the right answer in principle |
| Complexity | Medium-high: a `canUseTool` hook, IPC round-trip, a modal that blocks the agent loop without deadlocking it, and approval memory so `npm test` doesn't ask forty times |
| Usability | Good once built; today it does not exist |

**Pros:** the only option that gives real control without real friction.
**Cons:** not built. Shipping A-until-B-exists means shipping an agent that
cannot work for however long B takes.

### Option C — Full control by default, narrower modes available (**chosen**)

| Dimension | Assessment |
|---|---|
| Safety | Lowest of the three — this is the honest cost |
| Usability | Highest; matches the request exactly |
| Complexity | Low |

**Pros:** Epsilon can actually do the job. No mid-task dead ends. Mode is
explicit, visible, and reversible in one command.
**Cons:** a prompt-injected instruction — from a scraped web page, a downloaded
file, a repo's README — executes with the user's full privileges. There is no
technical boundary left; the boundary is Epsilon's judgment.

## Trade-off analysis

B is the correct long-term design and A is the safe short-term one, but the
comparison that decides this is between **C now** and **A now, B later**. A now
means an agent that cannot code, which is the whole request. And A's safety is
partly illusory: the escape hatch existed and would have been used constantly.

The specific risk C accepts is worth naming precisely, because it is not
"the model does something stupid" — it is **prompt injection**. Epsilon reads
web pages, downloads files, and opens repositories. Any of those can contain
text addressed to it. With full control, a successful injection runs as the
user. Mitigations that are actually in place:

- Reasoning runs on Claude Code, which is trained to treat tool output as data
  rather than instruction.
- Every tool call is visible in the HUD as a chip, and `/stop` or saying
  "Epsilon, stop" interrupts mid-run.
- The blast radius is one user account on one personal machine, not a fleet.

None of that is a substitute for B. B stays on the roadmap as the thing that
makes this safe rather than merely acceptable.

Worth stating plainly: this is the right call for a single-user personal
assistant on the owner's own machine. It would be the wrong default for
anything shipped to other people.

## Consequences

**Easier**
- Epsilon writes code, runs builds, installs packages, drives git, downloads
  files, and scaffolds projects anywhere on the machine.
- No mid-task dead ends, so long autonomous runs actually complete.
- New MCP servers work the moment they are added — no allowlist to update.

**Harder**
- A successful prompt injection has full user privileges.
- Mistakes are unbounded: a wrong `rm -rf` is a wrong `rm -rf`.
- No audit trail beyond the session transcript and the HUD tool chips.

**To revisit**
- Build the approval modal (B) and make `guarded` viable, so full control
  becomes a choice rather than the only workable setting.
- A tool-call audit log on disk, independent of the conversation.
- Treat content fetched by `browser_read` / `WebFetch` / `download_file` as
  explicitly untrusted in the persona, and consider a reduced-privilege
  sub-agent for tasks that read the open web.

## Action items

1. [x] `sovereign` mode: no allowlist, `bypassPermissions`, whole-account roots.
2. [x] Default to it; keep `guarded` / `readonly` reachable via `/policy`.
3. [x] Persona norms for destructive and irreversible actions.
4. [x] Interrupt path: `/stop`, and "Epsilon, stop" by voice.
5. [ ] HUD indicator that full control is live, not just the mode name.
6. [ ] Approval modal (`canUseTool`) — see ADR-002 action item 8.
7. [ ] On-disk tool-call audit log.
