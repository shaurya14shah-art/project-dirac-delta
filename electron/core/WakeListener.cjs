/**
 * WakeListener — "Hey Epsilon".
 *
 * Owns the native `epsilon-listen` helper (Speech.framework, on-device) and
 * turns its transcript stream into exactly one event: the wake phrase was
 * spoken. Everything after that is the existing push-to-talk chain, which is
 * already verified end to end — this only presses the button.
 *
 * The split matters for cost. Continuous recognition is free and offline, so
 * the microphone can stay open all day for nothing; the paid transcription
 * (Gemini) runs once per actual command and never during silence.
 *
 * Two rules keep it from being annoying:
 *
 *  1. The phrase needs a greeting in front of the name, so the word "epsilon"
 *     inside an ordinary sentence stays silent. A bare "Epsilon" fires only
 *     when it is the entire utterance.
 *  2. Partial results repeat the same words many times a second, so a trigger
 *     latches until the caller explicitly resumes. Without that, one utterance
 *     starts a dozen recordings.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

/**
 * "Hey Epsilon" — the Siri shape.
 *
 * Mishearings are the norm, not the exception: "epsilon" comes back as
 * "upsilon", "absalon", "epsilon" with odd spacing. The loose name list is
 * deliberate; what keeps it from firing constantly is the *greeting*, which
 * is why `hey`/`ok`/`hi` is required whenever the name appears inside a longer
 * sentence. "…the agent is called Epsilon and it works" must stay silent.
 *
 * The one exception is a bare, whole-utterance "Epsilon" — said alone, to the
 * machine, that is unambiguous. Anchoring it to the entire transcript is what
 * makes it safe; an unanchored bare name matched half the sentences in a
 * conversation *about* this app.
 */
const NAME = '(?:epsilon|upsilon|absalon|epsilion|ipsilon|ep silon|eps alon)';
const GREET = '(?:hey|hay|hi|ok(?:ay)?|yo|hello|agent)';
const WAKE = new RegExp(`\\b${GREET}[\\s,.]*${NAME}\\b`, 'i');
/** Said on its own, as the whole thing that was heard. */
const WAKE_BARE = new RegExp(`^[\\s,.]*${NAME}[\\s,.!?]*$`, 'i');

class WakeListener extends EventEmitter {
  /** @param {{binary?: string}} [o] */
  constructor(o = {}) {
    super();
    // The helper is a real (invisible) .app bundle rather than a loose binary:
    // only a bundle can present the microphone permission prompt, and without
    // that consent macOS feeds the process silence instead of audio.
    // electron-builder unpacks it beside the asar, since nothing inside an asar
    // can be executed.
    this.binary = o.binary || path
      .join(__dirname, '..', 'native', 'EpsilonListener.app', 'Contents', 'MacOS', 'epsilon-listen')
      .replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);

    this.proc = null;
    this.enabled = false;
    this.state = 'off';       // off | starting | listening | paused | error
    this.detail = null;       // last error message, for the HUD
    this.lastHeard = '';
    this.latched = false;     // a trigger is pending; ignore further matches
    this.level = 0;           // live input RMS, for diagnosing a silent mic
    this.noiseFloor = 0;
    this.armed = false;       // is the expensive recognizer running right now?
    this.blocked = false;     // macOS refuses to recognise (Dictation is off)
    this.peakLevel = 0;
    this.format = null;
    this._buf = '';

