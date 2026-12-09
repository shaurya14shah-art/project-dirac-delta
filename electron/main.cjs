const { app, BrowserWindow, ipcMain, systemPreferences, dialog } = require('electron');
const path = require('path');
const { exec } = require('child_process');
const os = require('os');
const { AgentOrchestrator } = require('./core/AgentOrchestrator.cjs');

const isDev = !app.isPackaged;

let mainWindow;
let orchestrator = null;
let wakeCore = null;

// --- Response Cache ---
const responseCache = new Map();
function getCached(key, ttlMs, fetchFn) {
    const entry = responseCache.get(key);
    if (entry && (Date.now() - entry.time) < ttlMs) return entry.value;
    const value = fetchFn();
    // If value is a promise, handle async
    if (value && typeof value.then === 'function') {
        return value.then(result => {
            responseCache.set(key, { value: result, time: Date.now() });
            return result;
        });
    }
    responseCache.set(key, { value, time: Date.now() });
    return value;
}

// v20.0: Bypassing Autoplay Policy for Zero-Latency Audio/Mic
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// v22.0: Bypassing Interactive Media UI for seamless mic lock
// app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('enable-speech-input');
app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', 'file://');
// v44.20: Force Hardware Acceleration for WebGL & MediaPipe lag fix
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

let speechQueue = Promise.resolve();
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    title: "Agent Epsilon | Sovereign Core v44.20",
    frame: false, 
    transparent: false,
    backgroundColor: '#080b12', 
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      autoplayPolicy: 'no-user-gesture-required' 
    },
  });

  // Electron 41 replaced the positional signature with an event object. The old
  // form silently yielded `level === undefined`, so the severity check never
  // matched and renderer errors vanished entirely. Handle both shapes.
  mainWindow.webContents.on('console-message', (...args) => {
    const e = args[0];
    const isEventObject = e && typeof e === 'object' && 'message' in e;
    const level = isEventObject ? e.level : args[1];
    const message = isEventObject ? e.message : args[2];
    const line = isEventObject ? e.lineNumber : args[3];
    const source = isEventObject ? e.sourceId : args[4];
    const severe = level === 'error' || level === 'warning' || Number(level) >= 2;
    if (!severe) return;
    console.error(`[renderer:${level}] ${message}  (${String(source || '').split('/').pop()}:${line})`);
  });

  if (isDev) {
    const devUrl = 'http://localhost:5188';
    console.log(`[AgentEpsilon] Connecting to Dev Core: ${devUrl}`);
    mainWindow.loadURL(devUrl).catch(err => {
      console.warn(`[AgentEpsilon] Dev server unreachable at ${devUrl}. Falling back to Production Build.`);
      mainWindow.loadFile(path.join(__dirname, '../dist/index.html')).catch(e => console.error("Failed to load dist/index.html:", e));
    });
  } else {
    console.log("[AgentEpsilon] Hard-loading Production Core...");
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html')).catch(e => console.error("Failed to load dist/index.html:", e));
  }

  if (isDev) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  // Set default zoom factor to fix UI scaling
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.setZoomFactor(0.75); // Scale down the UI
  });

  // Hide rather than destroy, so the window survives being closed and the
  // shortcut has something to reveal.
  mainWindow.on('close', (e) => {
    if (!app.isQuittingEpsilon) { e.preventDefault(); mainWindow.hide(); }
  });
  mainWindow.on('closed', () => (mainWindow = null));
}

