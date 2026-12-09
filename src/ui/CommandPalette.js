import { eventBus } from '../utils/EventBus.js';

/**
 * CommandPalette — the menu that opens when the input starts with "/".
 *
 * Entirely local: the list comes from CommandRegistry, which reads skills off
 * disk. Opening it, filtering it and arrowing through it never touches a model,
 * so discovery costs nothing.
 *
 * Keys are bound in the CAPTURE phase because the input already has a keydown
 * listener that submits on Enter. Capture lets the palette claim Enter, Tab and
 * the arrows while it is open, and stay completely out of the way when it is not.
 */
const MAX_ROWS = 8;

export class CommandPalette {
  /**
   * @param {object} o
   * @param {HTMLInputElement} o.input
   * @param {import('../ai/CommandRegistry.js').CommandRegistry} o.registry
   * @param {(text:string)=>void} o.onSubmit  called when a command is chosen and complete
   */
  constructor({ input, registry, onSubmit }) {
    // One palette per input, no matter how many times this runs. The HUD can
    // end up with more than one agent bound to the same box (each `/split`
    // adds one), and without this guard every extra agent stacked another
    // palette on top — duplicate rows, duplicate key handlers.
    if (input.dataset.hasPalette === '1') return;
    input.dataset.hasPalette = '1';

    this.input = input;
    this.registry = registry;
    this.onSubmit = onSubmit;
    this.open = false;
    this.index = 0;
    this.matches = [];

    this.el = document.createElement('div');
    this.el.className = 'cmd-palette';
    this.el.setAttribute('role', 'listbox');
    // `.console-input` is the forge terminal's row. Without it in this list the
    // palette fell back to <body> and rendered detached from the input it
    // belongs to — visible, but nowhere near the caret.
    (this.input.closest('.epsilon-command-bar, .chat-input-area, .console-input')
      || document.body).appendChild(this.el);

    this.input.addEventListener('input', () => this._sync());
    this.input.addEventListener('keydown', (e) => this._onKey(e), true);
    this.input.addEventListener('blur', () => setTimeout(() => this.close(), 120));
    this.el.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus
    eventBus.on('epsilon:commands_changed', () => { if (this.open) this._sync(); });
  }

  // ------------------------------------------------------------------- state

  _sync() {
    const v = this.input.value;
    // Only a leading slash opens it, and only while still on the first word —
    // once there are arguments the menu would be in the way.
    if (!v.startsWith('/') || /\s/.test(v)) return this.close();
    this.matches = this.registry.search(v.slice(1)).slice(0, MAX_ROWS);
    if (!this.matches.length) return this.close();
    this.index = 0;
    this.open = true;
    this._render();
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.el.classList.remove('visible');
  }

  _onKey(e) {
    if (!this.open) {
      // "/" on an empty box opens the menu straight away rather than waiting
      // for a second keystroke.
      if (e.key === '/' && this.input.value === '') setTimeout(() => this._sync(), 0);
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault(); e.stopPropagation();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        this.index = (this.index + d + this.matches.length) % this.matches.length;
        this._render();
        break;
      }
      case 'Tab':
      case 'Enter':
        e.preventDefault(); e.stopPropagation();
        this._choose(this.matches[this.index], e.key === 'Enter');
        break;
      case 'Escape':
        e.preventDefault(); e.stopPropagation();
        this.close();
        break;
      default:
        break;
    }
  }

  /**
   * Enter runs a command that needs nothing else, and otherwise completes it
   * and waits — submitting `/research` with no topic would just waste a turn.
   */
  _choose(cmd, submit) {
    if (!cmd) return;
    this.close();
    // Only wait when the command is genuinely useless without an argument.
    // Keying off the args label instead meant `/listen`, `/weather` and every
    // skill silently refused to run on Enter, because they all display one.
    const needsArgs = Boolean(cmd.needsArg);
    this.input.value = `/${cmd.name}${cmd.args ? ' ' : ''}`;
    if (submit && !needsArgs) {
      const text = this.input.value;
      this.input.value = '';
      this.onSubmit(text);
    } else {
      this.input.focus();
    }
  }

  // ------------------------------------------------------------------ render

  _render() {
    const rows = this.matches.map((c, i) => {
      const tag = c.kind === 'skill' ? `skill${c.source === 'user' ? '' : ' · built-in'}`
        : c.kind === 'prompt' ? 'request' : 'hud';
      return `<div class="cmd-row${i === this.index ? ' active' : ''}" data-i="${i}" role="option">
          <span class="cmd-name">/${c.name}</span>
          <span class="cmd-args">${c.args || ''}</span>
          <span class="cmd-summary">${escapeHtml(c.summary || '')}</span>
          <span class="cmd-kind cmd-kind-${c.kind}">${tag}</span>
        </div>`;
    }).join('');

    this.el.innerHTML = `${rows}<div class="cmd-hint">↑↓ move · ⏎ run · ⇥ complete · esc close</div>`;
    this.el.classList.add('visible');
    for (const row of this.el.querySelectorAll('.cmd-row')) {
      row.addEventListener('click', () => this._choose(this.matches[Number(row.dataset.i)], true));
    }
    this.el.querySelector('.cmd-row.active')?.scrollIntoView({ block: 'nearest' });
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