    // Callbacks waiting on a `status` line from the helper, keyed by message.
    const waiting = new Map();
    this._acks = {
      add: (key, fn) => waiting.set(key, [...(waiting.get(key) || []), fn]),
      delete: (key, fn) => waiting.set(key, (waiting.get(key) || []).filter((f) => f !== fn)),
      fire: (key) => {
        for (const fn of waiting.get(key) || []) fn();
        waiting.delete(key);
      },
    };
  }

  available() {
    try { fs.accessSync(this.binary, fs.constants.X_OK); return true; } catch { return false; }
  }

  start() {
    if (this.proc) return { ok: true, state: this.state };
    if (!this.available()) {
      this._fail('missing', 'The voice listener was not built into this copy of the app.');
      return { ok: false, error: this.detail };
    }

    this.enabled = true;
    this._setState('starting');
    this.proc = spawn(this.binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });

    this.proc.stdout.on('data', (chunk) => this._ingest(chunk));
    this.proc.stderr.on('data', (d) => console.warn('[WakeListener]', String(d).trim()));
    this.proc.on('error', (e) => this._fail('spawn', e.message));
    this.proc.on('exit', (code, signal) => {
      console.warn(`[WakeListener] helper exited code=${code} signal=${signal}`);
      this.proc = null;
      if (!this.enabled) return this._setState('off');

      // A crash while enabled is worth a couple of quiet retries; a loop is
      // not. Respawning a process that aborts on startup burns more CPU than
      // the continuous recognizer this design replaced, which is the opposite
      // of the point.
      this.crashes = (this.crashes || 0) + 1;
      if (this.crashes > 2) {
        return this._fail('crash-loop',
          'The voice listener keeps failing to start, so hands-free is off. '
          + 'Turn on Dictation in System Settings › Keyboard › Dictation and restart the app.');
      }
      if (code !== 0 && this.state !== 'error') {
        this._setState('starting');
        setTimeout(() => { if (this.enabled) this.start(); }, 2000);
      }
    });
    return { ok: true, state: this.state };
  }

  stop() {
    this.enabled = false;
    if (this.proc) {
      try { this.proc.stdin.write('quit\n'); } catch { /* already gone */ }
      const p = this.proc;
      setTimeout(() => { try { p.kill('SIGTERM'); } catch { /* gone */ } }, 300);
    }
    this._setState('off');
  }

  /**
   * Stop feeding the recognizer. Called while Epsilon is recording the command
   * (two consumers would fight over the phrase) and while it is speaking (it
   * would otherwise hear itself say the wake word and start over).
   */
  setPaused(paused) {
    if (!this.proc) return Promise.resolve();
    try { this.proc.stdin.write(paused ? 'pause\n' : 'resume\n'); } catch { return Promise.resolve(); }
    if (!paused) this.latched = false;    // ready to trigger again

    // Wait for the helper to confirm. Pausing releases the audio device, and
    // until it has, `getUserMedia` in the renderer fails with NotFoundError —
    // so "please stop listening" has to mean "has stopped", not "was asked to".
    return new Promise((resolve) => {
      const want = paused ? 'paused' : 'listening';
      const done = () => { clearTimeout(timer); this._acks.delete(want, done); resolve(); };
      const timer = setTimeout(() => { this._acks.delete(want, done); resolve(); }, 1200);
      this._acks.add(want, done);
    });
  }

  describe() {
    return {
      enabled: this.enabled,
      // A listener that can hear but can never recognise is not "listening".
      state: this.blocked ? 'blocked' : this.state,
      available: this.available(),
      // `ready` means the audio engine actually started. Without it the state
      // can read "listening" while the helper is still waiting on a permission
      // prompt and has never heard a thing — the exact silent-failure mode this
      // whole feature keeps falling into.
      ready: Boolean(this.format),
      phrase: 'Hey Epsilon',
      detail: this.detail,
      lastHeard: this.lastHeard,
      level: this.level,
      noiseFloor: this.noiseFloor,
      threshold: this.threshold,
      recogError: this.recogError || null,
      armed: this.armed,
      peakLevel: this.peakLevel,
      format: this.format,
    };
  }

  // ------------------------------------------------------------------ innards

  _ingest(chunk) {
    this._buf += chunk.toString();
    const lines = this._buf.split('\n');
    this._buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      this._handle(msg);
    }
  }

  _handle(msg) {
    switch (msg.type) {
      case 'ready':
        this.detail = null;
        this.crashes = 0;      // it got up; forgive earlier failures
        this.engine = msg.engine;
        this.commands = msg.commands || [];
        this.format = { engine: msg.engine };
        this._setState('listening');
        break;
      case 'level':
        // Kept so "it never heard me" can be diagnosed without a rebuild: a
        // level of 0 means the microphone is dead, a healthy level with no
        // transcript means recognition is the problem.
        this.level = msg.rms;
        this.noiseFloor = msg.floor;
        this.threshold = msg.threshold;
        // `armed` means the recognizer is actually running. It should be false
        // almost always — that is the whole point of the energy gate.
        this.armed = Boolean(msg.armed);
        if (msg.rms > this.peakLevel) this.peakLevel = msg.rms;
        break;
      case 'command':
        // NSSpeechRecognizer matches against a fixed vocabulary, so a command
        // line is already a confirmed hit — no transcript to pattern-match,
        // and no chance of firing on the word "epsilon" mid-sentence.
        this.lastHeard = msg.text || '';
        this._fire(msg.text || '');
        break;
      case 'status':
        this._acks.fire(msg.message);
        if (msg.message === 'paused' || msg.message === 'listening') this._setState(msg.message);
        break;
      case 'recog_error':
        this.recogError = `${msg.message} (${msg.domain} ${msg.code})`;
        console.warn('[WakeListener] recognizer:', this.recogError);
        // 201 is "Siri and Dictation are disabled". The microphone works, the
        // gate works, and not one word will ever be recognised — a failure that
        // looks exactly like silence unless it is said out loud. Surface it
        // once, with the actual fix, and keep the process alive so the level
        // readout still helps.
        if (msg.code === 201 || /siri and dictation/i.test(msg.message || '')) {
          if (!this.blocked) {
            // Sticky. The pause/resume traffic that follows would otherwise
            // overwrite this within a second and the app would go back to
            // claiming it is listening, which is true and useless.
            this.blocked = true;
            this.detail = 'Dictation is turned off, so this Mac will not recognise speech. '
              + 'Turn it on in System Settings › Keyboard › Dictation, then run /listen again.';
            this.emit('state', this.describe());
          }
        }
        break;
      case 'error':
        this._fail(msg.code || 'listener', msg.message || 'The voice listener failed.');
        break;
      default:
        break;
    }
  }

  _fire(text) {
    if (this.latched) return;
    this.latched = true;
    // Stop listening before telling anyone: the recorder is about to open the
    // microphone, and this engine must not be competing for it or hear the
    // command as another wake word.
    this.setPaused(true).then(() => this.emit('wake', { heard: text }));
  }

  _fail(code, message) {
    this.detail = message;
    this.enabled = false;
    this._setState('error');
    this.emit('failed', { code, message });
  }

  _setState(next) {
    if (this.state === next) return;
    this.state = next;
    this.emit('state', this.describe());
  }
}

module.exports = { WakeListener, WAKE, WAKE_BARE };
