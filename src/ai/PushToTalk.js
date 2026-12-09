import { eventBus } from '../utils/EventBus.js';

/**
 * PushToTalk — the mic button.
 *
 *     press → record → (press again, or 2s of silence) → transcribe → send
 *
 * The same path serves hands-free: the wake word presses this button.
 *
 * Explicit and observable at every step. The previous approach relied on the
 * browser's continuous recognizer, which in Electron never returns a transcript
 * and gave no error, so speaking simply did nothing.
 *
 * The stream is opened once and kept, because re-acquiring the microphone per
 * press costs several hundred milliseconds and drops the first word.
 */
export class PushToTalk {
  /**
   * @param {object} o
   * @param {(text:string)=>void} o.onTranscript  called with the final text
   * @param {(state:string, detail?:object)=>void} [o.onState]
   */
  constructor({ onTranscript, onState } = {}) {
    this.onTranscript = onTranscript || (() => {});
    this.onState = onState || (() => {});

    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.state = 'idle';      // idle | recording | transcribing
    this.startedAt = 0;

    this.silenceMs = 2000;    // trailing silence that ends a phrase
    // Hard cap. A spoken command is a sentence, not a monologue, and this is
    // the last line of defence if the silence detector is ever wrong again —
    // 30s of it was long enough to feel like "it never stops".
    this.maxMs = 15000;
    // If nobody starts talking at all, give up quickly and transcribe nothing.
    // Hands-free triggers on a misheard phrase now and then; without this the
    // recorder would hold the microphone for the full cap and then pay to have
    // thirty seconds of silence transcribed.
    this.noSpeechMs = 6000;
    this._heardSpeech = false;
    this._analyser = null;
    this._vadTimer = null;
    this._maxTimer = null;
  }

  get busy() { return this.state !== 'idle'; }

  /** One entry point for the button: start if idle, stop if recording. */
  toggle() {
    if (this.state === 'recording') return this.stop();
    if (this.state === 'idle') return this.start();
    return undefined; // mid-transcription; ignore
  }

  async start() {
    if (this.state !== 'idle') return;
    try {
      if (!this.stream || !this.stream.active) {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      }
    } catch (e) {
      this._set('error', { message: `Microphone unavailable: ${e.name}` });
      this._set('idle');
      return;
    }

    // Opus in WebM is what Chromium reliably produces, and Gemini accepts it.
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
      .find((t) => MediaRecorder.isTypeSupported(t)) || '';
    this.mimeType = mimeType.split(';')[0] || 'audio/webm';

    this.chunks = [];
    this._heardSpeech = false;
    this.recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    this.recorder.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.recorder.onstop = () => this._finish();
    this.recorder.start();

    this.startedAt = Date.now();
    this._set('recording');
    this._startSilenceWatch();
    this._maxTimer = setTimeout(() => this.stop(), this.maxMs);
  }

  stop() {
    if (this.state !== 'recording') return;
    clearTimeout(this._maxTimer);
    clearInterval(this._vadTimer);
    this._vadTimer = null;
    try { this.recorder?.stop(); } catch { this._set('idle'); }
  }

  /** Release the microphone entirely (e.g. on teardown). */
  dispose() {
    this.stop();
    try { this.stream?.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ }
    this.stream = null;
  }

  // ------------------------------------------------------------------ innards

  _set(state, detail) {
    this.state = state === 'error' ? this.state : state;
    this.onState(state, detail);
    eventBus.emit('epsilon:ptt_state', { state, ...detail });
  }

