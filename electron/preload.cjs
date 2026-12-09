const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('macBridge', {
  say: (text) => ipcRenderer.invoke('mac:say', text),
  getSystemInfo: () => ipcRenderer.invoke('mac:get-system-info'),
  openApp: (appName) => ipcRenderer.invoke('mac:open-app', appName),
  getAppList: () => ipcRenderer.invoke('mac:get-app-list'),
  readDirectory: (path) => ipcRenderer.invoke('mac:read-directory', path),
  searchFiles: (query) => ipcRenderer.invoke('mac:search-files', query),
  openFile: (path) => ipcRenderer.invoke('mac:open-file', path),
  runCommand: (cmd) => ipcRenderer.invoke('mac:run-command', cmd),
  getNetworkStats: () => ipcRenderer.invoke('mac:get-network-stats'),
  getLocalNetwork: () => ipcRenderer.invoke('mac:get-local-network'),
  getWindowContext: () => ipcRenderer.invoke('mac:get-window-context'),
  writeFile: (filePath, content) => ipcRenderer.invoke('mac:write-file', { filePath, content }),
  
  // v33.0: Full Operational Sovereignty
  webSearch: (query) => ipcRenderer.invoke('mac:web-search', query),
  typeText: (text) => ipcRenderer.invoke('mac:type-text', text),
  pressKey: (key, modifiers) => ipcRenderer.invoke('mac:press-key', { key, modifiers }),
  focusApp: (appName) => ipcRenderer.invoke('mac:focus-app', appName),
  closeApp: (appName) => ipcRenderer.invoke('mac:close-app', appName),
  getWindows: () => ipcRenderer.invoke('mac:get-windows'),
  clipboardRead: () => ipcRenderer.invoke('mac:clipboard-read'),
  clipboardWrite: (text) => ipcRenderer.invoke('mac:clipboard-write', text),
  transcribe: (audioBuffer, apiKey, model) => ipcRenderer.invoke('mac:transcribe', { audioBuffer, apiKey, model }),
  
  // v44.18: Artifact & Browser Sovereignty
  exportPdf: (htmlContent, fileName) => ipcRenderer.invoke('mac:export-pdf', { htmlContent, fileName }),
  // v46.6: the in-window browser overlay is gone. Pages open in the user's own
  // browser via the agent's `open_url` tool, so the renderer has nothing to drive.
  saveFileDialog: (defaultName, content) => ipcRenderer.invoke('mac:save-file-dialog', { defaultName, content }),
  
  // v44.19: OS Approval & Email Actions
  askApproval: (message) => ipcRenderer.invoke('mac:ask-approval', message),
  sendEmail: (params) => ipcRenderer.invoke('mac:send-email', params),
  
  // Window controls
  minimize: () => ipcRenderer.send('window:minimize'),
  close: () => ipcRenderer.send('window:close'),
  
  // Environment check
  isElectron: true
});

/**
 * v46: the Agent Epsilon runtime surface.
 *
 * Deliberately narrow. The renderer can start agents, talk to them, and read
 * health — it can never read a credential and never execute a tool directly.
 * Everything privileged happens in the main process behind the PolicyEngine.
 */
contextBridge.exposeInMainWorld('epsilon', {
  health: () => ipcRenderer.invoke('epsilon:health'),
  createAgent: (agentId, opts) => ipcRenderer.invoke('epsilon:createAgent', agentId, opts),
  destroyAgent: (agentId) => ipcRenderer.invoke('epsilon:destroyAgent', agentId),
  send: (agentId, text, opts) => ipcRenderer.invoke('epsilon:send', agentId, text, opts),
  interrupt: (agentId) => ipcRenderer.invoke('epsilon:interrupt', agentId),
  setPolicy: (mode) => ipcRenderer.invoke('epsilon:setPolicy', mode),
  triage: (text) => ipcRenderer.invoke('epsilon:triage', text),
  transcribe: (bytes, mimeType) => ipcRenderer.invoke('epsilon:transcribe', bytes, mimeType),
  sttStatus: () => ipcRenderer.invoke('epsilon:sttStatus'),
  engine: (enabled) => ipcRenderer.invoke('epsilon:engine', enabled),
  engines: () => ipcRenderer.invoke('epsilon:engines'),
  setEngine: (id, model) => ipcRenderer.invoke('epsilon:setEngine', id, model),
  contextGraph: () => ipcRenderer.invoke('epsilon:contextGraph'),

  // Wake word. Recognition is on-device and free; `wakePause` silences it
  // while Epsilon is recording or speaking.
  wakeStatus: () => ipcRenderer.invoke('epsilon:wakeStatus'),
  wake: (on) => ipcRenderer.invoke('epsilon:wake', on),
  wakePause: (paused) => ipcRenderer.invoke('epsilon:wakePause', paused),
  setHotkey: (accel) => ipcRenderer.invoke('epsilon:setHotkey', accel),
  summon: () => ipcRenderer.invoke('epsilon:summon'),

  // Conversations: history that outlives the window.
  convList: () => ipcRenderer.invoke('epsilon:convList'),
  convActive: () => ipcRenderer.invoke('epsilon:convActive'),
  convGet: (id) => ipcRenderer.invoke('epsilon:convGet', id),
  convNew: (title) => ipcRenderer.invoke('epsilon:convNew', title),
  convOpen: (id) => ipcRenderer.invoke('epsilon:convOpen', id),
  convAppend: (id, message) => ipcRenderer.invoke('epsilon:convAppend', id, message),
  convRename: (id, title) => ipcRenderer.invoke('epsilon:convRename', id, title),
  convDelete: (id) => ipcRenderer.invoke('epsilon:convDelete', id),

  // Skills. `list` is a disk read, so the "/" menu costs nothing to open.
  skills: () => ipcRenderer.invoke('epsilon:skills'),
  skillRead: (name) => ipcRenderer.invoke('epsilon:skillRead', name),
  skillWrite: (spec) => ipcRenderer.invoke('epsilon:skillWrite', spec),
  skillDelete: (name) => ipcRenderer.invoke('epsilon:skillDelete', name),
  clearContextGraph: () => ipcRenderer.invoke('epsilon:clearContextGraph'),
  geminiEnabled: (on) => ipcRenderer.invoke('epsilon:geminiEnabled', on),
  switchModel: (agentId, model, effort) => ipcRenderer.invoke('epsilon:switchModel', agentId, model, effort),

  // Credentials are write-only from here. `list` returns masked metadata.
  listCredentials: () => ipcRenderer.invoke('epsilon:listCredentials'),
  setCredential: (provider, key) => ipcRenderer.invoke('epsilon:setCredential', provider, key),
  removeCredential: (provider) => ipcRenderer.invoke('epsilon:removeCredential', provider),
  signedFetch: (provider, url, init) => ipcRenderer.invoke('epsilon:signedFetch', provider, url, init),

  /** Answer a main-process question (see AgentOrchestrator._askRenderer). */
  reply: (replyId, result, error) =>
    ipcRenderer.send('epsilon:rendererReply', { replyId, result, error }),

  /** Subscribe to the normalized agent event stream. Returns an unsubscribe fn. */
  onEvent: (handler) => {
    const listener = (_e, payload) => handler(payload);
    ipcRenderer.on('epsilon:event', listener);
    return () => ipcRenderer.removeListener('epsilon:event', listener);
  },
});
