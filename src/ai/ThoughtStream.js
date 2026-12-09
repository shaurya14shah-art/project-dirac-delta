import { eventBus } from '../utils/EventBus.js';

/**
 * ThoughtStream — everything Epsilon thought, tried and learned, kept.
 *
 * The transcript is deliberately terse: a tool chip and a spoken sentence. That
 * is right for conversation and useless for understanding *why* it did what it
 * did — which is exactly what you want when it misreads you, loops, or picks
 * the wrong tool.
 *
 * So this records the whole run: reasoning deltas, each tool with its
 * arguments, each result and error, status transitions, token usage. It costs
 * nothing — every one of these events is already on the bus for other reasons,
 * so this is a subscriber, not a second channel and not an extra model call.
 *
 * Held in memory only. A thought stream written to disk would be a keystroke
 * log of everything the machine was asked to do, and nobody asked for that.
 */
const LIMIT = 600;          // entries retained; a long run is a few hundred

export class ThoughtStream {
  constructor() {
    this.entries = [];
    this.turn = 0;
    this._wire();
  }

  _wire() {
    const add = (kind, text, meta) => this.push(kind, text, meta);

    eventBus.on('epsilon:agent_state', (status) => {
      if (status === 'thinking') {
        this.turn += 1;
        add('turn', `Turn ${this.turn} — started`);
      }
      add('status', String(status));
    });

    eventBus.on('epsilon:message', ({ text, sender }) => {
      const kind = String(sender || '');
      if (kind === 'user') return add('you', text);
      if (kind === 'assistant') return add('reply', text);
      if (kind.includes('error')) return add('error', text);
      // Tool chips arrive here too, but `epsilon:tool_start` carries the
      // arguments, so the chip would only be a worse duplicate.
      if (kind.includes('tool')) return;
      add('system', text);
    });

    eventBus.on('epsilon:reasoning', ({ text }) => add('thinking', text));

    eventBus.on('epsilon:tool_start', (evt) => add('tool', evt?.label || evt?.name || 'tool', {
      name: evt?.name,
      input: evt?.input ?? evt?.args,
    }));

    eventBus.on('epsilon:tool_result', (evt) => add(
      evt?.isError ? 'tool-error' : 'result',
      evt?.preview || (evt?.isError ? 'failed' : 'ok'),
      { name: evt?.name, durationMs: evt?.durationMs },
    ));

    eventBus.on('epsilon:neural_latency', (ms) => add('timing', `${Math.round(ms)} ms`));
    eventBus.on('epsilon:usage', (u) => add('usage',
      `${u?.input_tokens ?? u?.inputTokens ?? '?'} in / ${u?.output_tokens ?? u?.outputTokens ?? '?'} out`));
    eventBus.on('epsilon:model_update', (m) => add('model', `${m?.engine || ''} ${m?.model || ''}`.trim()));
  }

  push(kind, text, meta) {
    if (text === undefined || text === null || text === '') return;
    const entry = { kind, text: String(text), meta, at: Date.now(), turn: this.turn };
    // Reasoning arrives as deltas. Appending to the open thought keeps it one
    // paragraph instead of a hundred one-word lines.
    const last = this.entries[this.entries.length - 1];
    if (kind === 'thinking' && last?.kind === 'thinking' && entry.at - last.at < 4000) {
      last.text += (last.text.endsWith(' ') ? '' : ' ') + entry.text;
      last.at = entry.at;
    } else {
      this.entries.push(entry);
      if (this.entries.length > LIMIT) this.entries.splice(0, this.entries.length - LIMIT);
    }
    eventBus.emit('epsilon:thought', entry);
  }

  snapshot() { return this.entries.slice(); }
  clear() { this.entries = []; this.turn = 0; eventBus.emit('epsilon:thoughts_cleared'); }

  /** Plain text, for copying out of the overlay. */
  toText() {
    return this.entries.map((e) => {
      const t = new Date(e.at).toLocaleTimeString();
      const meta = e.meta?.input ? ` ${JSON.stringify(e.meta.input).slice(0, 200)}` : '';
      return `${t}  ${e.kind.padEnd(10)} ${e.text}${meta}`;
    }).join('\n');
  }
}

/** One per app: the bus is global, so a second would double every entry. */
export const thoughtStream = new ThoughtStream();
