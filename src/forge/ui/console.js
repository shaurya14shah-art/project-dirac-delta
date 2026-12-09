/* ───────────────────────────────────────────────────────────────
   The command console — a 3D panel docked at the bottom of the
   projection volume, tilted back like a workbench surface.
   ─────────────────────────────────────────────────────────────── */

import { createAgent, probeStatus } from '../ai/agent.js';
import { parseIntent, summariseResult } from '../ai/localIntent.js';
import { eventBus } from '../../utils/EventBus.js';

const GREETING_ONLINE = (model) =>
  `Design agent online — ${model}. The thrust chamber is live: ask for changes, analysis, or a section view and I'll drive the display.`;

const GREETING_LOCAL =
  'No API key loaded, so the local intent engine has the controls. Everything still works — type `help` for the command set. Drop ANTHROPIC_API_KEY into .env and restart to hand over to Claude.';

export function createConsole({ hud, store, app, toolbox }) {
  /**
   * This is Epsilon's terminal, not a second assistant.
   *
   * The panel keeps the forge's chrome, but the ids below are the ones
   * AgentEpsilon binds to (`dirac-chat-input`, `dirac-btn-mic`), so attaching
   * it hands over the whole terminal: slash commands, the "/" palette, skills,
   * push-to-talk, and the same conversation running in Epsilon mode. Anything
   * less would be a chat box that merely looked like Epsilon.
   */
  const panel = hud.panel('console', {
    anchor: 'bottom',
    title: 'Epsilon',
    tag: 'STANDBY',
    size: 'wide',
  });

  panel.body.innerHTML = `
    <div class="console-log" data-role="log"></div>
    <div class="console-input">
      <span class="caret">›</span>
      <span class="console-focus" data-role="focus" hidden></span>
      <input type="text" id="dirac-chat-input" autocomplete="off" spellcheck="false"
             placeholder="Ask Epsilon, or type / for commands" />
      <button class="mic-btn" id="dirac-btn-mic" title="Hold to speak" aria-label="Speak">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round">
          <path d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z"/>
          <path d="M19 10v2a7 7 0 01-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/>
        </svg>
      </button>
    </div>
  `;

  const logEl = panel.body.querySelector('[data-role="log"]');
  const input = panel.body.querySelector('input');
  const focusChip = panel.body.querySelector('[data-role="focus"]');
  const badge = document.getElementById('rail-ai');

  const PLACEHOLDER = 'Ask Epsilon, or type / for commands';

  /**
   * Show what "this" currently means. Without the chip, the fact that you can
   * point at a component and then talk about it is invisible — and a pronoun
   * you can't see the referent of is worse than no pronoun at all.
   */
  function setFocus(label) {
    focusChip.hidden = !label;
    focusChip.textContent = label ?? '';
    input.placeholder = label ? `Ask about ${label}, or say "make this…"` : PLACEHOLDER;
  }

  store.on('ui', ({ key, value }) => {
    if (key !== 'selected') return;
    setFocus(value ? app.partLabel(value) : null);
  });

  let busyLine = null;
  let agent = null;
  let ready = false;

  function line(kind, html, who = '') {
    const el = document.createElement('div');
    el.className = `line ${kind}`;
    el.innerHTML = `<span class="who">${who}</span><span class="msg">${html}</span>`;
    logEl.appendChild(el);
    logEl.scrollTop = logEl.scrollHeight;
    return el;
  }

  const log = {
    user: (t) => line('user', escapeHtml(t), 'you'),
    agent: (t) => line('agent', escapeHtml(t).replace(/\n/g, '<br>'), 'agent'),
    tool: (name, summary) => line('tool', `<span class="op">${name}</span> ${escapeHtml(summary)}`),
    sys: (t) => line('sys', escapeHtml(t).replace(/\n/g, '<br>')),
    err: (t) => line('err', escapeHtml(t), 'error'),
  };

  function setBusy(on) {
    input.disabled = on;
    if (on) {
      busyLine = line('agent', '<span class="thinking"><i></i><i></i><i></i></span>', 'agent');
    } else {
      busyLine?.remove();
      busyLine = null;
      input.focus();
    }
  }

  function setBadge(state, text) {
    if (!badge) return;
    badge.className = `badge ${state}`;
    badge.textContent = text;
  }

  /**
   * Spend is invisible otherwise: you find out you are rate limited by being
   * refused. The badge carries the remaining hourly budget so the ceiling is
   * something you can see coming.
   */
  let limits = null;
  function showUsage(usage) {
    if (!usage || !badge) return;
    const { used, cap } = usage.hour;
    const left = Math.max(0, cap - used);
    // The rail badge used to advertise an hourly spend budget. Epsilon does not
    // have one — that number was invented by the shim — so it reports the
    // engine instead, which is the fact that actually matters here.
    badge.textContent = `epsilon · ${limits?.model ?? 'engine'}`;
    badge.className = 'badge online';
    badge.title = 'Epsilon is driving this workbench. Switch engines with /engine.';
  }

  /* ── Local execution path ────────────────────────────────── */
  async function runLocal(text) {
    const { reply, calls } = parseIntent(text, { store, app });
    for (const call of calls) {
      const result = await toolbox.execute(call.name, call.input);
      log.tool(call.name, summariseResult(call.name, call.input, result));
    }
    if (reply) log.sys(reply);
  }

  /* ── Submit ──────────────────────────────────────────────── */
  function submit() {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    log.user(text);

    // Straight into Epsilon's own command path. That is what makes this a
    // terminal rather than a chat box: `/help`, `/skills`, `/diag`, `/mem`,
    // every saved skill and every engine switch behave here exactly as they do
    // in Epsilon mode, because it is the same function handling them.
    const epsilon = globalThis.epsilonAI;
    if (epsilon?.processCommand) return epsilon.processCommand(text);

    // Only if Epsilon never came up: the forge's local intent engine still
    // drives the model, so the workbench is never inert.
    if (ready && agent) agent.send(text);
    else runLocal(text);
  }

  input.addEventListener('keydown', (e) => {
    // The palette owns the arrows, Tab and Escape while it is open, and the
    // workbench's own single-key shortcuts (X, C, H, space) must not fire
    // while someone is typing a sentence into this box.
    e.stopPropagation();
    if (e.key === 'Enter' && !document.querySelector('.cmd-palette.visible')) submit();
    if (e.key === 'Escape') input.blur();
  });
  input.addEventListener('keyup', (e) => e.stopPropagation());

  /* ── Epsilon's transcript, mirrored here ──────────────────── */
  //
  // The conversation is one conversation. Anything Epsilon says — in this
  // panel, in Epsilon mode, or through the wake word — shows up in both
  // places, so switching workspace does not lose the thread.
  let lastMirrored = '';
  eventBus.on('epsilon:message', ({ text, sender }) => {
    if (!text) return;
    const kind = String(sender || '');
    if (kind === 'user') return;                       // already echoed on submit

    // Epsilon adds every spoken reply to the transcript twice — once as the
    // assistant line, and again as a `system` line from speak() — so the same
    // sentence arrived here two times in a row. Mirroring both printed the
    // answer twice.
    if (text === lastMirrored) return;
    lastMirrored = text;

    if (kind.includes('tool-chip')) return log.tool(text.replace(/^\[|\]$/g, ''), '');
    if (kind.includes('error')) return log.err(text);
    if (kind === 'assistant') return log.agent(text);
    log.sys(text);
  });

  /* ── Boot: figure out which brain we have ─────────────────── */
  (async () => {
    const status = await probeStatus();
    ready = Boolean(status.ready);

    if (ready) {
      agent = createAgent({
        toolbox,
        onText: (t) => log.agent(t),
        onTool: (name, inputArgs, result) => log.tool(name, summariseResult(name, inputArgs, result)),
        onError: (m) => log.err(m),
        onBusy: setBusy,
        onUsage: showUsage,
      });
      limits = { model: status.model, ...status.limits };
      hud.setTag('console', status.model?.toUpperCase() ?? 'ONLINE');
      setBadge('online', status.model);
      showUsage(status.usage);
      // No invented budget and no .env: Epsilon's engines are free or prepaid,
      // and the old line quoted limits that do not exist in this build.
      log.sys(
        `Epsilon online — ${status.model}. It has the workbench and the whole Mac: `
        + 'ask for design changes, analysis or a section view, or type / for commands.'
      );
    } else {
      hud.setTag('console', 'LOCAL');
      setBadge('offline', 'Local engine');
      log.sys(GREETING_LOCAL);
    }
  })();

  return {
    log,
    focus: () => input.focus(),
    isFocused: () => document.activeElement === input,
    get ready() { return ready; },
    resetConversation: () => agent?.reset(),
  };
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
