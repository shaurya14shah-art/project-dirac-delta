import { eventBus } from '../utils/EventBus.js';
import { thoughtStream } from '../ai/ThoughtStream.js';

/**
 * The `/think` overlay — Epsilon's reasoning, live.
 *
 * Reads from ThoughtStream, which is already recording whether or not this is
 * open, so opening it mid-run shows the whole turn rather than starting from
 * now. It follows the tail while you are at the bottom and stops following the
 * moment you scroll up, because a log that yanks itself away mid-read is the
 * fastest way to make a log useless.
 */
const KIND_LABEL = {
  turn: 'TURN', you: 'YOU', thinking: 'THINKING', tool: 'TOOL', result: 'RESULT',
  'tool-error': 'FAILED', reply: 'EPSILON', error: 'ERROR', status: 'STATUS',
  usage: 'TOKENS', timing: 'TIME', model: 'MODEL', system: 'SYSTEM',
};

export class ThoughtStreamUI {
  constructor() {
    this.el = null;
    this.follow = true;
    this._build();
    eventBus.on('ui:toggle_thoughts', () => this.toggle());
    eventBus.on('epsilon:thought', (e) => { if (this.visible) this._append(e); });
    eventBus.on('epsilon:thoughts_cleared', () => { if (this.visible) this._renderAll(); });
  }

  get visible() { return this.el?.classList.contains('visible'); }

  _build() {
    const el = document.createElement('div');
    el.className = 'overlay-screen thought-overlay';
    el.id = 'thought-overlay';
    el.innerHTML = `
      <div class="thought-frame">
        <div class="thought-head">
          <span class="thought-title">Thought stream</span>
          <span class="thought-sub" data-sub></span>
          <span class="thought-spacer"></span>
          <button class="thought-btn" data-copy>Copy</button>
          <button class="thought-btn" data-clear>Clear</button>
          <button class="thought-btn" data-close>Close ✕</button>
        </div>
        <div class="thought-body" data-body></div>
        <div class="thought-foot">
          Everything Epsilon thought, tried and learned this session. Held in memory only —
          nothing is written to disk. <b>esc</b> closes.
        </div>
      </div>`;
    document.body.appendChild(el);
    this.el = el;
    this.body = el.querySelector('[data-body]');
    this.sub = el.querySelector('[data-sub]');

    el.querySelector('[data-close]').addEventListener('click', () => this.hide());
    el.querySelector('[data-clear]').addEventListener('click', () => thoughtStream.clear());
    el.querySelector('[data-copy]').addEventListener('click', async () => {
      const text = thoughtStream.toText();
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Clipboard can be refused; the main process can always write it.
        globalThis.macBridge?.clipboardWrite?.(text);
      }
      const b = el.querySelector('[data-copy]');
      b.textContent = 'Copied';
      setTimeout(() => { b.textContent = 'Copy'; }, 1200);
    });
    el.addEventListener('click', (e) => { if (e.target === el) this.hide(); });
    this.body.addEventListener('scroll', () => {
      const nearBottom = this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight < 40;
      this.follow = nearBottom;
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.visible) this.hide();
    });
  }

  toggle() { return this.visible ? this.hide() : this.show(); }

  show() {
    this._renderAll();
    // `.overlay-screen` is opacity:0 / pointer-events:none until `.visible`
    // joins it — display alone renders an invisible, unclickable panel.
    this.el.style.display = 'flex';
    requestAnimationFrame(() => this.el.classList.add('visible'));
  }

  hide() {
    this.el.classList.remove('visible');
    setTimeout(() => { if (!this.visible) this.el.style.display = 'none'; }, 200);
  }

  _renderAll() {
    this.body.replaceChildren();
    const all = thoughtStream.snapshot();
    for (const e of all) this._append(e, true);
    this.sub.textContent = all.length
      ? `${all.length} entries · ${thoughtStream.turn} turn${thoughtStream.turn === 1 ? '' : 's'}`
      : 'nothing recorded yet — ask Epsilon to do something';
    this.follow = true;
    this.body.scrollTop = this.body.scrollHeight;
  }

  _append(e, bulk = false) {
    const row = document.createElement('div');
    row.className = `thought-row kind-${e.kind}`;
    const time = new Date(e.at).toLocaleTimeString([], { hour12: false });
    row.innerHTML = `
      <span class="t-time"></span>
      <span class="t-kind"></span>
      <span class="t-text"></span>`;
    row.querySelector('.t-time').textContent = time;
    row.querySelector('.t-kind').textContent = KIND_LABEL[e.kind] || e.kind.toUpperCase();
    const textEl = row.querySelector('.t-text');
    textEl.textContent = e.text;

    // Arguments matter more than the label when something went wrong.
    if (e.meta?.input && Object.keys(e.meta.input).length) {
      const arg = document.createElement('span');
      arg.className = 't-args';
      arg.textContent = JSON.stringify(e.meta.input).slice(0, 300);
      textEl.appendChild(arg);
    }
    this.body.appendChild(row);
    if (!bulk) {
      this.sub.textContent = `${thoughtStream.entries.length} entries · ${thoughtStream.turn} turns`;
      if (this.follow) this.body.scrollTop = this.body.scrollHeight;
    }
  }
}
