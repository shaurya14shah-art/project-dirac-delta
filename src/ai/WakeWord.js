import { eventBus } from '../utils/EventBus.js';

/**
 * WakeWord — hands-free activation.
 *
 * Runs one continuous recognizer for the whole app and drives a small state
 * machine:
 *
 *   dormant  ──"epsilon…"──▶  armed  ──utterance──▶  dispatch  ──▶ dormant
 *      ▲                        │
 *      └────── timeout ─────────┘
 *
 * Two details make this feel responsive rather than clunky:
 *
 *  1. **Same-breath commands.** "Epsilon, open Safari" dispatches immediately
 *     with the trailing clause as the command — you don't wait for a beep.
 *     A bare "Epsilon" arms and waits for the next utterance.
 *  2. **Barge-in.** "Epsilon, stop" while it is talking or working interrupts
 *     the run, checked against interim results so it lands fast.
 *
 * Self-hearing is handled by muting while TTS is speaking. macOS `say` output
 * would otherwise be transcribed straight back in as a command.
 */

const WAKE_PATTERNS = [
  /\b(?:hey|ok(?:ay)?|yo)?\s*epsilon\b/i,
  /\b(?:hey|ok(?:ay)?)\s+(?:up)?silon\b/i, // recognizers mishear this constantly
  /\bagent\s+epsilon\b/i,
];

const STOP_PATTERNS = [
  /\bepsilon[,.]?\s+(?:stop|cancel|abort|never\s*mind|shut\s*up|quiet)\b/i,
  /\b(?:stop|cancel)\s+epsilon\b/i,
];

/** Filler the recognizer emits when it hears the tail of our own speech. */
const NOISE = /^(?:uh|um|ah|hmm|mm|yeah|ok|okay|the|a|and|so|you|thanks?)\.?$/i;

export class WakeWord {
  constructor({ onCommand, onStop, onStateChange, transcriber } = {}) {
    this.onCommand = onCommand || (() => {});
    this.onStop = onStop || (() => {});
    this.onStateChange = onStateChange || (() => {});

    this.state = 'off';          // off | dormant | armed | muted
    this.enabled = false;
    this.muted = false;
    this.recognition = null;
    this.armedAt = 0;
    this.armedTimer = null;
    this.restartTimer = null;
    this.lastDispatch = { text: '', at: 0 };

    /** How long we stay armed after a bare wake word before standing down. */
    this.armWindowMs = 8000;

    /** Cloud STT used when the browser recognizer is unavailable or dead. */
    this.transcriber = transcriber || null;
    this.mode = null;          // 'web' | 'cloud'
    this.webFailures = 0;

    this.supported = Boolean(
      globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition,
    ) || Boolean(this.transcriber);
  }

  // --------------------------------------------------------------- lifecycle

  start() {
    if (!this.supported) {
      console.warn('[WakeWord] No SpeechRecognition in this runtime; voice activation is off.');
      return false;
    }
    this.enabled = true;
    this._spinUp();
    return true;
  }

  stop() {
    this.enabled = false;
    clearTimeout(this.restartTimer);
    clearTimeout(this.armedTimer);
    clearTimeout(this._cloudTimer);
    try { this.transcriber?.stop?.(); } catch { /* not recording */ }
    this._teardown();
    this._setState('off');
  }

  /**
   * Silence the listener while Epsilon speaks, so it does not transcribe its
   * own voice. Recognition is torn down rather than paused — a suspended
   * recognizer still buffers audio and replays it on resume.
   */
  mute() {
    if (this.muted) return;
    this.muted = true;
    clearTimeout(this._cloudTimer);
    try { this.transcriber?.stop?.(); } catch { /* not recording */ }
    this._teardown();
    this._setState('muted');
  }

  unmute() {
    if (!this.muted) return;
    this.muted = false;
    if (!this.enabled) return;
    if (this.mode === 'cloud') this._cycleCloud();
    else this._spinUp();
  }

  /** Treat a button press as if the wake word had just been heard. */
  arm() {
    this._arm();
  }

  _setState(next) {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange(next);
    eventBus.emit('epsilon:wake_state', next);
  }

  _teardown() {
    const r = this.recognition;
    this.recognition = null;
    if (!r) return;
    try { r.onend = null; r.onerror = null; r.onresult = null; r.abort(); } catch { /* already dead */ }
  }

