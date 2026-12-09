/**
 * EpsilonBridge — the callback channel from the MCP server back into Electron.
 *
 * Most desktop tools (AppleScript, clipboard, shell) run entirely inside the
 * MCP server process. A few genuinely need live Electron objects: the browser
 * HUD is a WebContentsView, the 3D workspace lives in the renderer, and TTS is
 * routed through the voice pipeline. Those tools call back here over a unix
 * domain socket scoped to this app instance.
 *
 * The socket is created 0600 in the per-user temp dir and its path is handed to
 * the MCP child through an env var, so nothing else on the machine can address
 * it by guessing.
 */
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

class EpsilonBridge {
  constructor() {
    this.socketPath = path.join(
      os.tmpdir(),
      `epsilon-bridge-${process.pid}-${crypto.randomBytes(4).toString('hex')}.sock`,
    );
    /** @type {Map<string, (params:object, ctx:object)=>Promise<any>>} */
    this.handlers = new Map();
    this.server = null;
  }

  /** Register a callback the MCP server may invoke by name. */
  handle(action, fn) {
    this.handlers.set(action, fn);
    return this;
  }

  start() {
    try { fs.unlinkSync(this.socketPath); } catch { /* not there */ }

    this.server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      let buffer = '';
      socket.on('data', async (chunk) => {
        buffer += chunk;
        let nl;
        while ((nl = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (!line.trim()) continue;
          let req;
          try {
            req = JSON.parse(line);
          } catch {
            continue;
          }
          const reply = (payload) => {
            try { socket.write(`${JSON.stringify({ id: req.id, ...payload })}\n`); } catch { /* peer gone */ }
          };
          const fn = this.handlers.get(req.action);
          if (!fn) {
            reply({ ok: false, error: `Unknown bridge action: ${req.action}` });
            continue;
          }
          try {
            const result = await fn(req.params || {}, { agentId: req.agentId });
            reply({ ok: true, result: result === undefined ? null : result });
          } catch (e) {
            reply({ ok: false, error: e && e.message ? e.message : String(e) });
          }
        }
      });
      socket.on('error', () => { /* peer disconnects are routine */ });
    });

    this.server.listen(this.socketPath, () => {
      try { fs.chmodSync(this.socketPath, 0o600); } catch { /* best effort */ }
      console.log(`[EpsilonBridge] listening on ${this.socketPath}`);
    });
    this.server.on('error', (e) => console.error('[EpsilonBridge] error:', e.message));
    return this;
  }

  stop() {
    try { this.server?.close(); } catch { /* already closed */ }
    try { fs.unlinkSync(this.socketPath); } catch { /* already gone */ }
  }
}

module.exports = { EpsilonBridge };
