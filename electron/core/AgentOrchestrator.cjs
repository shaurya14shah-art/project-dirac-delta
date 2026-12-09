/**
 * AgentOrchestrator — owns every live agent and the IPC surface the HUD talks to.
 *
 * Responsibilities:
 *   • boot preflight (is Claude Code installed and usable?)
 *   • credential migration into the vault
 *   • the MCP config handed to each `claude` process
 *   • bridge handlers for tools that need live Electron objects
 *   • session lifecycle for N concurrent agents
 *   • normalizing agent events onto one IPC channel
 */
const fs = require('fs');
const path = require('path');
const { ipcMain, BrowserWindow } = require('electron');

const { ClaudeCodeSession, preflight, loginShellPath } = require('./ClaudeCodeSession.cjs');
const { EpsilonBridge } = require('./EpsilonBridge.cjs');
const { PolicyEngine } = require('./PolicyEngine.cjs');
const { KeyVault } = require('./KeyVault.cjs');
const { GeminiLite } = require('./GeminiLite.cjs');
const { SpeechToText } = require('./SpeechToText.cjs');
const { SkillLibrary } = require('./SkillLibrary.cjs');
const { WakeListener } = require('./WakeListener.cjs');
const { ConversationStore } = require('./ConversationStore.cjs');
const { ToolHost } = require('./engines/ToolHost.cjs');
const { ToolLoopSession } = require('./engines/ToolLoopSession.cjs');
const { ENGINES, DEFAULT_ENGINE, FALLBACK_ORDER, describeEngines } = require('./engines/registry.cjs');
const { ContextGraph } = require('./ContextGraph.cjs');

const EVENT_CHANNEL = 'epsilon:event';

class AgentOrchestrator {
  /**
   * @param {object} deps
   * @param {import('electron').App} deps.app
   * @param {string}   deps.projectRoot   Repo root (for migration + MCP script path)
   * @param {string}   deps.workspaceDir  Where agents do their work
   * @param {() => import('electron').BrowserWindow|null} deps.getMainWindow
   */
  constructor(deps) {
    this.app = deps.app;
    this.projectRoot = deps.projectRoot;
    this.workspaceDir = deps.workspaceDir || deps.projectRoot;
    this.getMainWindow = deps.getMainWindow;

    this.sessions = new Map();
    // Full control by default — see docs/ADR-003-full-control.md.
    this.policy = new PolicyEngine('sovereign');
    this.policy.addWorkspaceRoot(this.workspaceDir);
    this.vault = null;
    this.bridge = null;
    this.health = null;
    // Offscreen page reader, created on demand. Never attached to the HUD.
    this.reader = null;
    this.sessionIndexPath = path.join(this.app.getPath('userData'), 'epsilon-sessions.json');
    this.sessionIndex = this._loadIndex();
    // Persisted engine switch. When off, no `claude` process is ever spawned,
    // so nothing can consume the user's Claude subscription quota.
    this.prefsPath = path.join(this.app.getPath('userData'), 'epsilon-prefs.json');
    this.prefs = this._loadPrefs();
    this.toolHost = null;
  }

  // ------------------------------------------------------------------ boot

