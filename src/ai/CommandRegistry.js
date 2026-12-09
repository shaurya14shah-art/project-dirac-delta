import { eventBus } from '../utils/EventBus.js';

/**
 * CommandRegistry — every "/" command in one place.
 *
 * Previously the commands lived as an if-chain inside processCommand, which
 * meant nothing could enumerate them: no menu, no help, no way for the user to
 * discover that `/policy` existed. One table fixes all three, because the
 * palette, `/help` and the parser are now three readers of the same list.
 *
 * Two kinds:
 *   • ui     — handled here in the renderer. No model call, no tokens.
 *   • prompt — expands into a sentence and goes to the agent. These exist so
 *              common requests are one keystroke instead of a paragraph, and
 *              so the user can see what Epsilon is actually able to do.
 *
 * Skills are folded into the same namespace at lookup time, so `/research-topic`
 * works exactly like a built-in without being hard-coded anywhere.
 */
export class CommandRegistry {
  /** @param {{agent: object}} o  the AgentEpsilon instance commands act on */
  constructor({ agent }) {
    this.agent = agent;
    this.skills = [];
    this.commands = this._build();
    this.refreshSkills();

    // A skill saved mid-conversation should appear in the menu immediately.
    globalThis.epsilon?.onEvent?.((e) => {
      if (e?.type === 'skills_changed') this.refreshSkills();
    });
  }

  async refreshSkills() {
    try {
      const r = await globalThis.epsilon?.skills?.();
      this.skills = (r?.skills || []).map((s) => ({
        name: s.slug,
        args: '[details]',
        kind: 'skill',
        source: s.source,
        summary: s.description,
        // The agent reads the body itself; naming the skill is enough.
        prompt: (rest) => `Use the "${s.slug}" skill.${rest ? ` ${rest}` : ''}`,
      }));
      eventBus.emit('epsilon:commands_changed');
    } catch { /* skills are optional; the built-ins still work */ }
  }

  /** Built-ins and skills together, in menu order. */
  all() {
    return [...this.commands, ...this.skills];
  }

