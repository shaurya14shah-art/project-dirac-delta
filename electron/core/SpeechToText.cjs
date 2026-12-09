/**
 * SpeechToText — turn recorded audio into a text prompt.
 *
 * The flow this serves is deliberately boring and explicit:
 *
 *     press mic → record → transcribe → send as text → response
 *
 * No wake word, no continuous listening, no voice-activity guessing. The
 * previous design leaned on `webkitSpeechRecognition`, which in Electron fails
 * with `network` and never returns a transcript — silently, which is why the
 * microphone appeared dead.
 *
 * Provider notes, all measured rather than assumed:
 *
 *   • NVIDIA — `integrate.api.nvidia.com` has NO transcription endpoint (404),
 *     and its 99-model catalogue contains no ASR model. NVIDIA's ASR lives on
 *     NVCF as Riva **gRPC** functions (`ai-canary-1b-asr`,
 *     `ai-parakeet-ctc-0_6b-asr`, …), which cannot be driven with a plain JSON
 *     POST — the pexec endpoint returns 500 for every JSON shape. Supporting it
 *     means bundling the Riva protobuf client. Left unimplemented, and the
 *     reason is recorded here so it is not rediscovered from scratch.
 *
 *   • Gemini — verified working: a 5-second WAV came back as an exact
 *     transcript for ~89 tokens. This is the default.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const PROMPT = 'Transcribe this audio exactly as spoken. Reply with only the transcript, '
  + 'no quotes, no commentary. If there is no intelligible speech, reply with exactly: (silence)';

class SpeechToText {
  /** @param {{vault: import('./KeyVault.cjs').KeyVault}} deps */
  constructor({ vault }) {
    this.vault = vault;
    this.lastProvider = null;
  }

  /** Which providers could run right now, in preference order. */
  available() {
    const out = [];
    if (this.vault.has('gemini')) out.push('gemini');
    return out;
  }

  /**
   * @param {Uint8Array|Buffer} audio  recorded audio bytes
   * @param {string} mimeType          e.g. 'audio/webm', 'audio/wav'
   * @returns {Promise<{ok:boolean, text?:string, provider?:string, error?:string}>}
   */
  async transcribe(audio, mimeType = 'audio/webm') {
    const buf = Buffer.isBuffer(audio) ? audio : Buffer.from(audio);
    if (!buf.length) return { ok: false, error: 'No audio was recorded.' };
    // Roughly 1KB per 100ms of Opus; anything this small is a stray click.
    if (buf.length < 1200) return { ok: false, error: 'That was too short to hear.' };

    const providers = this.available();
    if (!providers.length) {
      return { ok: false, error: 'No transcription provider is configured. Add a Gemini key in settings.' };
    }

    let lastError = null;
    for (const p of providers) {
      try {
        const text = await this[`_${p}`](buf, mimeType);
        if (text && text !== '(silence)') {
          this.lastProvider = p;
          this.vault.noteResult(p, true);
          return { ok: true, text, provider: p };
        }
        if (text === '(silence)') return { ok: false, error: "I didn't catch anything." };
      } catch (e) {
        lastError = e.message;
        this.vault.noteResult(p, false, e.message);
      }
    }
    return { ok: false, error: lastError || 'Transcription failed.' };
  }

  async _gemini(buf, mimeType) {
    const key = this.vault.get('gemini');
    if (!key) throw new Error('No Gemini credential.');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const res = await fetch(GEMINI_URL, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: PROMPT },
              { inline_data: { mime_type: mimeType, data: buf.toString('base64') } },
            ],
          }],
          // Deterministic, and short: a spoken command is not an essay.
          generationConfig: { temperature: 0, maxOutputTokens: 200 },
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.error?.message
          ? String(body.error.message).slice(0, 160)
          : `Gemini HTTP ${res.status}`);
      }
      const text = (body?.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '').join('').trim();
      // Models sometimes wrap the transcript in quotes despite instruction.
      return text.replace(/^["'`]+|["'`]+$/g, '').trim();
    } finally {
      clearTimeout(timer);
    }
  }

  /** Renderer-safe status for the HUD. */
  describe() {
    return {
      providers: this.available(),
      active: this.available()[0] || null,
      lastProvider: this.lastProvider,
      note: this.available().length
        ? undefined
        : 'Add a Gemini key to enable speech input.',
    };
  }
}

module.exports = { SpeechToText };
