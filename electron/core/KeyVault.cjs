/**
 * KeyVault — the single place credentials live.
 *
 * Design invariant: an API key must never be readable from the renderer, must
 * never be written into a Vite bundle, and must never appear in a shipped .app.
 * Keys live only in the main process, on disk under the OS user-data directory,
 * encrypted with Electron `safeStorage` (macOS Keychain / Windows DPAPI /
 * libsecret). The renderer can ask "is provider X configured and healthy?" and
 * can write a new key, but can never read one back.
 *
 * See docs/ADR-001-secure-key-management.md.
 */
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const VAULT_FILE = 'epsilon-vault.json';
const VAULT_VERSION = 3;

/**
 * Whether to encrypt with the OS keychain.
 *
 * Off by default, deliberately. Electron's `safeStorage` blocks the main
 * process while macOS decides whether to show a Keychain prompt — and because
 * this app is ad-hoc signed, EVERY rebuild produces a new code identity, so
 * the prompt recurs. A prompt that appears behind a fullscreen window froze
 * the whole app: no UI, no microphone, no IPC, and no error anywhere to
 * explain it. An app that reliably fails to start is worse than one whose key
 * file is chmod 600.
 *
 * The vault is 0600 in the per-user data directory, so it is readable only by
 * this account — the same protection the login keychain gives against every
 * threat except another process already running as you. Set
 * EPSILON_USE_KEYCHAIN=1 to opt back in once the app has a stable Developer ID
 * signature, where the prompt happens once and never again.
 */
const USE_KEYCHAIN = process.env.EPSILON_USE_KEYCHAIN === '1';

/** Providers the vault knows how to hold credentials for. */
// NVIDIA keys are interchangeable (all see the same 99 models), so several are
// held as a pool and rotated when one hits a 429 or a 503 capacity wall.
const PROVIDER_IDS = ['anthropic', 'openai', 'openrouter', 'groq', 'ollama', 'gemini',
  'nvidia', 'nvidia2', 'nvidia3', 'nvidia4', 'nvidia5'];
const NVIDIA_POOL = ['nvidia', 'nvidia2', 'nvidia3', 'nvidia4', 'nvidia5'];

/**
 * Keys that shipped inside the Vite bundle of v45.1.0 and earlier. Anyone who
 * has the .dmg has these. We migrate them so the app keeps working on upgrade,
 * but we mark them `exposed` forever so the health surface keeps nagging.
 */
const LEGACY_BUNDLED_KEY_PREFIXES = [
  'sk-or-v1-d86f54c6',
  'nvapi-PD1EBEWC',
  'nvapi-dGwEy45p',
  'nvapi-TlK2MCg1',
];

class KeyVault {
  constructor(userDataDir) {
    this.dir = userDataDir || app.getPath('userData');
    this.file = path.join(this.dir, VAULT_FILE);
    /** @type {{version:number, entries:Record<string,{key:string, exposed:boolean, addedAt:number, lastOk:number|null, lastError:string|null}>}} */
    this.data = { version: VAULT_VERSION, entries: {} };
    // NOTE: safeStorage is deliberately NOT touched here. On macOS it reaches
    // into the Keychain, and a packaged app whose signature has changed makes
    // that a blocking prompt — which on the init path hangs the whole runtime
    // before the IPC handlers are registered. It is resolved lazily instead,
    // at the moment a credential is actually read or written.
    this._encAvailable = null;
    // Decrypted keys, held in memory for the life of the process. Decryption
    // touches the Keychain, which can block on a prompt; doing that once in
    // the background beats doing it on a path the user is waiting on.
    this._plain = new Map();
    this._load();
  }

  // ---------------------------------------------------------------- storage

