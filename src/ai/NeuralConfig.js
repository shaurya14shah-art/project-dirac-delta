/**
 * NeuralConfig — non-secret runtime constants.
 *
 * This file is imported by renderer code, which means Vite inlines it into
 * dist/ and it ships inside the .app. NOTHING SECRET MAY LIVE HERE. Until v46
 * four working API keys did, and anyone with the DMG had them.
 *
 * Credentials now live in the main-process KeyVault (Electron safeStorage) and
 * are reachable only through `window.epsilon.signedFetch(provider, url, init)`,
 * which signs the request in the main process. The renderer never sees a key.
 *
 * See docs/ADR-002-credentials-and-trust.md.
 */
export const NeuralConfig = {
  // Reasoning runs through a headless Claude Code session on the user's own
  // subscription. There is no API key in this path at all — see ADR-001.
  REASONING_RUNTIME: 'claude-code',
  DEFAULT_MODEL: 'opus',
  DEFAULT_EFFORT: 'xhigh',

  // Endpoints only. Keys for these are resolved in the main process.
  ASR_GATEWAY: 'https://integrate.api.nvidia.com/v1/audio/transcriptions',
  ASR_MODEL: 'nvidia/parakeet-ctc-1.1b-asr',
};