  /**
   * End the phrase after a stretch of quiet, so the user does not have to press
   * twice. Requires hearing speech first — otherwise an immediate silence
   * reading would cut the recording off before they start talking.
   */
  _startSilenceWatch() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(this.stream);
      const analyser = ctx.createAnalyser();
      // Time domain, not frequency: RMS over the waveform is a stable measure
      // of loudness, where the peak frequency bin jitters wildly between
      // syllables and reads a quiet room as speech.
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0;
      src.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);

      let heardSpeech = false;
      let quietSince = Date.now();
      const startedAt = Date.now();
      let floor = 0.02;
      let loudRun = 0;
      // Listen to the room before judging it. The first 300ms are used only to
      // learn the ambient level — a threshold guessed in advance is the bug
      // this replaces. Capped, so that starting to talk immediately cannot
      // calibrate the threshold above your own voice.
      const CALIBRATE_MS = 300;
      let calibrated = false;
      let calSum = 0;
      let calN = 0;

      this._vadTimer = setInterval(() => {
        if (this.state !== 'recording') return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i += 1) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);

        eventBus.emit('epsilon:ptt_level', { level: Math.min(1, rms / 0.25) });

        if (!calibrated) {
          calSum += rms; calN += 1;
          if (Date.now() - startedAt < CALIBRATE_MS) return;
          floor = Math.min(calSum / Math.max(calN, 1), 0.05);
          calibrated = true;
          return;
        }

        // Two thresholds, not one.
        //
        // The old test was `peak > 22` on a frequency bin — a fixed number —
        // and in a room whose ambient level sits above it, every tick counted
        // as speech, the silence timer never elapsed, and recording ran to the
        // hard cap. That is the "it never stops" bug: not a tuning miss, a
        // threshold that could never be right for more than one room.
        //
        // Speaking has to clear a high bar and hold it for three ticks (~210ms)
        // so a chair creak cannot start the clock; staying silent only has to
        // fall below a lower one, so a natural pause mid-sentence does not end
        // the recording early.
        const speakThreshold = Math.max(floor * 3.0, 0.02);
        const quietThreshold = Math.max(floor * 1.8, 0.014);

        // Kept permanently: "it never stops" was impossible to diagnose from
        // outside, and a voice detector that cannot be observed is one that
        // gets tuned by guesswork.
        this.debug = { rms: +rms.toFixed(4), floor: +floor.toFixed(4),
          speak: +speakThreshold.toFixed(4), quiet: +quietThreshold.toFixed(4),
          heard: heardSpeech, run: loudRun, quietFor: Date.now() - quietSince };

        if (rms > speakThreshold) {
          loudRun += 1;
          if (loudRun >= 3) { heardSpeech = true; this._heardSpeech = true; }
        } else {
          loudRun = 0;
        }
        if (rms > quietThreshold) {
          if (heardSpeech) quietSince = Date.now();
          return;
        }

        // Fast down, slow up — otherwise the floor climbs with the voice it is
        // meant to be measuring against, exactly as it did in the native gate.
        floor = rms < floor ? (floor * 0.85 + rms * 0.15) : (floor * 0.995 + rms * 0.005);

        if (!heardSpeech) {
          // Nothing said at all: stand down rather than record the room.
          if (Date.now() - startedAt > this.noSpeechMs) {
            ctx.close().catch(() => {});
            this.stop();
          }
          return;
        }
        if (Date.now() - quietSince > this.silenceMs) {
          ctx.close().catch(() => {});
          this.stop();
        }
      // 70ms rather than 120ms: the silence test only compares timestamps so
      // it is unaffected, but the dots need a faster feed to look smooth.
      }, 70);
    } catch {
      // Without VAD the button still works as press-to-start / press-to-stop.
    }
  }

  async _finish() {
    clearTimeout(this._maxTimer);
    const blob = new Blob(this.chunks, { type: this.mimeType });
    this.chunks = [];

    if (blob.size < 1200 || !this._heardSpeech) {
      // Never pay to transcribe a recording the meter says was silent.
      this._set('idle', { message: "I didn't catch that." });
      return;
    }

    this._set('transcribing');
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const res = await globalThis.epsilon.transcribe(bytes, this.mimeType);
      this._set('idle');
      if (res?.ok && res.text) this.onTranscript(res.text, res.provider);
      else this._set('error', { message: res?.error || 'Transcription failed.' });
    } catch (e) {
      this._set('idle');
      this._set('error', { message: e.message });
    }
  }
}