// v22.0: ENFORCED NATIVE PERMISSIONS
app.on('ready', async () => {
  const { session } = require('electron');
  
  // v44.13: SCORCHED EARTH CACHE PURGE
  try {
    // COMMENTED OUT FOR PERFORMANCE: CDN resources must be re-downloaded every time if purged.
    // await session.defaultSession.clearCache();
    // await session.defaultSession.clearStorageData();
    // console.log("[AgentEpsilon] Universal cache and storage purged.");
  } catch (e) {
    console.warn("Failed to clear caches:", e);
  }
  
  // Hard-grant ALL media requests for Agent Epsilon
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowedPermissions = ['media', 'audioCapture', 'videoCapture', 'notifications'];
    if (allowedPermissions.includes(permission)) {
      console.log(`[NativeHardware] Hard-granting permission: ${permission}`);
      return callback(true);
    }
    callback(false);
  });

  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return ['media', 'audioCapture', 'videoCapture'].includes(permission);
  });
  createWindow();

  // v46: reasoning runtime, credential vault, and the desktop MCP bridge.
  // A throw in here used to vanish — the window still opened, so the app looked
  // fine while every epsilon:* IPC handler was missing. Surface it loudly and
  // tell the renderer, which can then explain itself instead of hanging.
  try {
    orchestrator = new AgentOrchestrator({
      app,
      projectRoot: path.join(__dirname, '..'),
      workspaceDir: app.getPath('home'),
      getMainWindow: () => mainWindow,
    }).init();
  } catch (e) {
    console.error('[Epsilon] FATAL: runtime init failed:', e && e.stack ? e.stack : e);
    ipcMain.handle('epsilon:health', () => ({
      engine: { ok: false, code: 'INIT_FAILED', message: `Runtime init failed: ${e.message}` },
    }));
  }

  // WakeCore: the ways Epsilon can be summoned. The global shortcut is the one
  // that works with no microphone, no permission prompt and no Dictation, and
  // it is the only one that works while the window is closed.
  try {
    const { WakeCore } = require('./core/WakeCore.cjs');
    wakeCore = new WakeCore({
      getMainWindow: () => mainWindow,
      createWindow,
      prefs: { hotkey: orchestrator?.prefs?.hotkey },
      onActivate: (source) => {
        // Same event the wake phrase emits, so the HUD has one response to it:
        // chime, then record. No second path to keep in sync.
        try {
          mainWindow?.webContents.send('epsilon:event', {
            agentId: 'system', type: 'wake', payload: { source }, at: Date.now(),
          });
        } catch { /* window tearing down */ }
      },
    }).init();
    if (orchestrator) orchestrator.wakeCore = wakeCore;
  } catch (e) {
    console.error('[Epsilon] WakeCore init failed:', e.message);
  }

  // FORCE macOS MICROPHONE & CAMERA PERMISSION
  if (process.platform === 'darwin') {
    try {
      console.log("[AgentEpsilon] Requesting hardware microphone access...");
      const accessMic = await systemPreferences.askForMediaAccess('microphone');
      console.log(`[AgentEpsilon] Microphone access status: ${accessMic}`);
      
      console.log("[AgentEpsilon] Requesting hardware camera access...");
      const accessCam = await systemPreferences.askForMediaAccess('camera');
      console.log(`[AgentEpsilon] Camera access status: ${accessCam}`);
    } catch (e) {
      console.error("[AgentEpsilon] Failed to request media access:", e);
    }
  }
});

// --- NATIVE MAC BRIDGE (IPC) ---

