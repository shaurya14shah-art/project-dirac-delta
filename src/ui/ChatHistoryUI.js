import { eventBus } from '../utils/EventBus.js';

/**
 * The `/chats` switcher — every conversation, still here.
 *
 * Opening a chat swaps both halves: the transcript on screen and the history
 * the engine is seeded with. Restoring only the visible one would show you a
 * conversation Epsilon cannot remember, which is worse than starting fresh
 * because it invites you to refer back to something it never sees.
 *
 * Reading the list is a disk read in the main process — no tokens, no model.
 */
export class ChatHistoryUI {
  constructor() {
    this.el = null;
    this._build();
    eventBus.on('ui:toggle_chats', () => this.toggle());
    eventBus.on('epsilon:conversation_changed', () => { if (this.visible) this.refresh(); });
  }

  get visible() { return this.el?.classList.contains('visible'); }

  _build() {
    const el = document.createElement('div');
    el.className = 'overlay-screen chats-overlay';
    el.id = 'chats-overlay';
    el.innerHTML = `
      <div class="chats-frame">
        <div class="chats-head">
          <span class="chats-title">Chats</span>
          <span class="chats-sub" data-sub></span>
          <span class="chats-spacer"></span>
          <button class="thought-btn" data-new>New chat</button>
          <button class="thought-btn" data-close>Close ✕</button>
        </div>
        <div class="chats-body" data-body></div>
        <div class="chats-foot">
          Kept on this Mac, never uploaded. Opening one restores it for you and for Epsilon.
          <b>esc</b> closes.
        </div>
      </div>`;
    document.body.appendChild(el);
    this.el = el;
    this.body = el.querySelector('[data-body]');
    this.sub = el.querySelector('[data-sub]');

    el.querySelector('[data-close]').addEventListener('click', () => this.hide());
    el.querySelector('[data-new]').addEventListener('click', () => this.newChat());
    el.addEventListener('click', (e) => { if (e.target === el) this.hide(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.visible) this.hide();
    });
  }

  toggle() { return this.visible ? this.hide() : this.show(); }

  async show() {
    await this.refresh();
    this.el.style.display = 'flex';
    requestAnimationFrame(() => this.el.classList.add('visible'));
  }

  hide() {
    this.el.classList.remove('visible');
    setTimeout(() => { if (!this.visible) this.el.style.display = 'none'; }, 200);
  }

  async refresh() {
    const r = await globalThis.epsilon?.convList?.().catch(() => null);
    const items = r?.items || [];
    this.body.replaceChildren();
    this.sub.textContent = items.length
      ? `${items.length} conversation${items.length === 1 ? '' : 's'}`
      : 'no history yet';

    for (const c of items) {
      const row = document.createElement('div');
      row.className = `chat-row${c.active ? ' active' : ''}`;
      row.innerHTML = `
        <span class="chat-title"></span>
        <span class="chat-meta"></span>
        <button class="chat-del" title="Delete">✕</button>`;
      row.querySelector('.chat-title').textContent = c.title || 'Untitled';
      row.querySelector('.chat-meta').textContent =
        `${c.count || 0} messages · ${new Date(c.updatedAt).toLocaleString()}`;
      row.addEventListener('click', (e) => {
        if (e.target.classList.contains('chat-del')) return;
        this.open(c.id);
      });
      row.querySelector('.chat-del').addEventListener('click', async (e) => {
        e.stopPropagation();
        await globalThis.epsilon.convDelete(c.id);
        this.refresh();
      });
      this.body.appendChild(row);
    }
  }

  async open(id) {
    const conv = await globalThis.epsilon.convOpen(id);
    if (!conv) return;
    this.hide();
    // The engine is seeded from the active conversation when a session starts,
    // so switching chats has to restart it — otherwise the model keeps talking
    // about the conversation you just left.
    eventBus.emit('epsilon:conversation_switch', conv);
  }

  async newChat() {
    const conv = await globalThis.epsilon.convNew();
    if (!conv) return;
    this.hide();
    eventBus.emit('epsilon:conversation_switch', conv);
  }
}