  init() {
    this.health = preflight();
    if (this.health.ok) {
      console.log(`[Epsilon] reasoning engine: ${this.health.bin} (${this.health.version})`);
    } else {
      console.error(`[Epsilon] PREFLIGHT FAILED: ${this.health.message}`);
    }

    this.vault = new KeyVault(this.app.getPath('userData'));

    // Credential migration ENCRYPTS, which reaches the Keychain, which can put
    // up a blocking prompt the first time a given build asks. That must never
    // sit on the init path: a prompt there stalls the whole runtime before the
    // IPC handlers exist, and the window comes up looking fine but inert.
    // Boot first, deal with credentials a beat later.
    setTimeout(() => {
      try {
        const imported = this.vault.migrate({ projectRoot: this.projectRoot });
        // Pay the Keychain cost once, here, where nothing is waiting on it.
        this.vault.warm();
        if (imported.length) {
          const win = this.getMainWindow();
          win?.webContents.send(EVENT_CHANNEL, {
            agentId: 'system', type: 'credentials_ready',
            payload: { imported: imported.map((i) => i.providerId) },
          });
        }
      } catch (e) {
        console.error('[Epsilon] credential migration failed:', e.message);
      }
    }, 1500);

    // Cheap front door: answers small talk so the agent loop stays asleep.
    this.gemini = new GeminiLite({ vault: this.vault, stateDir: this.app.getPath('userData') });
    this.stt = new SpeechToText({ vault: this.vault });

    // Records what Epsilon touches, from events we already emit — no extra
    // model calls, so /mem is a disk read rather than an inference.
    this.graph = new ContextGraph({ stateDir: this.app.getPath('userData') });

    // Saved procedures. Built-ins ship read-only inside the bundle; anything
    // Epsilon writes lands in userData and shadows a built-in of the same name.
    this.skills = new SkillLibrary({
      userDir: path.join(this.app.getPath('userData'), 'skills'),
      builtinDir: path.join(__dirname, '..', 'skills'),
    });

    // Chats that survive quitting. The transcript used to live only in the DOM,
    // so closing the window discarded both what you saw and what Epsilon knew.
    this.conversations = new ConversationStore(this.app.getPath('userData'));

    // Hands-free activation. On-device and free, so an open microphone costs
    // nothing; the paid transcription only runs once the phrase has landed.
    this.wake = new WakeListener();
    this.wake.on('wake', (payload) => this._emit('system', 'wake', payload));
    this.wake.on('state', (s) => this._emit('system', 'wake_state', s));
    this.wake.on('failed', (f) => this._emit('system', 'wake_state', { ...this.wake.describe(), ...f }));
    // Deferred with the same reasoning as credential migration: requesting
    // Speech authorization can put a system prompt on screen, and that must
    // not sit in front of the IPC handlers being registered.
    if (this.prefs.wakeEnabled !== false) setTimeout(() => this.wake.start(), 2500);

    this.bridge = new EpsilonBridge();
    this._registerBridgeHandlers();
    this.bridge.start();

    this._registerIpc();
    return this;
  }

  shutdown() {
    for (const s of this.sessions.values()) s.stop();
    this.sessions.clear();
    this.bridge?.stop();
    this.toolHost?.stop();
    this.wake?.stop();
    try { this.reader?.destroy(); } catch { /* already gone */ }
    this.reader = null;
  }

  // --------------------------------------------------------------- sessions

  /** The --mcp-config payload wiring epsilon-desktop into each agent. */
  _mcpConfig() {
    // In a packaged build __dirname sits inside app.asar, which cannot be
    // handed to spawn() as a script path. electron-builder unpacks
    // electron/core/mcp/** alongside it; rewrite to that real file.
    const script = path.join(__dirname, 'mcp', 'epsilon-desktop.cjs')
      .replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
    return JSON.stringify({
      mcpServers: {
        'epsilon-desktop': {
          command: process.execPath,
          args: [script],
          env: {
            // Electron's binary is Node when this is set; without it the child
            // boots a whole second Electron app.
            ELECTRON_RUN_AS_NODE: '1',
            PATH: loginShellPath(),
            EPSILON_BRIDGE_SOCKET: this.bridge.socketPath,
          },
        },
      },
    });
  }

  _loadPrefs() {
    const defaults = {
      engineEnabled: true, engine: DEFAULT_ENGINE, models: {},
      wakeEnabled: true, hotkey: null,
    };
    try {
      const saved = { ...defaults, ...JSON.parse(fs.readFileSync(this.prefsPath, 'utf8')) };
      // Migrate the old global model preference onto the engine it was chosen
      // for, so an upgrade does not silently change which model runs.
      if (saved.model && !Object.keys(saved.models || {}).length) {
        saved.models = { [saved.engine || DEFAULT_ENGINE]: saved.model };
      }
      saved.models = saved.models || {};
      return saved;
    } catch { return defaults; }
  }

