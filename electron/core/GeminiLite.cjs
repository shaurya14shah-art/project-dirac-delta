/**
 * GeminiLite — the cheap front door.
 *
 * The agentic loop runs on Claude Code, which costs nothing (ADR-001). Gemini
 * is metered, so it earns its place only by *preventing* work, not by doing it:
 * it answers short conversational turns in ~50 tokens so the heavyweight loop
 * is never woken, and defers anything real.
 *
 * Four gates stand between a user utterance and a paid request. Each one is
 * cheaper than the next:
 *
 *   1. local regex  — obvious tool-work never reaches Gemini      (0 tokens)
 *   2. cache        — a repeated question is answered from disk   (0 tokens)
 *   3. budget       — hard per-minute / per-day / per-token caps  (0 tokens)
 *   4. the call     — flash-lite, temp 0, 60 output tokens max    (~50 tokens)
 *
 * Anything that errors, rate-limits, or looks like real work returns
 * `{ defer: true }` and Claude Code takes over. Failing open costs nothing.
 *
 * See docs/ADR-004-gemini-triage.md.
 */
const fs = require('fs');
const path = require('path');

const MODEL = 'gemini-3.5-flash-lite';
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

/**
 * Kept deliberately short — it is billed on every call. `DEFER` is a single
 * token, so a deferral is about as cheap as a request can be.
 */
const SYSTEM = 'You are Epsilon, a desktop assistant. Answer in one short spoken sentence. '
  + 'If the request needs files, apps, code, the web, or this Mac, reply exactly: DEFER';

/**
 * Gate 1. If a request obviously needs tools, Gemini cannot help and asking it
 * is pure waste. Anything matching here goes straight to the agent.
 *
 * Deliberately over-broad: a false positive costs nothing (the agent handles
 * it, exactly as it would have anyway), while a false negative burns a paid
 * round-trip to be told DEFER. When in doubt, add the word.
 */
const NEEDS_TOOLS = new RegExp([
  'open|launch|quit|close|focus|switch to',
  'run|execute|build|compile|install|deploy|start|stop|restart',
  'write|edit|create|make|delete|remove|rename|move|copy|save',
  'refactor|debug|fix|implement|review|patch|lint|format|scaffold|generate',
  'add|update|change|set up|configure|clone|merge|rebase|revert|diff',
  'download|upload|fetch|scrape|browse|search|google|look up',
  'file|folder|directory|repo|project|script|code|function|bug|test',
  'git|npm|pip|brew|docker|node|python|commit|push|pull|branch',
  'screenshot|screen|clipboard|copy that|paste',
  'terminal|shell|command|type |press ',
  'email|calendar|message|remind',
].join('|'), 'i');

/** Anything long is a real task, not small talk. */
const MAX_TRIAGE_CHARS = 180;

const DEFAULT_LIMITS = {
  perMinute: 8,
  perDay: 150,
  tokensPerDay: 40000,
  maxOutputTokens: 60,
  cacheEntries: 400,
};

class GeminiLite {
  /**
   * @param {object} deps
   * @param {import('./KeyVault.cjs').KeyVault} deps.vault
   * @param {string} deps.stateDir
   * @param {object} [deps.limits]
   */
  constructor({ vault, stateDir, limits = {} }) {
    this.vault = vault;
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.statePath = path.join(stateDir, 'epsilon-gemini.json');
    this.state = this._load();
    this.enabled = true;
  }

  // ------------------------------------------------------------------ state

  _load() {
    const empty = { day: this._today(), requests: 0, tokens: 0, saved: 0, cache: {}, recent: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      if (raw.day !== this._today()) return { ...empty, cache: raw.cache || {}, saved: raw.saved || 0 };
      return { ...empty, ...raw };
    } catch {
      return empty;
    }
  }

  _save() {
    try {
      fs.writeFileSync(this.statePath, JSON.stringify(this.state));
    } catch { /* accounting is best-effort; never block a turn on it */ }
  }

  _today() {
    return new Date().toISOString().slice(0, 10);
  }

  _rollDay() {
    if (this.state.day === this._today()) return;
    this.state.day = this._today();
    this.state.requests = 0;
    this.state.tokens = 0;
    this.state.recent = [];
  }