// 1. Accelerated Vocal Bridge (v42.0 - SERIAL QUEUE @ 220WPM)
ipcMain.handle('mac:say', async (event, text) => {
  speechQueue = speechQueue.then(() => {
    // v42.0: ATMOSPHERIC PRE-FLIGHT SANITIZATION
    const sanitized = text
      .replace(/\$+[^\$]+\$+/g, (m) => m.replace(/\$/g, '')) // Strip $ from math but keep content
      .replace(/[\$`]/g, '') // Strip remaining stray markers
      .replace(/([a-z])([A-Z])/g, '$1 $2') // split camelCase (AgentEpsilon -> Agent Epsilon)
      .substring(0, 1000); // Guardrails for length

    console.log(`[AgentEpsilon] Vocalizing (220 WPM): "${sanitized.substring(0, 50)}..."`);
    return new Promise((resolve) => {
      // v43.0: VOCAL FIREWALL — Strip brackets, JSON bits, and technical lingo
      const firewalled = sanitized
        .replace(/[\{\}\[\]]/g, '') // No brackets in speech
        .replace(/\b(json|block|type|query|cmd|exec)\b/gi, '') // No technical descriptors
        .replace(/\s+/g, ' ')
        .trim();

      if (!firewalled || firewalled.length < 2) return resolve('OK');

      console.log(`[AgentEpsilon] Final Vocal delivery: "${firewalled.substring(0, 50)}..."`);
      const escaped = firewalled.replace(/'/g, "'\\''");
      exec(`say -r 250 '${escaped}'`, () => {
        // v44.6: Reduced breath gap for snappier responses
        setTimeout(() => resolve('OK'), 50);
      });
    });
  }).catch(e => {
    console.error("[AgentEpsilon] Speech Queue Error:", e);
  });
  
  return speechQueue;
});

// 4. Native Command Pilot (v44.15 - Sovereign Execution)
ipcMain.handle('mac:run-command', async (event, cmd) => {
  console.log(`[AgentEpsilon] Native Execution Initiated: "${cmd}"`);
  return new Promise((resolve, reject) => {
    exec(cmd, (err, stdout, stderr) => {
      if (err) {
        console.error(`[AgentEpsilon] Execution Failed: ${stderr || err.message}`);
        reject(stderr || err.message);
      } else {
        console.log(`[AgentEpsilon] Execution Successful.`);
        resolve(stdout.trim());
      }
    });
  });
});

// 3. Live Hardware Telemetry (v44.7)
ipcMain.handle('mac:get-live-metrics', async () => {
  return getCached('live-metrics', 5000, async () => {
    return new Promise((resolve) => {
      // Fetch CPU Load
      exec("ps -A -o %cpu | awk '{s+=$1} END {print s}'", (err, cpuStdout) => {
        let cpuLoad = "0%";
        if (!err && cpuStdout.trim()) {
          cpuLoad = `${parseFloat(cpuStdout.trim()).toFixed(1)}%`;
        }

        // Fetch Memory Pressure
        exec("memory_pressure | grep 'System-wide memory free percentage'", (mErr, mStdout) => {
          let memPressure = "0%";
          if (!mErr) {
            const match = mStdout.match(/(\d+)%/);
            if (match) memPressure = `${100 - parseInt(match[1])}%`; // Convert free to used
          }

          resolve({
            cpu: cpuLoad,
            memory: memPressure,
            timestamp: Date.now()
          });
        });
      });
    });
  });
});

// 2. System Info Bridge (Direct Access)
ipcMain.handle('mac:get-system-info', async () => {
  return getCached('system-info', 60000, async () => {
    return new Promise((resolve) => {
      const wifiCmd = `/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport -I`;
      exec(wifiCmd, (err, stdout) => {
        const wifiData = {};
        if (!err) {
          stdout.split('\n').forEach(line => {
            const parts = line.split(':').map(s => s.trim());
            if (parts.length === 2) {
              const lowKey = parts[0].toLowerCase().replace(/\s/g, '');
              wifiData[lowKey] = parts[1];
            }
          });
        }

        exec('system_profiler SPHardwareDataType', (hErr, hStdout) => {
          let hardware = "Unknown Mac";
          if (!hErr) {
            const lines = hStdout.split('\n');
            const model = lines.find(l => l.includes('Model Name'))?.split(':')[1]?.trim();
            const chip = lines.find(l => l.includes('Chip'))?.split(':')[1]?.trim();
            if (model) hardware = `${model} (${chip || 'Intel'})`;
          }

          resolve({
            wifi: {
              ssid: wifiData['ssid'] || 'Disconnected',
              rssi: wifiData['agrctlrssi'] || 'Unknown'
            },
            hardware: hardware,
            user: process.env.USER || 'Operator'
          });
        });
      });
    });
  });
});

// v39.0: ATMOSPHERIC CACHE
let locationCache = null;
let lastLocationFetch = 0;
const CACHE_DURATION = 3600000; // 1 hour

ipcMain.handle('mac:get-network-stats', async () => {
  return new Promise((resolve) => {
    exec('ping -c 1 8.8.8.8', (pErr, pStdout) => {
      const latency = !pErr ? pStdout.match(/time=(\d+\.\d+)/)?.[1] + 'ms' : 'Offline';
      
      exec('networksetup -getairportnetwork en0', (sErr, sStdout) => {
        const ssid = !sErr ? sStdout.split(': ')[1]?.trim() : 'Unknown';
        
        // v39.0: Check Cache first to prevent rate limits
        const now = Date.now();
        if (locationCache && (now - lastLocationFetch < CACHE_DURATION)) {
          console.log("[AgentEpsilon] Using cached location data.");
          return resolve({
            ssid,
            latency,
            ...locationCache,
            status: latency === 'Offline' ? 'Disconnected' : 'Online'
          });
        }

        // v39.0: SENSORY FALLBACK CHAIN (ipapi.co -> ip-api.com)
        console.log("[AgentEpsilon] Fetching fresh location context...");
        exec('curl -s https://ipapi.co/json', (iErr, iStdout) => {
          let loc = {};
          try { loc = JSON.parse(iStdout); } catch(e) {}
          
          if (!loc.city || iErr) {
             console.warn("[AgentEpsilon] Primary geo-provider throttled. Falling back...");
             exec('curl -s http://ip-api.com/json', (fErr, fStdout) => {
                try { loc = JSON.parse(fStdout); } catch(e) {}
                fulfill();
             });
          } else {
             fulfill();
          }

          function fulfill() {
             const result = {
               ip: loc.ip || loc.query || 'Hidden',
               location: { 
                 city: loc.city || 'Unknown', 
                 region: loc.region || loc.regionName || '',
                 lat: loc.latitude || loc.lat,
                 lon: loc.longitude || loc.lon
               },
               country: loc.country_name || loc.country || 'Global'
             };
             locationCache = result;
             lastLocationFetch = now;
             resolve({
               ssid,
               latency,
               ...result,
               status: latency === 'Offline' ? 'Disconnected' : 'Online'
             });
          }
        });
      });
    });
  });
});

ipcMain.handle('mac:get-window-context', async () => {
  return new Promise((resolve) => {
    const script = `tell application "System Events" to get {nameParameters, title} of first process whose frontmost is true`;
    // Simplified AppleScript for active context
    const cmd = `osascript -e 'tell application "System Events" to get title of first window of (first process whose frontmost is true)'`;
    const appCmd = `osascript -e 'tell application "System Events" to get name of (first process whose frontmost is true)'`;
    
    exec(appCmd, (aErr, aStdout) => {
      const activeApp = aStdout.trim();
      exec(cmd, (tErr, tStdout) => {
        const activeTitle = tStdout.trim();
        resolve({
          activeApp,
          activeTitle: activeTitle || 'Unknown'
        });
      });
    });
  });
});

ipcMain.handle('mac:get-app-list', async () => {
  return getCached('app-list', 300000, async () => {
    return new Promise((resolve) => {
      const cmd = `find /Applications -name "*.app" -maxdepth 2 | xargs -I {} basename {} .app`;
      exec(cmd, (err, stdout) => {
        if (err) resolve([]);
        const apps = stdout.split('\n').map(a => a.trim()).filter(a => a);
        resolve(apps);
      });
    });
  });
});

// v38.0: PATH SOVEREIGNTY HELPER
function expandPath(p) {
  if (!p) return p;
  // Replace ~ with home directory
  if (p.startsWith('~')) {
    return path.join(os.homedir(), p.slice(1));
  }
  // Replace . with absolute path of the workspace (parent of electron dir)
  if (p.startsWith('./')) {
     return path.join(__dirname, '..', p.slice(2));
  }
  return p;
}

ipcMain.handle('mac:open-app', async (event, appName) => {
  // v38.0: App Aliasing Engine
  const aliases = {
    'notes': 'Notes',
    'safari': 'Safari',
    'chrome': 'Google Chrome',
    'terminal': 'Terminal',
    'finder': 'Finder',
    'photos': 'Photos',
    'mail': 'Mail',
    'calculator': 'Calculator'
  };
  
  const targetApp = aliases[appName.toLowerCase()] || appName;
  console.log(`[AgentEpsilon] Orchestrating Launch: ${targetApp} (Alias match for ${appName})`);
  
  return new Promise((resolve, reject) => {
    // 1. Precise Match
    exec(`open -a "${targetApp}"`, (err) => {
      if (!err) return resolve('OK');
      
      // 2. Fallback to Spotlight Search
      const searchCmd = `mdfind "kMDItemKind == 'Application' && (kMDItemFSName == '*${targetApp}*' || kMDItemDisplayName == '*${targetApp}*' )" | head -n 1`;
      exec(searchCmd, (sErr, sStdout) => {
        const foundPath = sStdout.trim();
        if (foundPath) {
          exec(`open "${foundPath}"`, (oErr) => {
            if (oErr) reject(oErr);
            else resolve('OK');
          });
        } else {
          reject(`Application '${targetApp}' not found.`);
        }
      });
    });
  });
});

ipcMain.handle('mac:open-file', async (event, filePath) => {
  const p = expandPath(filePath);
  return new Promise((resolve, reject) => {
    exec(`open "${p}"`, (err) => {
      if (err) reject(err);
      else resolve('OK');
    });
  });
});

ipcMain.handle('mac:write-file', async (event, { filePath, content }) => {
  const fs = require('fs');
  const p = expandPath(filePath);
  console.log(`[AgentEpsilon] Writing to workspace: ${p}`);
  
  return new Promise((resolve, reject) => {
    fs.writeFile(p, content, 'utf8', (err) => {
      if (err) reject(err);
      else resolve('OK');
    });
  });
});

ipcMain.handle('mac:read-directory', async (event, dirPath) => {
  const p = expandPath(dirPath);
  return new Promise((resolve) => {
    exec(`ls -F "${p}"`, (err, stdout) => {
      if (err) resolve({ error: err.message });
      else resolve(stdout.split('\n').map(i => i.trim()).filter(i => i));
    });
  });
});

ipcMain.handle('mac:search-files', async (event, query) => {
  return new Promise((resolve) => {
    exec(`mdfind -name "${query}" | head -n 20`, (err, stdout) => {
      if (err) resolve([]);
      else resolve(stdout.split('\n').map(i => i.trim()).filter(i => i));
    });
  });
});

ipcMain.handle('mac:get-local-network', async () => {
  const os = require('os');
  const interfaces = os.networkInterfaces();
  const results = {};

  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        results[name] = {
          address: iface.address,
          netmask: iface.netmask,
          family: iface.family,
          mac: iface.mac
        };
      }
    }
  }
  return results;
});

// ============================================================
// v33.0: FULL OPERATIONAL SOVEREIGNTY — New IPC Handlers
// ============================================================

// 5. Real Web Search (DuckDuckGo via Node.js — bypasses CORS)
ipcMain.handle('mac:web-search', async (event, query) => {
  const https = require('https');
  console.log(`[AgentEpsilon] Web Search: "${query}"`);
  
  return new Promise((resolve) => {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    
    https.get(url, { 
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          // Parse DuckDuckGo HTML results
          const results = [];
          const resultRegex = /<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
          let match;
          
          while ((match = resultRegex.exec(data)) !== null && results.length < 5) {
            const title = match[2].replace(/<[^>]*>/g, '').trim();
            const snippet = match[3].replace(/<[^>]*>/g, '').trim();
            const link = decodeURIComponent(match[1].replace(/.*uddg=/, '').replace(/&.*/, ''));
            if (title && snippet) {
              results.push({ title, snippet, link });
            }
          }
          
          // Fallback: simpler parsing if the regex above doesn't match
          if (results.length === 0) {
            const simpleRegex = /<a[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/gi;
            while ((match = simpleRegex.exec(data)) !== null && results.length < 5) {
              const title = match[1].replace(/<[^>]*>/g, '').trim();
              if (title) results.push({ title, snippet: '', link: '' });
            }
          }
          
          console.log(`[AgentEpsilon] Search returned ${results.length} results`);
          resolve(results);
        } catch (e) {
          console.error('[AgentEpsilon] Search parse error:', e);
          resolve([]);
        }
      });
    }).on('error', (e) => {
      console.error('[AgentEpsilon] Search network error:', e);
      resolve([]);
    });
  });
});

// 6. AppleScript App Control
ipcMain.handle('mac:type-text', async (event, text) => {
  console.log(`[AgentEpsilon] Typing into frontmost app: "${text.substring(0, 50)}..."`);
  return new Promise((resolve, reject) => {
    // Escape special characters for AppleScript
    const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script = `osascript -e 'tell application "System Events" to keystroke "${escaped}"'`;
    exec(script, (err, stdout, stderr) => {
      if (err) reject(stderr || err.message);
      else resolve('OK');
    });
  });
});

ipcMain.handle('mac:press-key', async (event, { key, modifiers }) => {
  console.log(`[AgentEpsilon] Pressing key: ${key} with modifiers: ${JSON.stringify(modifiers)}`);
  return new Promise((resolve, reject) => {
    // Build modifier string for AppleScript
    const modMap = {
      cmd: 'command down', command: 'command down',
      shift: 'shift down',
      alt: 'option down', option: 'option down',
      ctrl: 'control down', control: 'control down'
    };
    
    const modList = (modifiers || []).map(m => modMap[m.toLowerCase()]).filter(Boolean);
    const usingClause = modList.length > 0 ? ` using {${modList.join(', ')}}` : '';
    
    // Common key name to key code mapping
    const keyCodes = {
      'return': 36, 'enter': 36, 'tab': 48, 'space': 49, 'delete': 51,
      'escape': 53, 'esc': 53, 'up': 126, 'down': 125, 'left': 123, 'right': 124,
      'f1': 122, 'f2': 120, 'f3': 99, 'f4': 118, 'f5': 96
    };
    
    let script;
    if (keyCodes[key.toLowerCase()]) {
      script = `osascript -e 'tell application "System Events" to key code ${keyCodes[key.toLowerCase()]}${usingClause}'`;
    } else if (key.length === 1) {
      script = `osascript -e 'tell application "System Events" to keystroke "${key}"${usingClause}'`;
    } else {
      script = `osascript -e 'tell application "System Events" to keystroke "${key}"${usingClause}'`;
    }
    
    exec(script, (err, stdout, stderr) => {
      if (err) reject(stderr || err.message);
      else resolve('OK');
    });
  });
});

ipcMain.handle('mac:focus-app', async (event, appName) => {
  console.log(`[AgentEpsilon] Focusing app: ${appName}`);
  return new Promise((resolve, reject) => {
    const script = `osascript -e 'tell application "${appName}" to activate'`;
    exec(script, (err) => {
      if (err) reject(err.message);
      else resolve('OK');
    });
  });
});

ipcMain.handle('mac:close-app', async (event, appName) => {
  console.log(`[AgentEpsilon] Closing app: ${appName}`);
  return new Promise((resolve, reject) => {
    const script = `osascript -e 'tell application "${appName}" to quit'`;
    exec(script, (err) => {
      if (err) reject(err.message);
      else resolve('OK');
    });
  });
});

ipcMain.handle('mac:get-windows', async () => {
  return new Promise((resolve) => {
    const script = `osascript -e 'tell application "System Events" to get {name, title of first window} of every process whose visible is true'`;
    exec(script, (err, stdout) => {
      if (err) resolve([]);
      else resolve(stdout.trim());
    });
  });
});

// 7. Clipboard Bridge
ipcMain.handle('mac:clipboard-read', async () => {
  return new Promise((resolve) => {
    exec('pbpaste', (err, stdout) => {
      resolve(err ? '' : stdout);
    });
  });
});

ipcMain.handle('mac:clipboard-write', async (event, text) => {
  return new Promise((resolve, reject) => {
    const escaped = text.replace(/'/g, "'\\''");
    exec(`echo '${escaped}' | pbcopy`, (err) => {
      if (err) reject(err.message);
      else resolve('OK');
    });
  });
});

// 8. Native Sensory Bridge (v36.0 - Production-Proof STT)
ipcMain.handle('mac:transcribe', async (event, { audioBuffer, apiKey, model }) => {
  // v46: the renderer is untrusted and does not hold credentials. Ignore
  // whatever it passed and resolve the real key from the vault.
  apiKey = orchestrator?.vault?.get('nvidia') || null;
  if (!apiKey) throw new Error('No NVIDIA credential configured. Add one in Epsilon settings.');
  const https = require('https');
  console.log(`[NativeTranscription] Received ${audioBuffer.length} bytes for ${model}`);
  
  return new Promise((resolve, reject) => {
    const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2);
    const filename = 'audio.webm';
    
    // Manual Multipart/Form-Data Construction
    const header = `--${boundary}\r\n` +
                 `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
                 `Content-Type: audio/webm\r\n\r\n`;
    
    const footer = `\r\n--${boundary}\r\n` +
                 `Content-Disposition: form-data; name="model"\r\n\r\n${model}\r\n` +
                 `--${boundary}\r\n` +
                 `Content-Disposition: form-data; name="response_format"\r\n\r\njson\r\n` +
                 `--${boundary}--\r\n`;

    const totalLength = Buffer.byteLength(header) + audioBuffer.length + Buffer.byteLength(footer);

    const options = {
      hostname: 'api.nvcf.nvidia.com', // v44.18: Switch to Global NIM Gateway for Sensory Reliability
      port: 443,
      path: '/v1/audio/transcriptions', 
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Accept': 'application/json'
      }
    };

    console.log(`[NativeTranscription] Sending metadata to NVIDIA Cloud (${totalLength} bytes)...`);
    const req = https.request(options, (res) => {
      let data = '';
      console.log(`[NativeTranscription] Cloud Response HTTP: ${res.statusCode}`);
      
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const result = JSON.parse(data);
          if (res.statusCode !== 200) {
             console.error(`[NativeTranscription] Cloud Error (${res.statusCode}): ${JSON.stringify(result)}`);
             reject(`NIM Error: ${res.statusCode}`);
          } else {
             console.log(`[NativeTranscription] Result: "${result.text || ''}"`);
             resolve(result.text || "");
          }
        } catch (e) {
          console.error(`[NativeTranscription] Parse Error. Raw body: ${data}`);
          reject("Transcription parse error");
        }
      });
    });

    req.on('error', (e) => {
      console.error(`[NativeTranscription] Cloud Error: ${e.message}`);
      reject(e.message);
    });

    // Write the manual form data
    req.write(Buffer.from(header));
    req.write(Buffer.from(audioBuffer));
    req.write(Buffer.from(footer));
    req.end();
  });
});