  /** Shared across sessions so the desktop MCP server boots once, not per agent. */
  _sharedToolHost() {
    if (!this.toolHost) {
      const cfg = JSON.parse(this._mcpConfig()).mcpServers['epsilon-desktop'];
      this.toolHost = new ToolHost({ mcp: cfg });
    }
    return this.toolHost;
  }

  /**
   * Which engine can actually run right now.
   *
   * The selected one wins if it is usable; otherwise fall through NVIDIA →
   * Ollama. claude-code is never auto-selected — it spends the owner's Claude
   * quota, so reaching it has to be a deliberate choice.
   */
  _resolveEngine() {
    const wanted = this.engineOverride || this.prefs.engine || DEFAULT_ENGINE;
    const usable = (id) => {
      const e = ENGINES[id];
      if (!e) return false;
      if (e.kind === 'claude-code') return Boolean(this.health?.ok);
      if (!e.requiresKey) return true;
      // Metadata only. Decryption happens when a session actually starts.
      return e.credentialPool
        ? this.vault.count(e.credentialPool) > 0
        : this.vault.has(e.credential);
    };
    if (usable(wanted)) return ENGINES[wanted];
    for (const id of FALLBACK_ORDER) if (id !== wanted && usable(id)) return ENGINES[id];
    return null;
  }

  _savePrefs() {
    try { fs.writeFileSync(this.prefsPath, JSON.stringify(this.prefs, null, 2)); } catch { /* non-fatal */ }
  }

  createSession(agentId, opts = {}) {
    if (this.sessions.has(agentId)) return this.sessions.get(agentId);
    if (this.prefs.engineEnabled === false) {
      this._emit(agentId, 'error', {
        code: 'ENGINE_OFF',
        message: 'The reasoning engine is switched off, so nothing is being spent on your Claude plan. '
          + 'Turn it back on from settings, or say "engine on".',
      });
      return null;
    }
    if (!this.health?.ok) {
      this._emit(agentId, 'error', {
        code: this.health?.code || 'PREFLIGHT',
        message: this.health?.message || 'Reasoning engine unavailable.',
        remedy: this.health?.remedy,
      });
      return null;
    }

    const engine = this._resolveEngine();
    if (!engine) {
      this._emit(agentId, 'error', {
        code: 'NO_ENGINE',
        message: 'No reasoning engine is usable. Add an NVIDIA key, start Ollama, or enable Claude Code.',
      });
      return null;
    }

    const session = engine.kind === 'claude-code'
      ? this._newClaudeSession(agentId, opts)
      : this._newLoopSession(agentId, engine, opts);

    this._wireSession(agentId, session);
    this.sessions.set(agentId, session);
    session.start();
    return session;
  }

  _newLoopSession(agentId, engine, opts = {}) {
    const model = opts.model && opts.model !== 'opus'
      ? opts.model
      : this._modelFor(engine);
    const entry = (engine.models || []).find((m) => m.id === model);
    return new ToolLoopSession({
      id: agentId,
      engine,
      apiKeys: engine.credentialPool
        ? this.vault.pool(engine.credentialPool)
        : [engine.credential ? this.vault.get(engine.credential) : null].filter(Boolean),
      toolHost: this._sharedToolHost(),
      model,
      modelParams: entry?.params || {},
      // One line per skill. Bodies are fetched on demand — see SkillLibrary.
      skills: this.skills.catalogue(),
      // Pick the conversation back up rather than meeting the user as a
      // stranger every launch. Trimmed to recent turns: the whole history
      // would spend the context window on things neither party is discussing.
      history: this.conversations.historyFor(this.conversations.index.activeId, 12),
    });
  }