  // ------------------------------------------------------------------ gates

  /** Gate 3: would this call exceed a cap? */
  _budgetBlock() {
    this._rollDay();
    const now = Date.now();
    this.state.recent = (this.state.recent || []).filter((t) => now - t < 60000);
    if (this.state.recent.length >= this.limits.perMinute) return 'per-minute cap';
    if (this.state.requests >= this.limits.perDay) return 'daily request cap';
    if (this.state.tokens >= this.limits.tokensPerDay) return 'daily token cap';
    return null;
  }

  _cacheKey(text) {
    return text.toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();
  }

  _cacheGet(text) {
    const hit = this.state.cache[this._cacheKey(text)];
    return typeof hit === 'string' ? hit : null;
  }

  _cachePut(text, reply) {
    const keys = Object.keys(this.state.cache);
    if (keys.length >= this.limits.cacheEntries) {
      // Cheapest adequate eviction: drop the oldest inserted quarter.
      for (const k of keys.slice(0, Math.ceil(keys.length / 4))) delete this.state.cache[k];
    }
    this.state.cache[this._cacheKey(text)] = reply;
  }

  // ------------------------------------------------------------------- main

  /**
   * @param {string} text
   * @returns {Promise<{reply?:string, defer:boolean, source:string, tokens:number}>}
   */
  async triage(text) {
    const utterance = String(text || '').trim();
    const defer = (source, tokens = 0) => ({ defer: true, source, tokens });

    if (!this.enabled) return defer('disabled');
    if (!utterance || utterance.length > MAX_TRIAGE_CHARS) return defer('too-long');
    if (NEEDS_TOOLS.test(utterance)) return defer('needs-tools');

    const cached = this._cacheGet(utterance);
    if (cached !== null) {
      this.state.saved += 1;
      this._save();
      return cached === 'DEFER'
        ? defer('cache')
        : { reply: cached, defer: false, source: 'cache', tokens: 0 };
    }

    const blocked = this._budgetBlock();
    if (blocked) return defer(`budget:${blocked}`);

    const key = this.vault.get('gemini');
    if (!key) return defer('no-credential');

    let data;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents: [{ parts: [{ text: utterance }] }],
          // temperature 0 keeps replies cacheable; the small cap is the main
          // spend control. thinkingConfig is rejected on flash-lite, and
          // thinking is off by default there anyway.
          generationConfig: { maxOutputTokens: this.limits.maxOutputTokens, temperature: 0 },
        }),
      });
      clearTimeout(timer);
      data = await res.json();
      if (!res.ok) {
        this.vault.noteResult('gemini', false, data?.error?.message || `HTTP ${res.status}`);
        // 429 on a free-tier key is routine. Stop trying for the rest of the
        // minute rather than hammering a closed door.
        if (res.status === 429) this.state.recent = Array(this.limits.perMinute).fill(Date.now());
        this._save();
        return defer(`http:${res.status}`);
      }
    } catch (e) {
      this.vault.noteResult('gemini', false, e.message);
      return defer('network');
    }

    const used = data?.usageMetadata?.totalTokenCount || 0;
    this.state.requests += 1;
    this.state.tokens += used;
    this.state.recent.push(Date.now());
    this.vault.noteResult('gemini', true);

    const reply = (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '').join('').trim();

    if (!reply) { this._save(); return defer('empty', used); }

    this._cachePut(utterance, reply.startsWith('DEFER') ? 'DEFER' : reply);
    this._save();

    if (reply.startsWith('DEFER')) return defer('model', used);
    return { reply, defer: false, source: 'gemini', tokens: used };
  }

  /** Renderer-safe usage report. */
  describe() {
    this._rollDay();
    return {
      enabled: this.enabled,
      model: MODEL,
      configured: this.vault.has('gemini'),
      day: this.state.day,
      requests: this.state.requests,
      tokens: this.state.tokens,
      cachedAnswers: Object.keys(this.state.cache).length,
      callsAvoidedByCache: this.state.saved,
      limits: this.limits,
    };
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    return this.describe();
  }
}

module.exports = { GeminiLite, MODEL };