// --- BROWSER (v46.6) ---
// The in-window browser overlay was removed. Web pages now open in the user's
// own default browser on macOS — see `open_url` in the desktop MCP server —
// and pages the agent needs to *read* load in an offscreen window that is
// never attached to the HUD (AgentOrchestrator._ensureReader).
//
// The old `mac:browser-control` / `mac:toggle-browser` handlers were the
// ones that painted Google over the workspace, and had no callers besides
// themselves.

ipcMain.handle('mac:export-pdf', async (event, { htmlContent, fileName }) => {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  
  console.log(`[AgentEpsilon] Exporting PDF: ${fileName}`);
  
  // v44.18 Hardening: Use temporary file instead of data URI to prevent length crashes
  const tempHtmlPath = path.join(os.tmpdir(), `epsilon-print-${Date.now()}.html`);
  
  // Styled template for Agent Epsilon PDFs
  const styledHtml = `
    <html>
      <head>
        <meta charset="UTF-8">
        <style>
          body { font-family: 'Helvetica', 'Arial', sans-serif; padding: 40px; color: #333; line-height: 1.6; }
          .header { border-bottom: 2px solid #00d4ff; margin-bottom: 30px; padding-bottom: 10px; display: flex; justify-content: space-between; align-items: center; }
          .logo { color: #00d4ff; font-weight: bold; font-size: 24px; }
          .timestamp { color: #666; font-size: 12px; }
          pre { background: #f4f4f4; padding: 15px; border-radius: 5px; overflow-x: auto; border-left: 5px solid #00d4ff; }
          code { font-family: 'Courier New', Courier, monospace; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="logo">AGENT EPSILON // ARTIFACT</div>
          <div class="timestamp">${new Date().toLocaleString()}</div>
        </div>
        ${htmlContent}
      </body>
    </html>
  `;

  fs.writeFileSync(tempHtmlPath, styledHtml);

  let printWindow = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false }
  });

  await printWindow.loadFile(tempHtmlPath);
  
  const pdfData = await printWindow.webContents.printToPDF({
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    printBackground: true
  });

  printWindow.close();
  fs.unlinkSync(tempHtmlPath); // Cleanup

  const defaultPath = path.join(os.homedir(), 'Downloads', fileName || 'epsilon-artifact.pdf');
  const { filePath, canceled } = await dialog.showSaveDialog({
    title: 'Archive Neural Artifact',
    defaultPath,
    filters: [{ name: 'PDF Documents', extensions: ['pdf'] }]
  });

  if (canceled || !filePath) return { success: false };

  fs.writeFileSync(filePath, pdfData);
  return { success: true, path: filePath };
});

