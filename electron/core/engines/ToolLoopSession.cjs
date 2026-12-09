/**
 * ToolLoopSession — a real agentic loop for engines that are not Claude Code.
 *
 * This is the piece Claude Code was providing for free: call the model, execute
 * the tools it asks for, FEED THE RESULTS BACK INTO CONTEXT, and iterate until
 * it stops asking. Without that feedback edge it is a chatbot with side
 * effects, which is exactly what v45 was.
 *
 * It emits the same events as ClaudeCodeSession — status, ready, text_delta,
 * tool_start, tool_result, turn_end, usage, error, interrupted — so the
 * orchestrator and the HUD cannot tell which engine is running.
 *
 * Speaks the OpenAI chat-completions shape, which covers NVIDIA NIM and Ollama
 * with one implementation. Gemini is adapted onto the same shape.
 */
const { EventEmitter } = require('events');
const crypto = require('crypto');

const MAX_ITERATIONS = 24;      // a wedged model must not loop forever
const MAX_ITERATIONS_PERSISTENT = 60;   // `/loop` is allowed to grind
const HISTORY_LIMIT = 60;       // messages retained before trimming
const MAX_NUDGES = 3;           // pushes past a premature stop, per turn

/**
 * Does this reply announce more work rather than report finished work?
 *
 * "I've created the file. Next I'll run it." is not an answer, it is a pause.
 * The loop used to accept it as the final word, so any model that narrates
 * between steps got cut off after one tool call.
 */