  /**
   * Which model this engine should run.
   *
   * Model choice is PER ENGINE. It used to be one global `prefs.model`, so a
   * model picked for NVIDIA was handed to Ollama on failover — which is how a
   * coding task ended up on `qwen2.5-coder:14b`, a model this registry already
   * records as unusable for tools, and sat there until it timed out.
   *
   * Anything that is not in this engine's list, or is flagged as not doing
   * tool calls, is ignored in favour of the engine's own default. An agent
   * that cannot call tools cannot do the job at all.
   */
  _modelFor(engine) {
    const wanted = (this.prefs.models || {})[engine.id];
    const entry = (engine.models || []).find((m) => m.id === wanted);
    if (entry && entry.tools !== false) return entry.id;
    if (wanted && !entry) {
      console.warn(`[Epsilon] "${wanted}" is not a ${engine.id} model — using ${engine.model}.`);
    } else if (entry && entry.tools === false) {
      console.warn(`[Epsilon] ${wanted} does not emit tool calls — using ${engine.model}.`);
    }
    return engine.model;
  }

  _newClaudeSession(agentId, opts = {}) {
    return new ClaudeCodeSession({
      id: agentId,
      cwd: opts.cwd || this.workspaceDir,
      resumeId: opts.resume === false ? null : this.sessionIndex[agentId] || null,
      model: opts.model || 'opus',
      effort: opts.effort || 'xhigh',
      mcpConfig: this._mcpConfig(),
      policy: this.policy.toSessionPolicy(),
      binary: this.health.bin,
      skills: this.skills.catalogue(),
    });
  }

  /**
   * When the hosted engine stalls, finish the job locally.
   *
   * NVIDIA's shared workers swing between 6 seconds and a hard timeout on
   * identical requests — measured, repeatedly. Reporting that and stopping
   * leaves the user with nothing but a apology; Ollama is on this machine,
   * free, and never queues behind anyone else, so the work continues there.
   *
   * Once per turn only, and never silently: a different model may answer
   * differently, and the user needs to know which one they are reading.
   */
  async _failoverToLocal(agentId, lastText) {
    if (!lastText || this.prefs.engine === 'ollama') return false;
    if (!ENGINES.ollama) return false;
    // Is anything actually listening on the local port? Failing over to a
    // dead engine would just be a second, slower failure.
    try {
      const ping = await fetch('http://127.0.0.1:11434/api/tags', {
        signal: AbortSignal.timeout(2000),
      });
      if (!ping.ok) return false;
    } catch { return false; }

    this._emit(agentId, 'message', {
      text: 'The hosted engine timed out, so I am finishing this on the local model.',
    });
    this.destroySession(agentId);
    // Runtime only — NOT saved. A failover is a recovery from a temporary
    // stall, not a decision about which engine you want. Persisting it left
    // the app permanently on the local engine after one bad afternoon, which
    // is exactly what happened here.
    this.engineOverride = 'ollama';
    const session = this.createSession(agentId);
    if (!session) return false;
    // Give the loop a moment to come up before handing it the work again.
    setTimeout(() => { try { session.send(lastText); } catch { /* gone */ } }, 400);
    return true;
  }

  _wireSession(agentId, session) {
    for (const name of [
      'status', 'ready', 'text_delta', 'thinking_delta', 'message',
      'turn_start', 'tool_start', 'tool_result', 'turn_end', 'usage', 'error', 'interrupted',
    ]) {
      session.on(name, (payload) => {
        try { this.graph.record(agentId, name, payload); } catch { /* never break a turn */ }
        this._emit(agentId, name, payload);
      });
    }

    session.on('ready', ({ sessionId }) => {
      this.sessionIndex[agentId] = sessionId;
      this._saveIndex();
    });

    // A recoverable stall means the request never landed, not that the answer
    // was bad — so the work can simply be handed to the local engine instead
    // of being abandoned with an apology.
    session.on('turn_end', (turn) => {
      if (turn?.ok || !turn?.recoverable) return;
      const lastText = this._lastSent?.get(agentId);
      this._failoverToLocal(agentId, lastText).catch(() => { /* stay with the error */ });
    });
  }

