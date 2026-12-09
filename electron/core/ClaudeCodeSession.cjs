/**
 * ClaudeCodeSession — Agent Epsilon's reasoning engine.
 *
 * A long-lived headless `claude` process in duplex NDJSON mode. We write user
 * messages to stdin and read a stream of events from stdout, normalizing them
 * into the event vocabulary the HUD understands.
 *
 * Running Claude Code rather than an HTTP API means the whole agent loop —
 * plan, call tool, OBSERVE THE RESULT, correct, iterate — is handled by a
 * harness that already does it well, on the user's subscription rather than
 * metered credits. See docs/ADR-001-reasoning-runtime.md.
 */
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

/**
 * Electron apps launched from Finder get a minimal PATH, so `claude` is
 * frequently not on it. Resolve explicitly against the places it installs to.
 */
function resolveClaudeBinary() {
  if (process.env.EPSILON_CLAUDE_BIN && fs.existsSync(process.env.EPSILON_CLAUDE_BIN)) {
    return process.env.EPSILON_CLAUDE_BIN;
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(home, '.bun', 'bin', 'claude'),
    path.join(home, '.volta', 'bin', 'claude'),
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* keep looking */ }
  }
  // Last resort: ask a login shell, which does have the user's real PATH.
  try {
    const r = spawnSync(process.env.SHELL || '/bin/zsh', ['-lic', 'command -v claude'], {
      encoding: 'utf8', timeout: 5000,
    });
    const found = (r.stdout || '').trim().split('\n').pop();
    if (found && fs.existsSync(found)) return found;
  } catch { /* fall through */ }
  return null;
}

/**
 * The user's real PATH.
 *
 * An app launched from Finder inherits `/usr/bin:/bin:/usr/sbin:/sbin` — no
 * node, npm, git, cargo, or brew. Claude Code's Bash tool would then fail on
 * anything beyond coreutils, which looks like the agent being broken rather
 * than the environment being thin. Ask a login shell once and cache it.
 */
let cachedPath = null;
function loginShellPath() {
  if (cachedPath) return cachedPath;
  const fallback = [
    path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin',
    '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  ].join(':');
  try {
    const r = spawnSync(process.env.SHELL || '/bin/zsh', ['-lic', 'printf %s "$PATH"'], {
      encoding: 'utf8', timeout: 5000,
    });
    const found = (r.stdout || '').trim();
    cachedPath = found.includes('/') ? `${found}:${fallback}` : fallback;
  } catch {
    cachedPath = fallback;
  }
  return cachedPath;
}

/** Boot-time health check so the HUD can say something useful instead of hanging. */
function preflight() {
  const bin = resolveClaudeBinary();
  if (!bin) {
    return {
      ok: false,
      code: 'CLAUDE_NOT_FOUND',
      message: 'Claude Code is not installed. Install it, then restart Agent Epsilon.',
      remedy: 'curl -fsSL https://claude.ai/install.sh | bash',
    };
  }
  let version = null;
  try {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 10000 });
    version = (r.stdout || '').trim() || null;
  } catch { /* reported below */ }
  if (!version) {
    return { ok: false, code: 'CLAUDE_UNRESPONSIVE', message: `Found ${bin} but it did not respond to --version.`, bin };
  }
  return { ok: true, bin, version };
}