function looksUnfinished(text, persistent = false) {
  if (!text) return false;
  const t = String(text).trim();
  if (t.length > 1200) return false;             // a long reply is a real answer
  // Under `/loop` the bar for "finished" is higher: a two-line answer to a
  // task worth looping over is nearly always a summary of intent, not a result.
  if (persistent && t.length < 140 && !/\b(done|finished|complete|output|result|printed|created|works)\b/i.test(t)) {
    return true;
  }
  return /\b(?:next|now|then|after that|first|let me|i(?:'| wi)ll|i am going to|i'm going to|going to)\b[^.!?]{0,80}\b(?:run|write|create|check|read|execute|test|install|open|try|verify|add|fix)\b/i.test(t)
    || /\b(?:shall|should) i\b/i.test(t)
    || /\.\.\.$/.test(t);
}

function personaFor(engine, toolNames, skills = '') {
  return `You are Agent Epsilon, the intelligence of a holographic macOS workspace.

You control this Mac through tools. Use them — do not describe what you would do, do it.
Read what a tool returns before deciding the next step. If a tool fails, read the error and
try another way rather than giving up or pretending it worked.

KEEP GOING UNTIL THE JOB IS DONE. One tool call is almost never a finished task. After a tool
returns, ask yourself what is still missing and call the next tool. Write a file, then run it,
then read the output, then report. Do not stop halfway and describe what you would do next —
do it. Only give your final answer when there is genuinely nothing left to do.

WRITE A REAL ANSWER. Show the work: code in fenced blocks with the language tag, actual command
output, real numbers, file paths. If you wrote code, show the important part of it. If you ran
something, show what it printed. Use short paragraphs, and lists only when the content is
genuinely a list. Be complete but not padded — no throat-clearing, no restating the question,
no "I hope this helps".

Your first sentence is special: it is read aloud on its own, so make it a plain one-line summary
of what you did or found. Everything after it is read on screen, where detail belongs.

Never answer a question by opening a terminal — desktop_run_in_terminal is for work the user
should watch (dev servers, installers), not for finding things out. To answer, call a tool that
returns data to you (desktop_weather, bash, desktop_browser_read), read it, and say the answer.

To show the user a web page, call desktop_open_url — it opens in their own browser on their Mac.
desktop_browser_navigate loads a page offscreen where only you can read it, so never use it to
show them something.

File and shell work: read_file, write_file, edit_file, list_dir, glob, grep, bash.
The desktop_* tools drive applications, the keyboard, clipboard, screen, browser and downloads.
Paths starting with ~ are fine.

Do not invent tool names. Available: ${toolNames.join(', ')}.
${skills}`;
}

class ToolLoopSession extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.id
   * @param {object} o.engine   entry from registry.cjs
   * @param {string} [o.apiKey]
   * @param {import('./ToolHost.cjs').ToolHost} o.toolHost
   * @param {string} [o.model]  override the engine default
   */
  constructor(o) {
    super();
    this.id = o.id;
    this.engine = o.engine;
    // A pool of interchangeable keys. NVIDIA returns 503 "worker limit reached"
    // under load on the big models; rotating to the next key recovered a
    // Nemotron-Ultra call in 3.3s where the first key had been refused.
    this.apiKeys = (o.apiKeys && o.apiKeys.length ? o.apiKeys : [o.apiKey]).filter(Boolean);
    this.keyIndex = 0;
    this.modelParams = o.modelParams || {};
    this.toolHost = o.toolHost;
    this.model = o.model || o.engine.model;
    this.skills = o.skills || '';
    this.history = Array.isArray(o.history) ? o.history : [];
    // Local models are slower to first token than a hosted one and are not
    // competing for a shared worker, so they get longer before we give up.
    // A hosted worker that has sent nothing in 45s is stuck, not thinking.
    // Local models genuinely are slow — gemma4 measured 77s on a coding turn —
    // so they get the long window they actually need.
    this.requestTimeoutMs = o.engine?.local ? 200000 : 45000;
    this.sessionId = crypto.randomUUID();

    this.status = 'idle';
    this.messages = [];
    this.tools = [];
    this.availableTools = [];
    this.aborter = null;
    this.stopping = false;
    this.queue = [];
    this.busy = false;
  }

  async start() {
    this._setStatus('starting');
    try {
      const all = await this.toolHost.start();
      // Engines with a small context window get a curated subset; everything
      // else sees the full surface.
      const allow = this.engine.toolAllowlist;
      this.tools = allow ? all.filter((t) => allow.includes(t.function.name)) : all;
      this.availableTools = this.tools.map((t) => t.function.name);
      this.messages = [{
        role: 'system',
        content: personaFor(this.engine, this.availableTools, this.skills),
      }];
      // Everything said before the app was last closed. Without this the user
      // can see the old conversation on screen while the model cannot, which
      // is worse than no history at all — it invites references it cannot follow.
      if (this.history.length) this.messages.push(...this.history);
      this._setStatus('ready');
      this.emit('ready', {
        sessionId: this.sessionId,
        model: this.model,
        tools: this.availableTools,
        mcpServers: [{ name: 'epsilon-desktop', status: this.toolHost.mcp ? 'connected' : 'absent' }],
        engine: this.engine.id,
      });
      this._drain();
    } catch (e) {
      this._setStatus('failed');
      this.emit('error', { code: 'ENGINE_START_FAILED', message: e.message });
    }
  }

  stop() {
    this.stopping = true;
    try { this.aborter?.abort(); } catch { /* nothing in flight */ }
    this._setStatus('stopped');
  }

  interrupt() {
    try { this.aborter?.abort(); } catch { /* nothing in flight */ }
    this.queue.length = 0;
    this.emit('interrupted', {});
    this._setStatus('ready');
  }

  send(text, { images = [], persistent = false } = {}) {
    // Images are dropped rather than silently mangled: these engines vary too
    // much in vision support to pretend otherwise.
    if (images.length) {
      this.emit('tool_result', {
        id: 'vision', name: 'vision', isError: true, durationMs: 0,
        preview: `${this.engine.label} is running without vision here; describe the image instead.`,
      });
    }
    // `/loop` runs a turn in persistent mode: the loop pushes much harder
    // before accepting that the model is finished, because the whole point of
    // the command is "do not come back to me until it is actually done".
    this.queue.push({ text: String(text), persistent: Boolean(persistent) });
    this._drain();
    return true;
  }

  _setStatus(s) { this.status = s; this.emit('status', s); }

  async _drain() {
    if (this.busy || this.stopping || this.status === 'starting' || this.status === 'idle') return;
    const next = this.queue.shift();
    if (next === undefined) return;
    this.busy = true;
    try {
      await this._runTurn(next.text, { persistent: next.persistent });
    } catch (e) {
      this.emit('turn_end', { text: '', ok: false, reason: e.message, turns: 0 });
    } finally {
      this.busy = false;
      this._setStatus('ready');
      if (this.queue.length) this._drain();
    }
  }

  // ------------------------------------------------------------- the loop

  async _runTurn(userText, { persistent = false } = {}) {
    this._setStatus('thinking');
    this.emit('turn_start', { persistent });
    this.messages.push({
      role: 'user',
      content: persistent
        ? `${userText}\n\n[PERSISTENT MODE] Work this all the way to a finished, verified result. `
          + 'Keep calling tools until there is nothing left to do, then check your own work — '
          + 'run it, read the output, confirm it is correct — before you answer. Do not hand back '
          + 'a plan, a partial result, or a description of what remains.'
        : userText,
    });

    const startedAt = Date.now();
    let iterations = 0;
    let finalText = '';
    let narration = '';
    let nudges = 0;
    // Persistent turns get a much longer leash on both axes.
    const maxNudges = persistent ? 8 : MAX_NUDGES;
    const maxIterations = persistent ? MAX_ITERATIONS_PERSISTENT : MAX_ITERATIONS;
    let usage = { input: 0, output: 0 };

    while (iterations < maxIterations) {
      iterations += 1;
      let reply;
      try {
        reply = await this._complete();
      } catch (e) {
        if (e.name === 'AbortError') return;
        // Say what actually happened and what to do about it. "ended early"
        // with a bare error told the user nothing they could act on, and a
        // capacity stall on a shared worker is not their fault or their bug.
        const timedOut = /did not respond within/i.test(e.message);
        this.emit('turn_end', {
          text: '', ok: false, turns: iterations,
          reason: e.message,
          recoverable: timedOut,
          advice: timedOut
            ? 'The hosted engine is busy. Say "switch to ollama" to run locally, or try again.'
            : null,
        });
        return;
      }

      usage.input += reply.usage?.prompt_tokens || 0;
      usage.output += reply.usage?.completion_tokens || 0;

      const msg = reply.choices?.[0]?.message;
      if (!msg) {
        this.emit('turn_end', { text: '', ok: false, reason: 'empty response', turns: iterations });
        return;
      }

      // Keep the assistant turn verbatim — tool_calls must round-trip exactly
      // or the follow-up tool messages have nothing to attach to.
      this.messages.push(msg);

      const calls = msg.tool_calls || [];

      // The spoken answer is the content of the TERMINAL message — the one
      // with no tool calls. Text that arrives *alongside* a tool call is
      // narration ("I'll write the file first"), and treating it as the answer
      // meant a model that narrated got its preamble read out instead of its
      // conclusion, truncated mid-sentence.
      if (msg.content) {
        const text = String(msg.content).trim();
        this.emit('text_delta', { text });
        if (!calls.length) finalText = text;
        else narration = text;
      }

      if (!calls.length) {
        // A text-only reply usually means "done" — but not always. Models
        // routinely stop after one step to announce the next one ("I've
        // written the file. Now I'll run it."), and treating that as the
        // final answer is what made this a one-shot loop instead of an
        // agentic one. When the model says it is about to continue, tell it
        // to go ahead rather than ending its turn for it.
        if (nudges < maxNudges && looksUnfinished(finalText, persistent)) {
          nudges += 1;
          this.messages.push({
            role: 'user',
            content: 'Continue. Do the next step yourself with the tools — do not describe it. '
              + 'When everything is genuinely finished, give the final answer.',
          });
          continue;
        }
        break;
      }

      // Execute in parallel; results must all come back before the next call.
      await Promise.all(calls.map(async (call) => {
        const name = call.function?.name || 'unknown';
        let args = {};
        try {
          args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          // Smaller models emit almost-JSON. Report it rather than crashing —
          // the model can usually correct itself when told.
          this.messages.push({
            role: 'tool', tool_call_id: call.id, name,
            content: `Could not parse arguments as JSON: ${call.function?.arguments}`,
          });
          return;
        }

        this.emit('tool_start', { id: call.id, name, input: args, label: describe(name, args) });
        const t0 = Date.now();
        const res = await this.toolHost.call(name, args);
        this.emit('tool_result', {
          id: call.id, name, isError: res.isError,
          durationMs: Date.now() - t0,
          preview: res.text.slice(0, 240).replace(/\s+/g, ' '),
        });

        // THE feedback edge. Everything else is plumbing.
        this.messages.push({
          role: 'tool', tool_call_id: call.id, name,
          content: res.text.slice(0, 8000),
        });
      }));

      this._trim();
    }

    // If the model ran out of iterations, or ended on a tool call, the last
    // thing it said is better than silence.
    if (!finalText) finalText = narration;

    this.emit('usage', { input_tokens: usage.input, output_tokens: usage.output });
    this.emit('turn_end', {
      text: finalText,
      ok: Boolean(finalText) || iterations < maxIterations,
      reason: iterations >= maxIterations ? 'max_iterations' : 'success',
      turns: iterations,
      durationMs: Date.now() - startedAt,
    });
  }

  /** Drop the oldest exchanges but never the system prompt. */
  _trim() {
    if (this.messages.length <= HISTORY_LIMIT) return;
    const [system, ...rest] = this.messages;
    let cut = rest.slice(-(HISTORY_LIMIT - 1));
    // A tool message whose originating assistant turn was trimmed away is
    // invalid to most providers; drop the orphans at the front.
    while (cut.length && cut[0].role === 'tool') cut = cut.slice(1);
    this.messages = [system, ...cut];
  }

  /** Try each key in turn; 429 and 503 are capacity, not failure. */
  async _complete() {
    // Short attempts, several of them.
    //
    // This used to allow one attempt per key with a FOUR MINUTE timeout each:
    // five keys meant twenty minutes of silence while the user heard nothing
    // but "still working". The measured behaviour justifies the opposite
    // shape — the same coding request returned in 5.7s, 7.9s and 22.7s on
    // three good runs and timed out entirely on others, so the engine is
    // intermittent rather than slow. Against intermittency, three short
    // attempts on different keys beat one long wait.
    const attempts = Math.min(3, Math.max(1, this.apiKeys.length));
    let lastError = null;

    for (let n = 0; n < attempts; n += 1) {
      const key = this.apiKeys[(this.keyIndex + n) % Math.max(1, this.apiKeys.length)] || null;
      this.aborter = new AbortController();
      const timer = setTimeout(() => this.aborter.abort(), this.requestTimeoutMs);
      try {
        const { extra_body: extraBody, ...tuning } = this.modelParams;
        const res = await fetch(this.engine.endpoint, {
          method: 'POST',
          signal: this.aborter.signal,
          headers: {
            'content-type': 'application/json',
            ...(key ? { Authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify({
            model: this.model,
            messages: this.messages,
            tools: this.tools,
            tool_choice: 'auto',
            temperature: 0.2,
            max_tokens: this.engine.maxTokens || 4096,
            ...tuning,          // per-model temperature / top_p / seed
            ...(extraBody || {}), // e.g. reasoning_budget, chat_template_kwargs
          }),
        });

        if (res.status === 429 || res.status === 503) {
          lastError = new Error(`${this.engine.label}: at capacity (HTTP ${res.status})`);
          this.keyIndex = (this.keyIndex + n + 1) % attempts;
          continue;
        }

        const body = await res.json();
        if (!res.ok) {
          const detail = body?.error?.message || body?.detail || `HTTP ${res.status}`;
          throw new Error(`${this.engine.label}: ${String(detail).slice(0, 200)}`);
        }
        // Stick with whatever key worked.
        this.keyIndex = (this.keyIndex + n) % attempts;
        return body;
      } catch (e) {
        if (e.name === 'AbortError' && this.stopping) throw e;
        lastError = e.name === 'AbortError'
          ? new Error(`${this.engine.label} did not respond within `
            + `${Math.round(this.requestTimeoutMs / 1000)}s on model ${this.model}.`)
          : e;
        // A timeout is usually a cold or overloaded worker; one more key may
        // land on a warm one. Tell the user rather than going quiet again.
        if (e.name !== 'AbortError') throw e;
        this.emit('tool_result', {
          id: 'engine', name: 'engine', isError: true, durationMs: this.requestTimeoutMs,
          preview: `${this.engine.label} timed out — trying another key.`,
        });
      } finally {
        clearTimeout(timer);
        this.aborter = null;
      }
    }
    throw lastError || new Error(`${this.engine.label}: no key succeeded`);
  }
}

/** Human-readable chip text, matching ClaudeCodeSession's vocabulary. */
function describe(name, input = {}) {
  const n = name.replace(/^desktop_/, '');
  const s = (k) => (typeof input?.[k] === 'string' ? input[k] : null);
  const cut = (v, len) => (v && v.length > len ? `${v.slice(0, len - 1)}…` : v || '');
  const base = (p) => (p ? String(p).split('/').pop() : '');
  switch (n) {
    case 'bash': return `Run: ${cut(s('command'), 70)}`;
    case 'read_file': return `Read ${base(s('path'))}`;
    case 'write_file': return `Write ${base(s('path'))}`;
    case 'edit_file': return `Edit ${base(s('path'))}`;
    case 'list_dir': return `List ${base(s('path'))}`;
    case 'glob': return `Find ${cut(s('pattern'), 40)}`;
    case 'grep': return `Search ${cut(s('pattern'), 40)}`;
    case 'download_file': return `Download ${cut(s('url'), 50)}`;
    case 'open_app': return `Open ${s('name')}`;
    case 'browser_navigate': return `Browse ${cut(s('url'), 50)}`;
    case 'screenshot': return 'Look at the screen';
    case 'speak': return 'Speak';
    default: return n.replace(/_/g, ' ');
  }
}

module.exports = { ToolLoopSession };
