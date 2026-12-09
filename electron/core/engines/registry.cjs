/**
 * Engine registry — every reasoning backend Epsilon can run on.
 *
 * `nvidia` is the default: the credential already works, tool calling is
 * verified, and it spends NVIDIA's free credits rather than the owner's Claude
 * subscription. `ollama` is the offline fallback and costs nothing at all.
 * `claude-code` remains available and is the most capable, but it consumes
 * Claude Pro quota, so it is opt-in.
 *
 * Model choices are not guesses — each was probed for real `tool_calls`
 * support before being listed. See docs/ADR-005-engine-choice.md.
 */

const ENGINES = {
  nvidia: {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    kind: 'openai',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    // All supplied NVIDIA keys see the same catalogue, so they are pooled and
    // rotated on 429 / 503 rather than being tied to particular models.
    credentialPool: ['nvidia', 'nvidia2', 'nvidia3', 'nvidia4', 'nvidia5'],
    credential: 'nvidia',
    model: 'nvidia/nemotron-3-super-120b-a12b',
    billing: 'NVIDIA free credits',
    maxTokens: 4096,
    requiresKey: true,
    // Each entry was probed for genuine structured tool_calls before listing.
    models: [
      {
        id: 'nvidia/nemotron-3-super-120b-a12b', aliases: ['nemotron super', 'super', 'nemotron 3 super', 'default'],
        label: 'Nemotron 3 Super 120B',
        note: 'Default. Measured on a real coding turn: 5.7s / 7.9s / 22.7s across three runs.',
        tools: true,
      },
      {
        id: 'nvidia/llama-3.3-nemotron-super-49b-v1.5', aliases: ['nemotron 49', 'super 49', 'lighter nemotron'],
        label: 'Nemotron Super 49B',
        note: 'Lighter, but slower in practice: 41s, timeout, 30s across three coding runs.',
        tools: true,
      },
      {
        id: 'meta/llama-3.3-70b-instruct', aliases: ['llama', 'llama 3', 'llama 70', 'meta llama'],
        label: 'Llama 3.3 70B',
        note: 'Timed out past 80s on every recent attempt. Not recommended.',
        tools: true,
      },
      {
        id: 'nvidia/nemotron-3-ultra-550b-a55b', aliases: ['nemotron ultra', 'ultra', 'biggest', 'deepest'],
        label: 'Nemotron 3 Ultra 550B',
        note: 'Deepest reasoning. Frequently at capacity (503) — the key pool retries.',
        tools: true,
        params: {
          // Shape taken from the owner-supplied snippet for this model.
          extra_body: { chat_template_kwargs: { enable_thinking: true }, reasoning_budget: 8192 },
          temperature: 1,
          top_p: 0.95,
        },
      },
      {
        id: 'z-ai/glm-5.2', aliases: ['glm', 'glm 5', 'zai', 'z ai'],
        label: 'GLM 5.2',
        note: 'Works, but measured 214s to first response — impractical for interactive use.',
        tools: true,
        params: { temperature: 1, top_p: 1, seed: 42 },
      },
    ],
  },

  ollama: {
    id: 'ollama',
    label: 'Ollama (local)',
    kind: 'openai',
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
    credential: null,
    // gemma4 emits proper structured tool_calls. qwen2.5-coder writes the call
    // as prose instead, so it is deliberately not the default despite being
    // the better coder.
    model: 'gemma4:latest',
    models: [
      { id: 'gemma4:latest', aliases: ['gemma', 'gemma 4'], label: 'Gemma 4', note: 'Emits proper tool calls. Default.', tools: true },
      { id: 'qwen2.5-coder:14b', aliases: ['qwen', 'coder', 'qwen coder'], label: 'Qwen2.5 Coder 14B',
        note: 'Better coder, but writes tool calls as prose instead of calling them.', tools: false },
    ],
    billing: 'free — runs on this Mac',
    maxTokens: 4096,
    requiresKey: false,
    local: true,
    // A local model's context is small, and 38 tool schemas consume most of
    // it — gemma4 was finishing with `length` before it could write an answer.
    // A focused set both fits and reduces tool-selection confusion.
    toolAllowlist: [
      'read_file', 'write_file', 'edit_file', 'list_dir', 'glob', 'grep', 'bash',
      'desktop_weather', 'desktop_open_app', 'desktop_download_file', 'desktop_screenshot',
      'desktop_clipboard_read', 'desktop_clipboard_write', 'desktop_notify',
      'desktop_open_url', 'desktop_browser_navigate', 'desktop_browser_read', 'desktop_speak',
    ],
  },

  gemini: {
    id: 'gemini',
    label: 'Gemini',
    // Google ships an OpenAI-compatible surface, so the same loop drives it.
    kind: 'openai',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    credential: 'gemini',
    model: 'gemini-3.5-flash-lite',
    models: [
      { id: 'gemini-3.5-flash-lite', aliases: ['gemini', 'flash lite', 'flash'], label: 'Gemini 3.5 Flash Lite', note: 'Free tier, quota-limited.', tools: true },
    ],
    billing: 'Google free tier (quota-limited)',
    maxTokens: 2048,
    requiresKey: true,
  },

  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    kind: 'claude-code',            // handled by ClaudeCodeSession, not the loop
    credential: null,
    model: 'opus',
    models: [
      { id: 'opus', aliases: ['opus', 'claude opus'], label: 'Claude Opus 5', note: 'Most capable. Spends your Claude Pro quota.', tools: true },
      { id: 'sonnet', aliases: ['sonnet', 'claude sonnet'], label: 'Claude Sonnet', note: 'Faster. Still spends Pro quota.', tools: true },
      { id: 'haiku', aliases: ['haiku', 'claude haiku'], label: 'Claude Haiku', note: 'Cheapest on quota.', tools: true },
    ],
    billing: 'YOUR CLAUDE PRO QUOTA',
    spendsUserQuota: true,
    requiresKey: false,
  },
};

const DEFAULT_ENGINE = 'nvidia';
/** Tried in order when the selected engine cannot start. */
const FALLBACK_ORDER = ['nvidia', 'ollama'];

/** Renderer-safe description of every engine. */
function describeEngines(vault, selected) {
  return Object.values(ENGINES).map((e) => ({
    id: e.id,
    label: e.label,
    model: e.model,
    models: e.models || [{ id: e.model, label: e.model, tools: true }],
    billing: e.billing,
    spendsUserQuota: Boolean(e.spendsUserQuota),
    local: Boolean(e.local),
    // "ready" means it could actually run right now, not merely that it exists.
    // `has`/`count` read metadata only — never decrypt here (see KeyVault.count).
    ready: !e.requiresKey
      || Boolean(vault && (e.credentialPool ? vault.count(e.credentialPool) : vault.has(e.credential))),
    keys: e.credentialPool && vault ? vault.count(e.credentialPool) : undefined,
    selected: e.id === selected,
  }));
}

module.exports = { ENGINES, DEFAULT_ENGINE, FALLBACK_ORDER, describeEngines };