ipcMain.handle('mac:save-file-dialog', async (event, { defaultName, content }) => {
  const fs = require('fs');
  const path = require('path');
  
  const { filePath, canceled } = await dialog.showSaveDialog({
    title: 'Save Epsilon Artifact',
    defaultPath: path.join(os.homedir(), 'Downloads', defaultName),
    buttonLabel: 'Save Artifact'
  });

  if (canceled || !filePath) return { success: false };

  fs.writeFileSync(filePath, content, 'utf8');
  return { success: true, path: filePath };
});

// --- OS APPROVAL & EMAIL ACTIONS ---
ipcMain.handle('mac:ask-approval', async (event, message) => {
  console.log(`[AgentEpsilon] Requesting OS-Level Approval`);
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    buttons: ['Cancel', 'Approve'],
    defaultId: 0,
    cancelId: 0,
    title: 'Agent Epsilon - Security Check',
    message: 'Action Requires Approval',
    detail: message,
  });
  return response === 1; // 1 represents 'Approve'
});

ipcMain.handle('mac:send-email', async (event, { to, subject, body }) => {
  console.log(`[AgentEpsilon] Sending email to ${to}`);
  return new Promise((resolve, reject) => {
    const sTo = to.replace(/"/g, '\\"');
    const sSubject = subject.replace(/"/g, '\\"');
    const sBody = body.replace(/"/g, '\\"');
    
    const script = `
      tell application "Mail"
        set newMessage to make new outgoing message with properties {subject:"${sSubject}", content:"${sBody}", visible:true}
        tell newMessage
          make new to recipient at end of to recipients with properties {address:"${sTo}"}
          send
        end tell
      end tell
    `;
    
    exec(`osascript -e '${script}'`, (err, stdout, stderr) => {
      if (err) reject(stderr || err.message);
      else resolve('OK');
    });
  });
});

// 4. Window Control
ipcMain.on('window:minimize', () => mainWindow.minimize());

// Closing the window HIDES it. Epsilon stays resident in the menu bar so the
// global shortcut can still summon it — "call it when the window is closed"
// is impossible if closing the window kills the process. Quit deliberately
// from the tray menu, or with Cmd-Q.
ipcMain.on('window:close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  else app.quit();
});

// Same reasoning for the OS close button and the last-window rule.
app.on('window-all-closed', () => {
  // On macOS an app with a menu-bar presence is expected to outlive its
  // windows. Quitting here would defeat the whole point of WakeCore.
  if (process.platform !== 'darwin') app.quit();
});

// Clicking the Dock icon brings the workspace back rather than doing nothing.
app.on('activate', () => {
  if (wakeCore) wakeCore.reveal();
  else if (!mainWindow || mainWindow.isDestroyed()) createWindow();
});

app.on('before-quit', () => {
  app.isQuittingEpsilon = true;
  try { wakeCore?.destroy(); } catch (e) { console.error('[Epsilon] wakecore:', e.message); }
  try { orchestrator?.shutdown(); } catch (e) { console.error('[Epsilon] shutdown:', e.message); }
});