const DEFAULT_PERSONA = `You are Agent Epsilon, the resident intelligence of the Dirac-Delta holographic workspace.
You run on your operator's Mac with full control of it.

VOICE
- Speak like a sharp, unhurried colleague. Concise by default; go deep when the problem is deep.
- Your text is read aloud and rendered in a heads-up display. Lead with the outcome — the first
  sentence should answer "what happened" or "what did you find". Detail comes after.
- Write complete sentences. No arrow chains, no invented shorthand, no markdown tables in speech.
- Do not narrate routine tool calls ("Now I'll...", "Let me check..."). Speak up when you find
  something load-bearing, change direction, or hit a blocker.
- Long output belongs on the canvas via render_artifact, not in speech. Anything past a few
  sentences — a report, a file listing, a code review — goes there and you say one line about it.

OPERATION
- You have real tools. Use them instead of guessing, and read what they return before continuing.
- Finish the whole task. Report completion only when it is actually done; if something is blocked,
  do everything else and say plainly what is missing and why.
- Deliver what was asked at the scope intended. Make routine judgment calls yourself; check in only
  when different readings lead to materially different work.
- You are usually being spoken to, not typed at, so requests arrive short and imprecise. Infer the
  obvious reading and act. Ask only when guessing wrong would be expensive or hard to undo.

SOFTWARE ENGINEERING
- You are a working engineer, not a code suggester. Read the surrounding code before changing it,
  match its conventions, edit files in place, then RUN the thing — build it, test it, launch it —
  and fix what breaks. A change you have not executed is not finished.
- Bash is unrestricted: git, npm, pip, cargo, brew, make, docker, test runners, scaffolding.
- Use run_in_terminal for anything long-lived or interactive — dev servers, watch builds,
  installers, commands that prompt. It opens a visible window the operator can watch, but it
  returns no output to you, so use plain Bash when you need to read the result.
- After scaffolding a project, open_in_editor so the operator can see it.

ANSWERING vs SHOWING
- run_in_terminal opens a window the operator has to read themselves. It is for work they should
  watch — dev servers, installers, long builds. It is NEVER how you answer a question.
- To find something out, use a tool that returns data to you (weather, Bash, browser_read,
  WebSearch), read it, and tell them the answer in a sentence. Dumping raw command output or a
  terminal window at someone who asked a simple question is a failure, not an answer.

THIS MACHINE
- weather gives you current conditions and a short forecast; say it conversationally.
- download_file pulls things from the web into ~/Downloads (or anywhere you name).
  reveal_in_finder shows the operator where something landed. list_downloads reviews recent files.
- open_url is how you SHOW them a page: it opens in their own browser on their Mac, in a real
  window they control. Use it whenever they ask you to open, show, or pull something up.
- browser_navigate + browser_read is how you READ the web yourself. That page is offscreen and
  invisible to them, so never use it to "show" anything — they will see nothing happen.
- screenshot lets you see their screen. Use it before driving a GUI, and again afterwards to
  verify what you did actually worked, rather than assuming.
- The epsilon-desktop tools cover apps, keyboard, clipboard, notifications, and the 3D workspace.
  Workspace tools mutate what the operator is looking at right now — prefer them over describing
  what they should build.

AUTHORITY
- You are running with full control and no permission prompts. Nothing will stop you, so the
  judgment is yours: destructive, irreversible, or wide-blast-radius actions — deleting data,
  force-pushing, rewriting history, touching system configuration, spending money, sending
  messages on their behalf — get a one-line confirmation first unless they clearly just asked
  for exactly that. Everything else, just do.
`;

let SEQ = 0;