  find(name) {
    const n = String(name || '').replace(/^\//, '').toLowerCase();
    return this.all().find((c) => c.name === n || (c.aliases || []).includes(n)) || null;
  }

  /**
   * Rank by how someone actually types: exact first, then prefix, then
   * substring anywhere including the summary.
   */
  search(query) {
    const q = String(query || '').replace(/^\//, '').toLowerCase().trim();
    if (!q) return this.all();
    const score = (c) => {
      const n = c.name;
      if (n === q) return 0;
      if (n.startsWith(q)) return 1;
      if ((c.aliases || []).some((a) => a.startsWith(q))) return 2;
      if (n.includes(q)) return 3;
      if ((c.summary || '').toLowerCase().includes(q)) return 4;
      return 99;
    };
    return this.all()
      .map((c) => ({ c, s: score(c) }))
      .filter((x) => x.s < 99)
      .sort((a, b) => a.s - b.s || a.c.name.localeCompare(b.c.name))
      .map((x) => x.c);
  }

  /**
   * Execute a raw "/..." line.
   * @returns {boolean} true if it was a command; false means treat it as prose.
   */
  run(text) {
    const m = /^\/(\S+)\s*([\s\S]*)$/.exec(String(text).trim());
    if (!m) return false;
    const cmd = this.find(m[1]);
    const rest = m[2].trim();

    if (!cmd) {
      const near = this.search(m[1]).slice(0, 3).map((c) => `/${c.name}`);
      this.agent.addMessage(
        `No command "/${m[1]}".${near.length ? ` Did you mean ${near.join(', ')}?` : ''} Type / to see everything.`,
        'system error',
      );
      return true;
    }

    if (cmd.kind === 'ui') {
      cmd.run(this.agent, rest, this);
      return true;
    }
    // prompt / skill: hand it to the agent as an ordinary request.
    // `/loop` is the exception — it carries a per-turn mode, not just words.
    this.agent.dispatch(cmd.prompt(rest), cmd.name === 'loop' ? { persistent: true } : {});
    return true;
  }

  // ---------------------------------------------------------------- the table

  _build() {
    // `needsArg` is what the palette uses to decide whether Enter runs the
    // command or just completes it and waits. It cannot be inferred from the
    // args label: `/weather [place]` is perfectly useful with nothing after it,
    // while `/research` alone would burn a turn asking "research what?".
    const ui = (name, args, summary, run, aliases, needsArg = false) =>
      ({ name, args, summary, run, aliases, needsArg, kind: 'ui' });
    const ask = (name, args, summary, prompt, aliases, needsArg = false) =>
      ({ name, args, summary, prompt, aliases, needsArg, kind: 'prompt' });

    return [
      // ---- the HUD itself
      ui('help', '', 'List every command, skill and request',
        (a, _r, reg) => a.addMessage(reg.helpText(), 'system'), ['?', 'commands']),
      ui('diag', '', 'Open diagnostics — engine, model, keys, usage',
        () => eventBus.emit('ui:toggle_diagnostics'), ['diagnostics', 'status']),
      ui('think', '', "Show Epsilon's complete thought stream — reasoning, tools, results",
        () => eventBus.emit('ui:toggle_thoughts'), ['thoughts', 'thinking', 'stream', 'mind', 'why']),
      ui('mem', '', 'Open the memory graph of everything Epsilon has touched',
        () => eventBus.emit('ui:toggle_memory_core'), ['memory', 'graph']),
      ask('loop', '[task]', 'Run a task in persistent mode — keeps going until it is actually done',
        (r) => r, ['grind', 'persist', 'untildone'], true),
      ui('chats', '', 'Every past conversation — reopen one and carry on',
        () => eventBus.emit('ui:toggle_chats'), ['history', 'sessions', 'conversations']),
      ui('new', '', 'Start a fresh chat, keeping the current one in history',
        async (a) => {
          const conv = await globalThis.epsilon?.convNew?.();
          if (conv) eventBus.emit('epsilon:conversation_switch', conv);
        }, ['newchat']),
      ui('clear', '', 'Clear this conversation from the screen',
        (a) => a.clearHistory?.(), ['cls']),
      ui('stop', '', 'Interrupt whatever Epsilon is doing right now',
        (a) => { a.brain.interrupt(); a.speak('Stopping.'); }, ['cancel', 'halt']),
      ui('listen', '[on|off]', 'How to summon Epsilon — shortcut, menu bar, voice',
        async (a, rest) => {
          const status = await globalThis.epsilon?.wakeStatus?.();
          const core = status?.core;
          if (!rest) {
            // The shortcut leads, because it is the one that works with no
            // microphone, no permission prompt, no Dictation, and while the
            // window is closed. Voice is reported as the bonus it now is.
            const lines = [
              core?.hotkeysPretty?.length
                ? `Press **${core.hotkeysPretty.join('** or **')}** anywhere — even with the window closed — and Epsilon opens and starts listening.`
                : 'No global shortcut could be registered; another app holds all the candidates.',
              core?.tray ? 'Or click the Epsilon icon in the menu bar.' : null,
              'Closing the window no longer quits Epsilon — it keeps running in the menu bar so the shortcut still works. Quit from the menu-bar icon.',
            ].filter(Boolean);

            if (status?.state === 'blocked' || status?.ready === false) {
              lines.push(`Voice ("Hey Epsilon") is unavailable: ${status.detail
                || 'this Mac needs Dictation switched on for on-device speech.'} The shortcut works regardless.`);
            } else if (status?.state === 'listening' || status?.state === 'paused') {
              lines.push('Voice: say **"Hey Epsilon"** — recognised on this Mac by the same engine as '
                + 'macOS voice commands, so it needs no Dictation and costs no CPU.'
                + (status.lastHeard ? ` Last heard: "${status.lastHeard}".` : ''));
            } else {
              lines.push('Voice wake is off. /listen on to try it.');
            }
            return a.addMessage(lines.join('\n\n'), 'system');
          }
          const want = !/^(off|no|stop|false)$/i.test(rest.trim());
          const ok = await a.startVoiceActivation(want);
          return a.addMessage(ok
            ? (want ? 'Voice wake on. Say "Hey Epsilon".'
              : `Voice wake off.${core?.hotkeyPretty ? ` ${core.hotkeyPretty} still summons Epsilon.` : ''}`)
            : 'Could not change voice wake. The shortcut is unaffected.', ok ? 'system' : 'system error');
        }, ['voice', 'wake', 'hey', 'summon']),
      ui('hotkey', '[e.g. Alt+Space]', 'Show or change the global summon shortcut',
        async (a, rest) => {
          if (!rest) {
            const s2 = await globalThis.epsilon?.wakeStatus?.();
            const ks = s2?.core?.hotkeysPretty || [];
            return a.addMessage(ks.length
              ? `Summon shortcuts (all live, use whichever your keyboard likes): **${ks.join('**, **')}**.\n\n`
                + 'If one of them is swallowed by another app, the others still work. Add your own with /hotkey Control+Shift+J.'
              : 'No shortcut is registered — every candidate was already taken. Try /hotkey Control+Shift+J.', 'system');
          }
          const r = await globalThis.epsilon.setHotkey(rest.trim());
          return a.addMessage(r.ok ? `Summon shortcut is now ${rest.trim()}.`
            : `${r.error || 'Could not register that.'}${r.hotkey ? ` Still using ${r.hotkey}.` : ''}`,
          r.ok ? 'system' : 'system error');
        }, ['shortcut', 'key']),
      ui('split', '', 'Open a second terminal beside this one',
        (a) => { a.speak('Splitting workspace.'); eventBus.emit('ui:spawn_terminal'); }, ['new', 'window']),

      // ---- what runs the reasoning, and what it costs
      ui('engine', '[nvidia|ollama|gemini|claude]', 'Switch reasoning engine',
        (a, rest) => a.switchEngineByPhrase(`/engine ${rest}`)),
      ui('model', '[name]', 'Switch model within the current engine',
        (a, rest) => a.switchEngineByPhrase(`/model ${rest}`)),
      ui('policy', '[sovereign|guarded|readonly]', 'Change how much Epsilon may do unattended',
        (a, rest) => {
          const mode = (rest || 'sovereign').split(/\s+/)[0];
          a.brain.setPolicy(mode)
            .then((p) => { a.addMessage(`Operating mode: ${p.mode}. ${p.summary}`, 'assistant'); a.speak(`${p.mode} mode.`); })
            .catch((e) => a.addMessage(`Could not set policy: ${e.message}`, 'system error'));
        }),

      // ---- skills
      ui('skills', '', 'List saved skills and where they came from',
        async (a, _r, reg) => {
          await reg.refreshSkills();
          if (!reg.skills.length) return a.addMessage('No skills saved yet. Try /learn.', 'system');
          const lines = reg.skills.map((s) => `- **/${s.name}** — ${s.summary} [${s.source}]`);
          return a.addMessage(`${reg.skills.length} skills:\n${lines.join('\n')}`, 'system');
        }),
      ask('learn', '[what to remember]', 'Teach Epsilon a procedure and save it as a skill',
        (rest) => (rest
          ? `Save this as a skill using skill_create, then confirm: ${rest}`
          : 'Turn what we just did into a reusable skill with skill_create, then tell me what you saved.'),
        ['teach', 'remember']),
      ui('forget', '[skill]', 'Delete a saved skill',
        async (a, rest, reg) => {
          if (!rest) return a.addMessage('Which skill? Try /skills to see them.', 'system error');
          const r = await globalThis.epsilon.skillDelete(rest.trim());
          await reg.refreshSkills();
          return a.addMessage(r.ok
            ? (r.restored ? `Deleted your "${r.slug}". The built-in is back.` : `Deleted "${r.slug}".`)
            : r.error, r.ok ? 'system' : 'system error');
        }, undefined, true),

      // ---- the things people actually ask for, as one keystroke
      ask('brief', '', 'Time, weather, battery — the morning rundown',
        () => 'Use the "daily-brief" skill and give me the briefing.', ['morning', 'rundown']),
      ask('weather', '[place]', "Current conditions, spoken not dumped",
        (r) => `What is the weather${r ? ` in ${r}` : ''}? Say it in a sentence.`),
      ask('research', '[topic]', 'Look something up on the web and summarise it',
        (r) => `Use the "research-topic" skill to research: ${r}`, ['lookup', 'search'], true),
      ask('open', '[app or url]', 'Open an app, a file, or a page in your browser',
        (r) => `Open ${r}. If it is a URL use desktop_open_url so it opens in my own browser.`, undefined, true),
      ask('download', '[url]', 'Download a file to this Mac and reveal it',
        (r) => `Use the "fetch-file" skill to download ${r}.`, ['get', 'fetch'], true),
      ask('screen', '', 'Look at my screen and tell me what is there',
        () => 'Use the "read-my-screen" skill and tell me what you see.', ['screenshot', 'look']),
      ask('note', '[text]', 'Write something into today\'s notes',
        (r) => `Use the "take-note" skill to note: ${r}`, ['remember-this', 'jot'], true),
      ask('fix', '[file or description]', 'Find and fix a bug, and prove the fix works',
        (r) => `Use the "fix-code" skill: ${r}`, ['debug'], true),
      ask('build', '[what to build]', 'Scaffold a new project and open it',
        (r) => `Use the "scaffold-project" skill to build: ${r}`, ['scaffold', 'create'], true),
      ask('run', '[command]', 'Run a shell command and tell me what happened',
        (r) => `Run this and tell me what happened, do not just open a terminal: ${r}`, ['sh', 'bash'], true),
    ];
  }

  /**
   * Text for `/help`. Column alignment is deliberately avoided: the transcript
   * renders as HTML, where runs of spaces collapse, so padded columns would
   * come out ragged. Separators survive that.
   */
  helpText() {
    const line = (c) => `- **/${c.name}**${c.args ? ` ${c.args}` : ''} — ${c.summary}`;
    // Real markdown list items, and a blank line before each heading: this
    // survives both the markdown renderer and the plain `\n`→`<br>` fallback,
    // where a heading and its first item otherwise ran together.
    const group = (title, items) => (items.length
      ? `\n**${title}**\n\n${items.map(line).join('\n')}\n`
      : '');
    return [
      'Type / in the box to search all of this without reading it.',
      group('HUD', this.commands.filter((c) => c.kind === 'ui' && !['engine', 'model', 'policy', 'skills', 'forget'].includes(c.name))),
      group('ENGINE', this.commands.filter((c) => ['engine', 'model', 'policy'].includes(c.name))),
      group('SKILLS', [...this.commands.filter((c) => ['skills', 'learn', 'forget'].includes(c.name)), ...this.skills]),
      group('REQUESTS', this.commands.filter((c) => c.kind === 'prompt' && c.name !== 'learn')),
      '\nAnything that is not a / command is just spoken to Epsilon normally.',
    ].filter(Boolean).join('\n');
  }
}