  _spinUp() {
    if (!this.enabled || this.muted || this.recognition || this.mode === 'cloud') return;
    const Impl = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    if (!Impl) { this._startCloud(); return; }
    const r = new Impl();
    r.continuous = true;
    r.interimResults = true;
    r.lang = 'en-US';
    r.maxAlternatives = 1;

    r.onresult = (event) => this._onResult(event);

    r.onerror = (event) => {
      // `no-speech` and `aborted` are the normal rhythm of a always-on
      // recognizer, not failures worth logging.
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        console.warn('[WakeWord] Microphone permission denied; voice activation disabled.');
        this.enabled = false;
        this._setState('off');
        return;
      }
      // `network` from the WebKit recognizer in Electron means the speech
      // endpoint is unreachable — it will never produce a transcript, so keep
      // retrying it forever and the mic appears dead. Switch to cloud STT.
      if (event.error === 'network') {
        this.webFailures += 1;
        if (this.webFailures >= 2 && this.transcriber) {
          console.warn('[WakeWord] Web speech unavailable; switching to cloud transcription.');
          this._teardown();
          this._startCloud();
        }
        return;
      }
      if (!['no-speech', 'aborted', 'network'].includes(event.error)) {
        console.warn('[WakeWord] recognition error:', event.error);
      }
    };

    // The engine stops on its own every minute or so; keep it alive.
    r.onend = () => {
      this.recognition = null;
      if (!this.enabled || this.muted) return;
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => this._spinUp(), 250);
    };

    try {
      r.start();
      this.recognition = r;
      if (this.state !== 'armed') this._setState('dormant');
    } catch (e) {
      // start() throws if a previous instance hasn't finished tearing down.
      this.restartTimer = setTimeout(() => this._spinUp(), 500);
    }
  }

  /**
   * Cloud transcription loop: record an utterance, transcribe it, feed the
   * text through exactly the same wake/stop matching as the browser path.
   */
  async _startCloud() {
    if (!this.transcriber || this.mode === 'cloud') return;
    this.mode = 'cloud';
    this._setState(this.muted ? 'muted' : 'dormant');

    this.transcriber.onResult((text) => {
      if (!text || !text.trim()) { this._cycleCloud(); return; }
      this._consume(text.trim());
      this._cycleCloud();
    });
    this._cycleCloud();
  }

  _cycleCloud() {
    clearTimeout(this._cloudTimer);
    if (!this.enabled || this.muted || this.mode !== 'cloud') return;
    // A small gap keeps us from re-recording our own trailing audio.
    this._cloudTimer = setTimeout(() => {
      try { this.transcriber.start(null, { forceCloud: true }); } catch { /* retry next cycle */ }
    }, 400);
  }

  // ------------------------------------------------------------ recognition

  /** Shared by both transcription paths. */
  _consume(text) {
    if (STOP_PATTERNS.some((p) => p.test(text))) { this._disarm(); this.onStop(); return; }
    if (this.state === 'armed') { this._disarm(); this._dispatch(text); return; }
    const match = this._matchWake(text);
    if (!match) return;
    if (match.command) this._dispatch(match.command);
    else this._arm();
  }

  _onResult(event) {
    let interim = '';
    let final = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      if (result.isFinal) final += result[0].transcript;
      else interim += result[0].transcript;
    }

    // Barge-in runs on interim text so "Epsilon, stop" lands mid-sentence
    // rather than after the recognizer decides the phrase is complete.
    const live = `${final} ${interim}`.trim();
    if (live && STOP_PATTERNS.some((p) => p.test(live))) {
      this._disarm();
      this.onStop();
      return;
    }

    const text = final.trim();
    if (!text) return;

    if (this.state === 'armed') {
      this._disarm();
      this._dispatch(text);
      return;
    }

    const match = this._matchWake(text);
    if (!match) return;

    if (match.command) this._dispatch(match.command);
    else this._arm();
  }

  /**
   * Split an utterance at the wake word.
   * @returns {{command: string}|null}
   */
  _matchWake(text) {
    for (const pattern of WAKE_PATTERNS) {
      const m = pattern.exec(text);
      if (!m) continue;
      const tail = text
        .slice(m.index + m[0].length)
        .replace(/^[\s,.;:!?—-]+/, '')
        .trim();
      return { command: tail };
    }
    return null;
  }

  _arm() {
    clearTimeout(this.armedTimer);
    this.armedAt = Date.now();
    this._setState('armed');
    eventBus.emit('epsilon:wake_detected');
    this.armedTimer = setTimeout(() => {
      if (this.state === 'armed') this._disarm();
    }, this.armWindowMs);
  }

  _disarm() {
    clearTimeout(this.armedTimer);
    if (this.state === 'armed') this._setState(this.muted ? 'muted' : 'dormant');
  }

  _dispatch(command) {
    const clean = command.trim();
    if (!clean || NOISE.test(clean)) return;

    // The recognizer re-emits near-identical finals when a phrase is revised.
    const now = Date.now();
    if (clean === this.lastDispatch.text && now - this.lastDispatch.at < 3000) return;
    this.lastDispatch = { text: clean, at: now };

    this.onCommand(clean);
  }
}