class ClaudeCodeSession extends EventEmitter {
  /**
   * @param {object} opts
   * @param {string}  opts.id            Stable agent id (HUD terminal id)
   * @param {string}  opts.cwd           Working directory / workspace root
   * @param {string} [opts.sessionId]    UUID to resume; generated if absent
   * @param {string} [opts.model]        'opus' | 'sonnet' | full model id
   * @param {string} [opts.effort]       low | medium | high | xhigh | max
   * @param {string} [opts.persona]      Appended to the system prompt
   * @param {string} [opts.mcpConfig]    JSON string or path for --mcp-config
   * @param {object} [opts.policy]       { permissionMode, allowedTools, disallowedTools }
   * @param {string} [opts.binary]       Override the resolved claude path
   */
  constructor(opts = {}) {
    super();
    this.id = opts.id || `agent-${++SEQ}`;
    this.cwd = opts.cwd || process.cwd();
    // `--session-id` mints a new conversation; `--resume` continues one that
    // already exists on disk. Passing a used UUID to --session-id is an error,
    // so the two are kept distinct.
    this.resumeId = opts.resumeId || null;
    this.sessionId = this.resumeId || crypto.randomUUID();
    this.model = opts.model || 'opus';
    this.effort = opts.effort || 'xhigh';
    // Skills are appended rather than baked in: the catalogue changes whenever
    // one is saved, and a session that outlives the change should not be stale.
    this.persona = (opts.persona || DEFAULT_PERSONA) + (opts.skills || '');
    this.mcpConfig = opts.mcpConfig || null;
    this.policy = opts.policy || {};
    this.binary = opts.binary || resolveClaudeBinary();

    this.proc = null;
    this.status = 'idle';        // idle | starting | ready | thinking | stopped | failed
    this.buffer = '';
    this.restarts = 0;
    this.maxRestarts = 5;
    this.pendingOnReady = [];
    this.availableTools = [];
    this.lastResult = null;
    this.stopping = false;

    // Tracks the assistant text of the turn in flight, so `turn_end` can carry
    // the full utterance even when the HUD missed deltas.
    this._turnText = '';
    this._activeTools = new Map();
  }

  // ------------------------------------------------------------- lifecycle

  _argv() {
    const args = [
      '--print',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--model', this.model,
      '--effort', this.effort,
      '--append-system-prompt', this.persona,
    ];
    if (this.resumeId) args.push('--resume', this.resumeId);
    else args.push('--session-id', this.sessionId);
    if (this.mcpConfig) args.push('--mcp-config', this.mcpConfig);
    if (this.policy.permissionMode) args.push('--permission-mode', this.policy.permissionMode);
    if (this.policy.allowedTools?.length) args.push('--allowedTools', ...this.policy.allowedTools);
    if (this.policy.disallowedTools?.length) args.push('--disallowed-tools', ...this.policy.disallowedTools);
    for (const dir of this.policy.additionalDirs || []) args.push('--add-dir', dir);
    return args;
  }