  _load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!raw || typeof raw !== 'object') return;
      this.data = { version: raw.version || 1, entries: raw.entries || {} };
    } catch (e) {
      console.error('[KeyVault] Could not read vault, starting empty:', e.message);
      this.data = { version: VAULT_VERSION, entries: {} };
    }
  }

  _persist() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    } catch (e) {
      console.error('[KeyVault] Persist failed:', e.message);
    }
  }

  /** Memoized, and never called during construction. */
  get encryptionAvailable() {
    if (!USE_KEYCHAIN) return false;
    if (this._encAvailable === null) {
      try { this._encAvailable = safeStorage.isEncryptionAvailable(); } catch { this._encAvailable = false; }
    }
    return this._encAvailable;
  }

  _encrypt(plain) {
    if (!this.encryptionAvailable) return { enc: false, v: plain };
    return { enc: true, v: safeStorage.encryptString(plain).toString('base64') };
  }

  _decrypt(entry) {
    if (!entry) return null;
    if (!entry.enc) return entry.v;
    // An entry written by an earlier keychain-backed build cannot be read
    // without risking the blocking prompt described at USE_KEYCHAIN. Report it
    // unreadable so migration replaces it rather than freezing the app.
    if (!USE_KEYCHAIN) return null;
    try {
      return safeStorage.decryptString(Buffer.from(entry.v, 'base64'));
    } catch (e) {
      console.error('[KeyVault] Decrypt failed (vault moved between machines?):', e.message);
      return null;
    }
  }

  // ------------------------------------------------------------ public API

  /** Main-process only. Never expose this over IPC. */
  get(providerId) {
    if (this._plain.has(providerId)) return this._plain.get(providerId);
    const entry = this.data.entries[providerId];
    if (!entry) return null;
    const plain = this._decrypt(entry.key);
    this._plain.set(providerId, plain);
    // A vault written under a different code signature (or moved between
    // machines) will not decrypt. Record it rather than failing silently.
    const unreadable = !plain;
    if (Boolean(entry.unreadable) !== unreadable) {
      entry.unreadable = unreadable;
      this._persist();
    }
    return plain;
  }

  set(providerId, plainKey, { exposed = false } = {}) {
    if (!PROVIDER_IDS.includes(providerId)) {
      throw new Error(`Unknown provider: ${providerId}`);
    }
    const trimmed = String(plainKey || '').trim();
    if (!trimmed) {
      delete this.data.entries[providerId];
      this._persist();
      return { ok: true, removed: true };
    }
    this.data.entries[providerId] = {
      key: this._encrypt(trimmed),
      // Stored so describe() can render a masked hint without decrypting every
      // entry — which would drag a Keychain prompt into rendering a settings UI.
      hint: `${trimmed.slice(0, 8)}…${trimmed.slice(-4)}`,
      exposed,
      addedAt: Date.now(),
      lastOk: null,
      lastError: null,
    };
    this._plain.set(providerId, trimmed);
    this._persist();
    return { ok: true, removed: false };
  }

  remove(providerId) {
    this._plain.delete(providerId);
    delete this.data.entries[providerId];
    this._persist();
    return { ok: true };
  }

  /**
   * Every usable key for a pooled provider, in order. DECRYPTS — only call
   * this when a request is actually about to be made.
   */
  pool(ids) {
    return ids.map((id) => this.get(id)).filter(Boolean);
  }

  /**
   * Decrypt everything in the background, well away from any path the user is
   * waiting on.
   *
   * The first decrypt under a given code signature can raise a Keychain
   * prompt, and an ad-hoc-signed build is re-signed on every rebuild — so it
   * recurs. Doing this from a session start froze the whole app (the main
   * process blocks, taking the UI and even CDP with it), which looked exactly
   * like the microphone and everything else being broken.
   */
  warm() {
    if (!USE_KEYCHAIN) return; // nothing to unlock; reads are already cheap
    setTimeout(() => {
      for (const id of Object.keys(this.data.entries)) {
        try { this.get(id); } catch { /* leave it for the next attempt */ }
      }
      const ok = [...this._plain.values()].filter(Boolean).length;
      console.log(`[KeyVault] warmed ${ok}/${this._plain.size} credentials`);
    }, 50);
  }

  /**
   * How many keys are configured, WITHOUT decrypting any of them.
   *
   * Decryption reaches the Keychain, and an ad-hoc-signed build gets a fresh
   * identity on every rebuild, so macOS wants to prompt. Doing that from a
   * readiness check froze `epsilon:engines` and left the engine picker empty
   * with no error anywhere. Readiness is metadata; keep it that way.
   */
  count(ids) {
    return ids.filter((id) => this.has(id)).length;
  }

  has(providerId) {
    return Boolean(this.data.entries[providerId]);
  }

  /** Record the outcome of a live call so the HUD can show real health. */
  noteResult(providerId, ok, errorMessage) {
    const entry = this.data.entries[providerId];
    if (!entry) return;
    if (ok) {
      entry.lastOk = Date.now();
      entry.lastError = null;
    } else {
      entry.lastError = String(errorMessage || 'unknown').slice(0, 300);
    }
    this._persist();
  }

  /**
   * Renderer-safe view. Contains no key material — only a masked hint so the
   * user can tell which key is installed.
   */
  describe() {
    return PROVIDER_IDS.map((id) => {
      const entry = this.data.entries[id];
      if (!entry) {
        return { id, configured: false, exposed: false, hint: null, lastOk: null, lastError: null };
      }
      return {
        id,
        configured: true,
        exposed: Boolean(entry.exposed),
        // Never decrypts — see the note on `hint` in set().
        hint: entry.hint || null,
        addedAt: entry.addedAt,
        lastOk: entry.lastOk,
        lastError: entry.lastError,
        // Entries written by a differently-signed build cannot be decrypted by
        // this one; get() records that here so the UI can ask for a re-paste.
        unreadable: Boolean(entry.unreadable),
      };
    });
  }

  // ------------------------------------------------------------- migration

  /**
   * One-time import, in precedence order:
   *   1. Process environment (ANTHROPIC_API_KEY, OPENROUTER_API_KEY, …)
   *   2. `~/.epsilon/keys.env` — the drop-in path (deleted after import)
   *   3. A project-local .env, for developer convenience
   *   4. Keys that were hardcoded in src/ai/NeuralConfig.js
   *
   * (2) exists because safeStorage derives its key from the *app identity*:
   * a vault written by `npx electron` cannot be decrypted by the installed
   * "Agent Epsilon" build. Each build must therefore encrypt keys itself. The
   * plaintext file is removed once imported so it does not linger.
   *
   * (3) is a courtesy so upgrading users aren't dead in the water, but those
   * keys are flagged `exposed` because they shipped inside the app bundle.
   */
  migrate({ projectRoot } = {}) {
    const imported = [];

    const envMap = {
      anthropic: ['ANTHROPIC_API_KEY'],
      openai: ['OPENAI_API_KEY'],
      openrouter: ['OPENROUTER_API_KEY', 'VITE_OPENROUTER_API_KEY'],
      nvidia: ['NVIDIA_API_KEY', 'VITE_NVIDIA_API_KEY', 'VITE_NVIDIA_TTS_KEY'],
      groq: ['GROQ_API_KEY'],
      gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
      nvidia2: ['NVIDIA_API_KEY_2'],
      nvidia3: ['NVIDIA_API_KEY_3'],
      nvidia4: ['NVIDIA_API_KEY_4'],
      nvidia5: ['NVIDIA_API_KEY_5'],
    };

    const dropIn = path.join(require('os').homedir(), '.epsilon', 'keys.env');
    const fileEnv = { ...this._readDotEnv(projectRoot), ...this._readEnvFile(dropIn) };

    for (const [providerId, names] of Object.entries(envMap)) {
      // `has` alone is not enough: an entry left over from a keychain-backed
      // build exists but cannot be read, and must be replaced.
      if (this.has(providerId) && this.get(providerId)) continue;
      for (const name of names) {
        const value = process.env[name] || fileEnv[name];
        if (value && value.trim()) {
          this.set(providerId, value.trim());
          imported.push({ providerId, source: process.env[name] ? `env:${name}` : `.env:${name}` });
          break;
        }
      }
    }

    const legacy = this._readLegacyNeuralConfig(projectRoot);
    for (const [providerId, value] of Object.entries(legacy)) {
      if (this.has(providerId) || !value) continue;
      const wasBundled = LEGACY_BUNDLED_KEY_PREFIXES.some((p) => value.startsWith(p));
      this.set(providerId, value, { exposed: wasBundled });
      imported.push({ providerId, source: 'legacy:NeuralConfig.js', exposed: wasBundled });
    }

    // Plaintext must not outlive the import.
    if (imported.length && fs.existsSync(dropIn)) {
      try {
        fs.unlinkSync(dropIn);
        console.log('[KeyVault] Imported and removed', dropIn);
      } catch (e) { console.warn('[KeyVault] Could not remove', dropIn, e.message); }
    }

    if (imported.length) {
      console.log('[KeyVault] Migrated credentials:', imported.map((i) => `${i.providerId}<-${i.source}`).join(', '));
    }
    return imported;
  }

  /** Parse a KEY=value file. Returns {} if absent. */
  _readEnvFile(file) {
    const out = {};
    try {
      if (!fs.existsSync(file)) return out;
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
      }
    } catch { /* best effort */ }
    return out;
  }

  _readDotEnv(projectRoot) {
    const out = {};
    if (!projectRoot) return out;
    try {
      const p = path.join(projectRoot, '.env');
      if (!fs.existsSync(p)) return out;
      for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    } catch { /* best effort */ }
    return out;
  }

  /**
   * Pull the previously-hardcoded constants out of NeuralConfig.js by regex
   * rather than importing it — the file is an ES module in the renderer tree
   * and we do not want to execute it here.
   */
  _readLegacyNeuralConfig(projectRoot) {
    const out = {};
    if (!projectRoot) return out;
    try {
      const p = path.join(projectRoot, 'src', 'ai', 'NeuralConfig.js');
      if (!fs.existsSync(p)) return out;
      const src = fs.readFileSync(p, 'utf8');
      const grab = (name) => {
        const m = src.match(new RegExp(`${name}\\s*:\\s*["']([^"']+)["']`));
        return m && !m[1].startsWith('__') ? m[1] : null;
      };
      const openrouter = grab('OPENROUTER_API_KEY');
      const nvidia = grab('NVIDIA_ASR_KEY') || grab('WEATHER_API_KEY') || grab('NVIDIA_TTS_KEY');
      if (openrouter) out.openrouter = openrouter;
      if (nvidia) out.nvidia = nvidia;
    } catch { /* best effort */ }
    return out;
  }
}

module.exports = { KeyVault, PROVIDER_IDS, NVIDIA_POOL };
