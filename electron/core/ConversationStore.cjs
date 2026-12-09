/**
 * ConversationStore — chats that survive quitting.
 *
 * Until now the transcript lived in the DOM and the engine's messages lived in
 * a session object, so closing the window threw both away. You could not scroll
 * back to what Epsilon told you yesterday, and Epsilon could not remember it
 * either — which made every launch a stranger.
 *
 * One JSON file per conversation under `userData/conversations`, plus an index
 * so the switcher can list titles without reading every file. Files rather than
 * a database because a conversation is a document: you can read it, copy it,
 * back it up, and delete one without a migration.
 *
 * Everything stays on this Mac. Nothing here is uploaded, and the store is
 * written 0600 for the same reason the key vault is — a transcript of what you
 * asked your computer to do is not public.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const INDEX = 'index.json';
const MAX_MESSAGES = 2000;      // per conversation, trimmed from the front

class ConversationStore {
  /** @param {string} stateDir  app userData */
  constructor(stateDir) {
    this.dir = path.join(stateDir, 'conversations');
    try { fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); } catch { /* non-fatal */ }
    this.indexPath = path.join(this.dir, INDEX);
    this.index = this._loadIndex();
  }

  _loadIndex() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      return { activeId: raw.activeId || null, items: Array.isArray(raw.items) ? raw.items : [] };
    } catch {
      return { activeId: null, items: [] };
    }
  }

  _saveIndex() {
    try {
      fs.writeFileSync(this.indexPath, JSON.stringify(this.index, null, 2), { mode: 0o600 });
    } catch (e) {
      console.error('[Conversations] index write failed:', e.message);
    }
  }

  _file(id) { return path.join(this.dir, `${id}.json`); }

  /** Newest first — that is the order a switcher wants. */
  list() {
    return this.index.items
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((i) => ({ ...i, active: i.id === this.index.activeId }));
  }

  create(title = null) {
    const id = `c${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const now = Date.now();
    const conv = { id, title: title || 'New chat', createdAt: now, updatedAt: now, messages: [] };
    try {
      fs.writeFileSync(this._file(id), JSON.stringify(conv), { mode: 0o600 });
    } catch (e) {
      console.error('[Conversations] create failed:', e.message);
    }
    this.index.items.push({ id, title: conv.title, createdAt: now, updatedAt: now, count: 0 });
    this.index.activeId = id;
    this._saveIndex();
    return conv;
  }

  get(id) {
    try { return JSON.parse(fs.readFileSync(this._file(id), 'utf8')); }
    catch { return null; }
  }

  /** The conversation to reopen on launch, creating one if there is none. */
  active() {
    const id = this.index.activeId;
    return (id && this.get(id)) || this.create();
  }

  setActive(id) {
    if (!this.index.items.some((i) => i.id === id)) return null;
    this.index.activeId = id;
    this._saveIndex();
    return this.get(id);
  }

  /**
   * Append one line. Called on every message, so it must stay cheap and must
   * never throw into the render path.
   */
  append(id, message) {
    const conv = this.get(id);
    if (!conv) return null;
    conv.messages.push({
      role: message.role || 'system',
      text: String(message.text || ''),
      at: message.at || Date.now(),
    });
    if (conv.messages.length > MAX_MESSAGES) {
      conv.messages.splice(0, conv.messages.length - MAX_MESSAGES);
    }
    conv.updatedAt = Date.now();

    // First thing the user said becomes the title — a list of "New chat" is
    // no more useful than no list.
    if ((!conv.title || conv.title === 'New chat') && message.role === 'user') {
      conv.title = String(message.text || '').replace(/\s+/g, ' ').slice(0, 60) || 'New chat';
    }

    try { fs.writeFileSync(this._file(id), JSON.stringify(conv), { mode: 0o600 }); }
    catch (e) { console.error('[Conversations] append failed:', e.message); return null; }

    const item = this.index.items.find((i) => i.id === id);
    if (item) {
      item.updatedAt = conv.updatedAt;
      item.title = conv.title;
      item.count = conv.messages.length;
      this._saveIndex();
    }
    return { id, count: conv.messages.length, title: conv.title };
  }

  rename(id, title) {
    const conv = this.get(id);
    if (!conv) return null;
    conv.title = String(title || '').slice(0, 80) || conv.title;
    try { fs.writeFileSync(this._file(id), JSON.stringify(conv), { mode: 0o600 }); } catch { /* keep index */ }
    const item = this.index.items.find((i) => i.id === id);
    if (item) { item.title = conv.title; this._saveIndex(); }
    return { id, title: conv.title };
  }

  remove(id) {
    this.index.items = this.index.items.filter((i) => i.id !== id);
    if (this.index.activeId === id) this.index.activeId = this.index.items[0]?.id || null;
    this._saveIndex();
    try { fs.rmSync(this._file(id), { force: true }); } catch { /* already gone */ }
    return { id, activeId: this.index.activeId };
  }

  /**
   * The tail of a conversation, shaped for an engine's message list.
   *
   * Only user and assistant lines: tool chips and status noise would eat the
   * context window without telling the model anything it cannot re-derive.
   */
  historyFor(id, maxTurns = 12) {
    const conv = this.get(id);
    if (!conv) return [];
    return conv.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-maxTurns * 2)
      .map((m) => ({ role: m.role, content: m.text }));
  }
}

module.exports = { ConversationStore };