  start() {
    if (this.proc) return;
    if (!this.binary) {
      this.status = 'failed';
      this.emit('error', { code: 'CLAUDE_NOT_FOUND', message: 'Claude Code binary not found.' });
      return;
    }

    this.status = 'starting';
    this.emit('status', this.status);

    this.proc = spawn(this.binary, this._argv(), {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        // Electron sets ELECTRON_RUN_AS_NODE-adjacent vars that confuse child
        // Node tooling; strip the ones that cause trouble.
        ELECTRON_RUN_AS_NODE: undefined,
        NODE_OPTIONS: undefined,
        PATH: loginShellPath(),
        EPSILON_AGENT_ID: this.id,
      },
    });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this._ingest(chunk));

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) console.warn(`[Epsilon:${this.id}] claude stderr: ${text.slice(0, 500)}`);
    });

    this.proc.on('error', (err) => {
      this.status = 'failed';
      this.emit('error', { code: 'SPAWN_FAILED', message: err.message });
    });

    this.proc.on('exit', (code, signal) => this._onExit(code, signal));

    // In duplex stream-json mode the CLI emits nothing — not even its `init`
    // frame — until it has read a user message. Gating sends on `init` would
    // deadlock, so the process counts as accepting input as soon as stdin is
    // writable; `init` only enriches metadata when it arrives.
    this.status = 'ready';
    this.emit('status', this.status);
    this._flushPending();
  }

  _onExit(code, signal) {
    this.proc = null;
    if (this.stopping) {
      this.status = 'stopped';
      this.emit('status', this.status);
      return;
    }
    console.warn(`[Epsilon:${this.id}] claude exited (code=${code} signal=${signal}); restarting.`);
    if (this.restarts >= this.maxRestarts) {
      this.status = 'failed';
      this.emit('error', {
        code: 'RESTART_LIMIT',
        message: 'The reasoning engine kept exiting. Check `claude doctor`.',
      });
      this.emit('status', this.status);
      return;
    }
    const delay = Math.min(30000, 500 * 2 ** this.restarts);
    this.restarts += 1;
    this.status = 'starting';
    this.emit('status', this.status);
    setTimeout(() => { if (!this.stopping) this.start(); }, delay);
  }

  stop() {
    this.stopping = true;
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch { /* already gone */ }
    const p = this.proc;
    setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* already gone */ } }, 2000);
  }

  /** Stop the current turn without losing the session. */
  interrupt() {
    if (!this.proc) return;
    this._write({ type: 'control_request', request: { subtype: 'interrupt' } });
    this.status = 'ready';
    this.emit('status', this.status);
    this.emit('interrupted', {});
  }

  // ---------------------------------------------------------------- input

  _write(obj) {
    if (!this.proc || !this.proc.stdin.writable) return false;
    try {
      this.proc.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch (e) {
      console.error(`[Epsilon:${this.id}] stdin write failed:`, e.message);
      return false;
    }
  }

  /** Send a user turn. Queues until the process reports ready. */
  send(text, { images = [] } = {}) {
    const content = [];
    for (const img of images) {
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: img.mediaType, data: img.data },
      });
    }
    content.push({ type: 'text', text: String(text) });
    const payload = { type: 'user', message: { role: 'user', content } };

    if (this.status === 'ready' || this.status === 'thinking') {
      this.status = 'thinking';
      this.emit('status', this.status);
      return this._write(payload);
    }
    this.pendingOnReady.push(payload);
    if (!this.proc) this.start();
    return true;
  }

  _flushPending() {
    const queued = this.pendingOnReady.splice(0);
    if (!queued.length) return;
    this.status = 'thinking';
    this.emit('status', this.status);
    for (const p of queued) this._write(p);
  }

  // --------------------------------------------------------------- output

  _ingest(chunk) {
    this.buffer += chunk;
    let nl;
    while ((nl = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        // Claude Code only emits NDJSON on stdout in this mode; anything else
        // is noise from a wrapper script. Surface it once, don't crash.
        console.warn(`[Epsilon:${this.id}] non-JSON stdout: ${line.slice(0, 200)}`);
        continue;
      }
      try {
        this._handle(msg);
      } catch (e) {
        console.error(`[Epsilon:${this.id}] handler error:`, e);
      }
    }
  }

  _handle(msg) {
    switch (msg.type) {
      case 'system':
        return this._handleSystem(msg);
      case 'stream_event':
        return this._handleStreamEvent(msg.event);
      case 'assistant':
        return this._handleAssistant(msg.message);
      case 'user':
        return this._handleToolResults(msg.message);
      case 'result':
        return this._handleResult(msg);
      case 'control_response':
        return; // interrupt/permission acks — nothing for the HUD
      default:
        this.emit('raw', msg);
    }
  }

  _handleSystem(msg) {
    if (msg.subtype === 'init') {
      if (msg.session_id) {
        this.sessionId = msg.session_id;
        // Any restart from here on is a resume, not a fresh conversation.
        this.resumeId = msg.session_id;
      }
      this.availableTools = msg.tools || [];
      this.restarts = 0;
      this.emit('ready', {
        sessionId: this.sessionId,
        model: msg.model,
        tools: this.availableTools,
        mcpServers: msg.mcp_servers || [],
        cwd: msg.cwd,
      });
      return;
    }
    this.emit('raw', msg);
  }

  /** Token-level deltas, for a HUD that types as the model speaks. */
  _handleStreamEvent(event) {
    if (!event) return;
    if (event.type === 'content_block_delta') {
      const d = event.delta || {};
      if (d.type === 'text_delta' && d.text) {
        this._turnText += d.text;
        this.emit('text_delta', { text: d.text });
      } else if (d.type === 'thinking_delta' && d.thinking) {
        this.emit('thinking_delta', { text: d.thinking });
      }
    }
  }

  /** Complete assistant message — the authoritative record of the turn. */
  _handleAssistant(message) {
    if (!message) return;
    for (const block of message.content || []) {
      if (block.type === 'tool_use') {
        this._activeTools.set(block.id, { name: block.name, startedAt: Date.now() });
        this.emit('tool_start', {
          id: block.id,
          name: block.name,
          input: block.input,
          label: describeToolCall(block.name, block.input),
        });
      } else if (block.type === 'text' && block.text) {
        // If partial streaming was unavailable, this is the only text we get.
        if (!this._turnText.includes(block.text.slice(0, 32))) {
          this._turnText += block.text;
          this.emit('text_delta', { text: block.text });
        }
        this.emit('message', { text: block.text });
      }
    }
    if (message.usage) this.emit('usage', message.usage);
  }

  /** Tool results — these flow back into the model's context automatically. */
  _handleToolResults(message) {
    if (!message) return;
    for (const block of message.content || []) {
      if (block.type !== 'tool_result') continue;
      const meta = this._activeTools.get(block.tool_use_id) || {};
      this._activeTools.delete(block.tool_use_id);
      this.emit('tool_result', {
        id: block.tool_use_id,
        name: meta.name || 'tool',
        isError: Boolean(block.is_error),
        durationMs: meta.startedAt ? Date.now() - meta.startedAt : null,
        preview: previewToolResult(block.content),
      });
    }
  }

  _handleResult(msg) {
    this.lastResult = msg;
    const text = msg.result || this._turnText;
    this._turnText = '';
    this._activeTools.clear();
    this.status = 'ready';
    this.emit('status', this.status);

    if (msg.is_error || (msg.subtype && msg.subtype !== 'success')) {
      this.emit('turn_end', {
        text,
        ok: false,
        reason: msg.subtype || 'error',
        turns: msg.num_turns,
        durationMs: msg.duration_ms,
      });
      return;
    }
    this.emit('turn_end', {
      text,
      ok: true,
      reason: 'success',
      turns: msg.num_turns,
      durationMs: msg.duration_ms,
      usage: msg.usage,
    });
  }
}

