import { eventBus } from '../utils/EventBus.js';

/**
 * EpsilonBrain — the renderer's handle on one agent.
 *
 * Holds no credentials and runs no reasoning. It sends turns over IPC to the
 * headless Claude Code session in the main process, and translates the event
 * stream coming back into the events the HUD already speaks.
 *
 * It also executes the handful of tools the agent can call that only the
 * renderer can perform: speaking, mutating the 3D workspace, and painting the
 * canvas. Those arrive as forwarded events rather than direct calls, because
 * the main process is the only thing the MCP server can reach.
 */
export class EpsilonBrain {
  /**
   * @param {string} agentId Stable id; the HUD terminal id works well.
   */
  constructor(agentId = 'primary') {
    this.agentId = agentId;
    this.available = Boolean(globalThis.epsilon);
    this.status = 'offline';
    this.health = null;
    this.tools = [];
    this.currentTurn = null;
    this._unsubscribe = null;

    /** Called with each text delta so the HUD can type as the agent speaks. */
    this.onDelta = null;
    /** Called once per turn with the complete utterance. */
    this.onTurn = null;
    /** Called for tool chips: ({phase:'start'|'result', ...}). */
    this.onTool = null;
    /** Called with reasoning summary text. */
    this.onThinking = null;
    /** Called with ({code, message, remedy}). */
    this.onError = null;
    /** Called with a status string. */
    this.onStatus = null;
  }

  async boot({ model = 'opus', effort = 'xhigh', resume = true } = {}) {
    if (!this.available) {
      const message = 'Agent Epsilon needs the desktop shell. Launch the app rather than the browser build.';
      this.onError?.({ code: 'NO_BRIDGE', message });
      return { ok: false, message };
    }

    this._unsubscribe = globalThis.epsilon.onEvent((evt) => {
      // Tools that forward to the renderer (speak, scene_add, workspace_mode,
      // canvas_render) address the agent as "primary" whenever the bridge call
      // arrives without an agent id — which is most of the time. Filtering
      // those out meant the agent could call them, see a success, and nothing
      // whatsoever would happen on screen. The primary terminal answers to
      // that name as well as its own.
      const mine = evt.agentId === this.agentId
        || (evt.agentId === 'primary' && this.agentId === 'terminal-0');
      if (!mine) return;
      this._dispatch(evt.type, evt.payload || {});
    });

    this.health = await globalThis.epsilon.health();
    if (!this.health?.engine?.ok) {
      const e = this.health?.engine || {};
      this.onError?.({
        code: e.code || 'PREFLIGHT',
        message: e.message || 'The reasoning engine is unavailable.',
        remedy: e.remedy,
      });
      return { ok: false, message: e.message };
    }

    const res = await globalThis.epsilon.createAgent(this.agentId, { model, effort, resume });
    eventBus.emit('epsilon:health', this.health);
    return res;
  }

  dispose() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    globalThis.epsilon?.destroyAgent(this.agentId);
  }

  /** Send a turn. Resolves when the agent finishes the whole task, not the first token. */
  send(text, opts = {}) {
    if (!this.available) {
      this.onError?.({ code: 'NO_BRIDGE', message: 'No desktop bridge.' });
      return Promise.resolve(null);
    }
    // A turn can run for minutes across many tool calls — that is the point.
    // Callers stream via onDelta/onTool and await this only if they need the end.
    const settled = new Promise((resolve) => { this._resolveTurn = resolve; });
    this.currentTurn = { text: '', startedAt: Date.now(), tools: [] };
    globalThis.epsilon.send(this.agentId, text, opts);
    return settled;
  }

  interrupt() {
    globalThis.epsilon?.interrupt(this.agentId);
  }

  setPolicy(mode) {
    return globalThis.epsilon?.setPolicy(mode);
  }

  /**
   * Swap the model behind this agent. The session relaunches — conversation
   * history is preserved by resuming the same Claude Code session.
   */
  switchModel(model, effort) {
    return globalThis.epsilon?.switchModel(this.agentId, model, effort);
  }

  // ------------------------------------------------------------- event routing

  _dispatch(type, payload) {
    switch (type) {
      case 'status':
        this.status = payload;
        this.onStatus?.(payload);
        eventBus.emit('epsilon:agent_status', { agentId: this.agentId, status: payload });
        if (payload === 'thinking') eventBus.emit('epsilon:thinking_start');
        if (payload === 'ready') eventBus.emit('epsilon:thinking_stop');
        return;

      case 'ready':
        this.tools = payload.tools || [];
        console.log(`[Epsilon:${this.agentId}] online — ${this.tools.length} tools, session ${payload.sessionId}`);
        eventBus.emit('epsilon:model_update', {
          active: payload.model,
          // The engine reports itself; assuming claude-code mislabelled every
          // NVIDIA and Ollama run in the HUD.
          protocol: payload.engine || 'claude-code',
          billing: 'Claude Pro quota',
          tools: this.tools.length,
          sessionId: payload.sessionId,
        });
        return;

      case 'text_delta':
        if (this.currentTurn) this.currentTurn.text += payload.text;
        this.onDelta?.(payload.text);
        return;

      case 'thinking_delta':
        this.onThinking?.(payload.text);
        eventBus.emit('epsilon:reasoning', { text: payload.text });
        return;

      case 'tool_start':
        this.currentTurn?.tools.push(payload);
        this.onTool?.({ phase: 'start', ...payload });
        eventBus.emit('epsilon:tool_start', payload);
        return;

      case 'tool_result':
        this.onTool?.({ phase: 'result', ...payload });
        eventBus.emit('epsilon:tool_result', payload);
        return;

      case 'turn_end': {
        const turn = { ...payload, tools: this.currentTurn?.tools || [] };
        this.currentTurn = null;
        eventBus.emit('epsilon:neural_latency', payload.durationMs || 0);
        this.onTurn?.(turn);
        this._resolveTurn?.(turn);
        this._resolveTurn = null;
        return;
      }

      case 'error':
        this.onError?.(payload);
        eventBus.emit('epsilon:thinking_stop');
        return;

      case 'interrupted':
        this.currentTurn = null;
        this._resolveTurn?.({ ok: false, reason: 'interrupted', text: '' });
        this._resolveTurn = null;
        return;

      // ---- tools the agent invoked that only the renderer can carry out.
      case 'speak':
        eventBus.emit('epsilon:speak', payload.text);
        return;
      case 'scene_add':
        eventBus.emit('scene:add_component', {
          type: payload.component,
          params: { position: payload.position, scale: payload.scale },
        });
        return;
      // The forge answers back, so these two carry a replyId. Anything that
      // reports measurements has to reach the SceneManager directly rather
      // than fire an event into the void.
      case 'scene_forge':
      case 'scene_forge_forms':
        eventBus.emit('scene:forge_request', { type, payload });
        return;
      case 'turn_start':
        // `/loop` turns colour the HUD differently from an ordinary one.
        eventBus.emit('epsilon:turn_start', payload);
        return;
      case 'scene_transform':
        eventBus.emit('scene:transform_selected', { params: payload });
        return;
      case 'scene_delete':
        eventBus.emit('scene:delete_selected');
        return;
      case 'workspace_mode':
        eventBus.emit(payload.mode === 'dirac' ? 'mode:switch_dirac' : 'mode:switch_epsilon');
        return;
      case 'canvas_render':
        eventBus.emit('epsilon:artifact', payload);
        return;

      case 'usage':
        eventBus.emit('epsilon:usage', payload);
        return;

      default:
        return;
    }
  }
}