  destroySession(agentId) {
    const s = this.sessions.get(agentId);
    if (!s) return false;
    s.stop();
    this.sessions.delete(agentId);
    return true;
  }

  /**
   * Ask the renderer a question and wait for the answer.
   *
   * The 3D workspace lives in the renderer, so anything that has to *measure*
   * what it built — rather than just command it — cannot use the one-way event
   * stream. Requests carry a reply id; `epsilon:rendererReply` carries it back.
   */
  _askRenderer(agentId, type, payload, timeoutMs = 15000) {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) {
      return Promise.reject(new Error('The workspace window is not open.'));
    }
    this._replies = this._replies || new Map();
    const replyId = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._replies.delete(replyId);
        reject(new Error('The 3D workspace did not answer. Is Dirac-Delta mode open?'));
      }, timeoutMs);
      this._replies.set(replyId, { resolve, reject, timer });
      win.webContents.send(EVENT_CHANNEL, {
        agentId, type, payload: { ...payload, replyId }, at: Date.now(),
      });
    });
  }

  _emit(agentId, type, payload) {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send(EVENT_CHANNEL, { agentId, type, payload, at: Date.now() });
    } catch { /* window tearing down */ }
  }

  _loadIndex() {
    try { return JSON.parse(fs.readFileSync(this.sessionIndexPath, 'utf8')); } catch { return {}; }
  }

  _saveIndex() {
    try {
      fs.writeFileSync(this.sessionIndexPath, JSON.stringify(this.sessionIndex, null, 2));
    } catch { /* non-fatal */ }
  }

  // ------------------------------------------------- bridge (Electron tools)

  /**
   * The agent's reading window.
   *
   * v46.6: this used to be a WebContentsView parented to the HUD, which is how
   * a Google page ended up painted over the workspace. It is now a standalone
   * window that is never shown and never added to the main window, so there is
   * no code path that can surface it. Anything meant for the *user* to look at
   * goes to their own browser through `open_url`.
   *
   * A hidden window rather than a bare fetch because pages worth reading are
   * usually rendered by JavaScript; raw HTML would come back empty.
   */
  _ensureReader() {
    if (!this.reader || this.reader.isDestroyed()) {
      this.reader = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        // Keeps it out of the Dock, Mission Control and screen captures even
        // if something later calls show() by mistake.
        skipTaskbar: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          offscreen: true,
          backgroundThrottling: false,
        },
      });
      this.reader.on('closed', () => { this.reader = null; });
    }
    return this.reader;
  }

  _registerBridgeHandlers() {
    const b = this.bridge;

    // ---- the offscreen reader. Selectors and values are bound as arguments to
    // an injected function, never concatenated into a source string.
    b.handle('browser.navigate', async ({ url }) => {
      const parsed = new URL(String(url));
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error(`Refusing to load a ${parsed.protocol} URL.`);
      }
      const view = this._ensureReader();
      await view.webContents.loadURL(parsed.toString());
      return { url: view.webContents.getURL() };
    });

    b.handle('browser.read', async ({ maxChars = 12000 }) => {
      const view = this._ensureReader();
      const content = await view.webContents.executeJavaScript(
        '(() => (document.body && document.body.innerText) || "")()',
        true,
      );
      return { content: String(content || '').slice(0, Math.max(500, maxChars)) };
    });

    b.handle('browser.click', async ({ selector }) => {
      const view = this._ensureReader();
      const found = await view.webContents.executeJavaScript(
        `((sel) => { const el = document.querySelector(sel); if (!el) return false; el.click(); return true; })(${JSON.stringify(selector)})`,
        true,
      );
      return { found: Boolean(found) };
    });

    b.handle('browser.type', async ({ selector, value, submit }) => {
      const view = this._ensureReader();
      const found = await view.webContents.executeJavaScript(
        `((sel, val, doSubmit) => {
           const el = document.querySelector(sel);
           if (!el) return false;
           el.focus();
           const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value');
           if (setter && setter.set) setter.set.call(el, val); else el.value = val;
           el.dispatchEvent(new Event('input', { bubbles: true }));
           el.dispatchEvent(new Event('change', { bubbles: true }));
           if (doSubmit && el.form) el.form.requestSubmit();
           return true;
         })(${JSON.stringify(selector)}, ${JSON.stringify(value)}, ${JSON.stringify(Boolean(submit))})`,
        true,
      );
      return { found: Boolean(found) };
    });

    // `browser.show` used to expose the reader as an overlay. Removed in v46.6:
    // showing the user a page is the job of their own browser, via `open_url`.

    // ---- skills. Reads and writes go through the library so the same rules
    // (slug validation, built-ins are never overwritten) apply whether the
    // caller is the agent or the HUD.
    b.handle('skill.list', async () => ({ skills: this.skills.list() }));
    b.handle('skill.read', async ({ name }) => {
      const s = this.skills.read(name);
      if (!s) throw new Error(`No skill called "${name}". skill_list shows what exists.`);
      return s;
    });
    b.handle('skill.write', async (spec) => {
      const r = this.skills.write(spec);
      // The HUD's "/" menu is built from this list, so it has to know.
      this._emit('system', 'skills_changed', { slug: r.slug, action: 'saved' });
      return r;
    });
    b.handle('skill.delete', async ({ name }) => {
      const r = this.skills.remove(name);
      this._emit('system', 'skills_changed', { slug: r.slug, action: 'deleted' });
      return r;
    });

    // ---- renderer-side surfaces. These forward to the HUD, which owns the
    // voice pipeline, the Three.js scene, and the canvas.
    const toRenderer = (type) => async (params, ctx) => {
      this._emit(ctx.agentId || 'primary', type, params);
      return { delivered: true };
    };

    b.handle('voice.speak', toRenderer('speak'));
    b.handle('scene.add', toRenderer('scene_add'));

    // The forge answers back — it reports what it built and what the part
    // measures — so it needs a round trip rather than the one-way emit the
    // other scene tools use.
    b.handle('scene.forge', (params, ctx) =>
      this._askRenderer(ctx.agentId || 'primary', 'scene_forge', params));
    b.handle('scene.forgeForms', (params, ctx) =>
      this._askRenderer(ctx.agentId || 'primary', 'scene_forge_forms', params));
    b.handle('scene.transform', toRenderer('scene_transform'));
    b.handle('scene.delete', toRenderer('scene_delete'));
    b.handle('workspace.mode', toRenderer('workspace_mode'));
    b.handle('canvas.render', toRenderer('canvas_render'));
  }

  // -------------------------------------------------------------------- IPC

  _registerIpc() {
    // Renderer answers to `_askRenderer`.
    ipcMain.removeAllListeners('epsilon:rendererReply');
    ipcMain.on('epsilon:rendererReply', (_e, { replyId, result, error }) => {
      const pending = this._replies?.get(replyId);
      if (!pending) return;                       // timed out, or never ours
      clearTimeout(pending.timer);
      this._replies.delete(replyId);
      if (error) pending.reject(new Error(error)); else pending.resolve(result);
    });

    const handle = (channel, fn) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, ...args) => fn(...args));
    };

    handle('epsilon:health', () => ({
      engine: {
        // `health` describes the Claude Code binary specifically; the active
        // engine may well be something else entirely.
        ...this.health,
        ok: Boolean(this._resolveEngine()),
        claudeCode: this.health,
        enabled: this.prefs.engineEnabled !== false,
        active: (this._resolveEngine() || {}).id || null,
      },
      billing: (this._resolveEngine() || {}).billing || 'none',
      engines: describeEngines(this.vault, this.prefs.engine || DEFAULT_ENGINE),
      policy: this.policy.describe(),
      credentials: this.vault.describe(),
      gemini: this.gemini.describe(),
      speech: this.stt.describe(),
      agents: [...this.sessions.entries()].map(([id, s]) => ({
        id, status: s.status, sessionId: s.sessionId, model: s.model, tools: s.availableTools.length,
      })),
    }));

    handle('epsilon:createAgent', (agentId, opts) => {
      const s = this.createSession(agentId, opts || {});
      return s ? { ok: true, agentId, sessionId: s.sessionId } : { ok: false, error: this.health?.message };
    });

    handle('epsilon:send', (agentId, text, opts) => {
      this._lastSent = this._lastSent || new Map();
      this._lastSent.set(agentId, String(text || ''));
      let s = this.sessions.get(agentId);
      if (!s) s = this.createSession(agentId, {});
      if (!s) return { ok: false, error: this.health?.message || 'No reasoning engine.' };
      try { this.graph.beginTurn(agentId, text); } catch { /* observability only */ }
      s.send(text, opts || {});
      return { ok: true };
    });

    handle('epsilon:interrupt', (agentId) => {
      this.sessions.get(agentId)?.interrupt();
      return { ok: true };
    });

    handle('epsilon:destroyAgent', (agentId) => ({ ok: this.destroySession(agentId) }));

    // Triage: returns a spoken reply, or tells the renderer to wake the agent.
    handle('epsilon:triage', (text) => this.gemini.triage(text));
    handle('epsilon:transcribe', (audio, mimeType) => this.stt.transcribe(audio, mimeType));
    handle('epsilon:sttStatus', () => this.stt.describe());
    handle('epsilon:contextGraph', () => this.graph.snapshot());
    handle('epsilon:clearContextGraph', () => this.graph.clear());
    handle('epsilon:geminiEnabled', (on) => this.gemini.setEnabled(on));

    // Skills. The "/" menu in the HUD is built from `list`, which is a disk
    // read — opening the menu never costs a model call.
    // Wake word. `wakePause` is called around recording and speech so the
    // listener never competes for the phrase or hears Epsilon's own voice.
    handle('epsilon:wakeStatus', () => ({
      ...this.wake.describe(),
      // The summon layer matters more than the voice one now: it is the part
      // that works with no microphone and no Dictation.
      core: this.wakeCore ? this.wakeCore.describe() : null,
    }));
    handle('epsilon:setHotkey', (accel) => {
      if (!this.wakeCore) return { ok: false, error: 'WakeCore is not running.' };
      const r = this.wakeCore.setHotkey(accel);
      if (r.ok) { this.prefs.hotkey = r.hotkey; this._savePrefs(); }
      return r;
    });
    handle('epsilon:summon', () => (this.wakeCore
      ? this.wakeCore.activate('hud')
      : { ok: false, error: 'WakeCore is not running.' }));
    handle('epsilon:wake', (on) => {
      this.prefs.wakeEnabled = Boolean(on);
      this._savePrefs();
      if (on) this.wake.start(); else this.wake.stop();
      return this.wake.describe();
    });
    handle('epsilon:wakePause', (paused) => {
      this.wake.setPaused(Boolean(paused));
      return { ok: true };
    });

    // Conversations. Disk-backed, so listing and reopening cost no tokens.
    handle('epsilon:convList', () => ({ items: this.conversations.list() }));
    handle('epsilon:convActive', () => this.conversations.active());
    handle('epsilon:convGet', (id) => this.conversations.get(id));
    handle('epsilon:convNew', (title) => this.conversations.create(title));
    handle('epsilon:convOpen', (id) => this.conversations.setActive(id));
    handle('epsilon:convAppend', (id, message) => this.conversations.append(id, message));
    handle('epsilon:convRename', (id, title) => this.conversations.rename(id, title));
    handle('epsilon:convDelete', (id) => this.conversations.remove(id));

    handle('epsilon:skills', () => ({ skills: this.skills.list() }));
    handle('epsilon:skillRead', (name) => this.skills.read(name));
    handle('epsilon:skillWrite', (spec) => {
      try { return { ok: true, ...this.skills.write(spec) }; }
      catch (e) { return { ok: false, error: e.message }; }
    });
    handle('epsilon:skillDelete', (name) => {
      try { return { ok: true, ...this.skills.remove(name) }; }
      catch (e) { return { ok: false, error: e.message }; }
    });

    handle('epsilon:engines', () => ({
      engines: describeEngines(this.vault, this.prefs.engine || DEFAULT_ENGINE),
      active: (this._resolveEngine() || {}).id || null,
      enabled: this.prefs.engineEnabled !== false,
    }));

    handle('epsilon:setEngine', (id, model) => {
      if (!ENGINES[id]) throw new Error(`Unknown engine: ${id}`);
      this.prefs.engine = id;
      this.engineOverride = null;      // an explicit choice outranks a failover
      // Remembered against the engine it belongs to, not globally.
      this.prefs.models = this.prefs.models || {};
      if (model) this.prefs.models[id] = model;
      else delete this.prefs.models[id];
      this.prefs.model = null;      // retire the old global field
      this._savePrefs();
      for (const a of [...this.sessions.keys()]) { this.destroySession(a); this.createSession(a, {}); }
      return { engine: id, model: this._modelFor(ENGINES[id]), billing: ENGINES[id].billing };
    });

    handle('epsilon:engine', (enabled) => {
      if (enabled === undefined) return { enabled: this.prefs.engineEnabled !== false };
      this.prefs.engineEnabled = Boolean(enabled);
      this._savePrefs();
      if (!enabled) for (const id of [...this.sessions.keys()]) this.destroySession(id);
      const win = this.getMainWindow();
      win?.webContents.send(EVENT_CHANNEL, {
        agentId: 'system', type: 'engine_state',
        payload: { enabled: this.prefs.engineEnabled, reason: 'not spending Claude quota' },
      });
      return { enabled: this.prefs.engineEnabled };
    });

    handle('epsilon:setPolicy', (mode) => {
      const described = this.policy.setMode(mode);
      // Permission flags are process-launch arguments, so a mode change means
      // relaunching each agent. Conversations survive via --resume.
      for (const [id, s] of [...this.sessions]) {
        const { model, effort } = s;
        this.destroySession(id);
        this.createSession(id, { model, effort, resume: true });
      }
      return described;
    });

    handle('epsilon:switchModel', (agentId, model, effort) => {
      const existing = this.sessions.get(agentId);
      const next = { model, effort: effort || existing?.effort || 'xhigh', resume: true };
      this.destroySession(agentId);
      const s = this.createSession(agentId, next);
      return s ? { ok: true, model: s.model, effort: s.effort } : { ok: false };
    });

    // Credentials: writable, never readable.
    handle('epsilon:listCredentials', () => this.vault.describe());
    handle('epsilon:setCredential', (provider, key) => {
      this.vault.set(provider, key);
      return this.vault.describe();
    });
    handle('epsilon:removeCredential', (provider) => {
      this.vault.remove(provider);
      return this.vault.describe();
    });

    // Ancillary services (TTS/STT) still need a key; the main process signs the
    // request so the renderer never sees one.
    handle('epsilon:signedFetch', async (provider, url, init) => {
      const key = this.vault.get(provider);
      if (!key) return { ok: false, status: 401, error: `No ${provider} credential configured.` };
      try {
        const res = await fetch(url, {
          ...init,
          headers: { ...(init?.headers || {}), Authorization: `Bearer ${key}` },
        });
        this.vault.noteResult(provider, res.ok, res.ok ? null : `HTTP ${res.status}`);
        const body = await res.arrayBuffer();
        return { ok: res.ok, status: res.status, body: Buffer.from(body).toString('base64') };
      } catch (e) {
        this.vault.noteResult(provider, false, e.message);
        return { ok: false, status: 0, error: e.message };
      }
    });
  }
}

module.exports = { AgentOrchestrator, EVENT_CHANNEL };