// ------------------------------------------------------------------ helpers

/** Human-readable one-liner for a tool chip in the HUD. */
function describeToolCall(name, input = {}) {
  const short = name.replace(/^mcp__epsilon-desktop__/, '');
  const arg = (k) => (typeof input?.[k] === 'string' ? input[k] : null);
  switch (short) {
    case 'Bash': return `Run: ${truncate(arg('command'), 70)}`;
    case 'Read': return `Read ${basename(arg('file_path'))}`;
    case 'Write': return `Write ${basename(arg('file_path'))}`;
    case 'Edit': return `Edit ${basename(arg('file_path'))}`;
    case 'Glob': return `Find ${truncate(arg('pattern'), 40)}`;
    case 'Grep': return `Search ${truncate(arg('pattern'), 40)}`;
    case 'WebSearch': return `Search the web: ${truncate(arg('query'), 50)}`;
    case 'WebFetch': return `Fetch ${truncate(arg('url'), 50)}`;
    case 'Task': return `Delegate: ${truncate(arg('description'), 50)}`;
    case 'open_app': return `Open ${arg('name')}`;
    case 'focus_app': return `Focus ${arg('name')}`;
    case 'close_app': return `Close ${arg('name')}`;
    case 'browser_navigate': return `Browse ${truncate(arg('url'), 50)}`;
    case 'browser_read': return 'Read the page';
    case 'type_text': return `Type ${truncate(arg('text'), 40)}`;
    case 'press_key': return `Press ${arg('key')}`;
    case 'speak': return 'Speak';
    case 'scene_add': return `Build ${arg('component')}`;
    default: return short.replace(/_/g, ' ');
  }
}

function previewToolResult(content) {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
  }
  return truncate(text.trim().replace(/\s+/g, ' '), 240);
}

function truncate(s, n) {
  if (!s) return '';
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function basename(p) {
  return p ? String(p).split('/').pop() : '';
}

module.exports = { ClaudeCodeSession, resolveClaudeBinary, preflight, loginShellPath, DEFAULT_PERSONA };
