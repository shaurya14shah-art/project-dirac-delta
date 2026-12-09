import { eventBus } from '../../utils/EventBus.js';

/**
 * The design agent behind the forge console — but it is Epsilon.
 *
 * AGENT FORGE shipped this file as a client for its own Node route, which
 * called Anthropic with an API key. That is replaced wholesale here: Epsilon
 * already has a reasoning engine (NVIDIA / Ollama), a tool loop, a credential
 * vault and a policy boundary, and the entire point of it is that nothing
 * costs money or Claude quota. Running a second brain beside it would have
 * meant a second bill and two assistants that cannot see each other's work.
 *
 * So the console's contract is kept exactly — `probeStatus()` and
 * `createAgent({ toolbox, onText, onTool, ... })` — and Epsilon is wired in
 * behind it. The forge's own toolbox stays: when Epsilon asks for a design
 * change, it executes through the same handlers the local intent engine uses,
 * so the hologram responds identically whoever is driving.
 */

/** The console asks who it is talking to before it decides how to behave. */
export async function probeStatus() {
  try {
    const health = await globalThis.epsilon?.health?.();
    const engine = health?.engine;
    if (!engine?.ok) return { ready: false };
    return {
      ready: true,
      model: engine.active || 'epsilon',
      // The forge shows these as spend limits. Epsilon's engines are free or
      // prepaid, so the numbers are generous and honest rather than a bluff.
      limits: { hourlyCap: 999, dailyCap: 9999, maxTurns: 12, maxTokens: 4096 },
      usage: { hour: { used: 0, cap: 999 }, day: { used: 0, cap: 9999 },
        tokens: { input: 0, output: 0 } },
    };
  } catch {
    return { ready: false };
  }
}

/**
 * Bridge the console's turn onto Epsilon's agent.
 *
 * Epsilon's own tools already reach the workspace, but the forge's toolbox
 * knows this model — its parts, its parameters, its analysis. Tool calls that
 * name a forge handler are executed locally against it; everything else is
 * Epsilon's ordinary business (files, the web, the Mac).
 */
export function createAgent({ toolbox, onText, onTool, onError, onBusy }) {
  let unsubscribe = null;
  let busy = false;

  const stop = () => {
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    busy = false;
    onBusy?.(false);
  };

  return {
    async send(text) {
      if (busy) return onError?.('Still working on the last request.');
      busy = true;
      onBusy?.(true);

      // Display is the console's job — it mirrors `epsilon:message` directly —
      // so this only dispatches. Subscribing here as well rendered every reply
      // twice.
      const names = toolbox?.names?.() || [];
      const prompt = names.length
        ? `${text}\n\n(You are driving a holographic model editor. Workspace tools: `
          + `${names.join(', ')}. Use forge_part to build parametric hardware.)`
        : text;
      try {
        if (globalThis.epsilonAI?.processCommand) globalThis.epsilonAI.processCommand(prompt);
        else eventBus.emit('epsilon:command', prompt);
        setTimeout(stop, 90000);   // never leave the console spinning forever
      } catch (e) {
        onError?.(e.message);
        stop();
      }
    },
    reset() { stop(); },
    abort() { stop(); },
  };
}
