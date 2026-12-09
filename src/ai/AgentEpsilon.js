/**
 * Agent Epsilon AI Assistant Core
 * Pure holographic AI interface using Web Speech API
 * Stark Industries proprietary fork
 */
import { EventBus, eventBus } from '../utils/EventBus.js';
import { EpsilonBrain } from './EpsilonBrain.js';
import { WakeWord } from './WakeWord.js';
import { PushToTalk } from './PushToTalk.js';
import { NvidiaTTSService } from './NvidiaTTSService.js';
import { NvidiaSTTService } from './NvidiaSTTService.js';
import { CommandRegistry } from './CommandRegistry.js';
import { CommandPalette } from '../ui/CommandPalette.js';
import * as ComponentLibrary from '../engine/ComponentLibrary.js';

export class AgentEpsilon {
  constructor(ttsService, terminalId = 0) {
    this.terminalId = terminalId;
    this.pendingApp = null;
    this.systemContext = null;
    this.isRecognizing = false;
    this.ttsService = ttsService || new NvidiaTTSService();
    this.sttService = new NvidiaSTTService();

    // v46: reasoning runs in a headless Claude Code session in the main
    // process. This object is a handle on it, not a model client.
    this.brain = new EpsilonBrain(`terminal-${terminalId}`);
    this._wireBrain();

    // Every "/" command and skill, in one enumerable table — so the palette,
    // /help and the parser can never disagree about what exists.
    this.commands = new CommandRegistry({ agent: this });

    // The mic button: record → transcribe → send as a normal text prompt.
    // Explicit and observable, unlike the continuous recognizer it replaces.
    this.ptt = new PushToTalk({
      onTranscript: (text, provider) => {
        console.log(`[PushToTalk] ${provider}: "${text}"`);
        this.processCommand(text);
      },
      onState: (state, detail) => {
        const btns = this.micBtns || [];
        for (const b of btns) {
          b.classList.toggle('listening', state === 'recording');
          b.classList.toggle('transcribing', state === 'transcribing');
        }
        document.body.classList.toggle('ptt-recording', state === 'recording');
        eventBus.emit('epsilon:listening_state', state === 'recording');
        // The wake listener and the recorder must never hold the microphone at
        // the same time: the tail of the wake word would land inside the
        // command, and the phrase could re-trigger mid-sentence.
        if (this.terminalId === 0) {
          globalThis.epsilon?.wakePause?.(state === 'recording' || state === 'transcribing');
        }
        // No transcript chatter for these two: the voice dots turn red and
        // track the input level, so the state is already on screen without
        // pushing placeholder lines into the conversation.
        if (state === 'error' && detail?.message) {
          this.addMessage(detail.message, 'system error');
          this.speak(detail.message);
        }
      },
    });

    // Hands-free activation: "Hey Epsilon".
    //
    // The detection itself lives in the main process, in a native on-device
    // recognizer — the browser's SpeechRecognition fails in Electron with
    // `network` and returns nothing, which is why the old in-renderer WakeWord
    // never worked. All that arrives here is the decision, and the response is
    // simply to press the same button a finger would.
    //
    // Only terminal 0 listens; several recorders on one microphone produce
    // duplicate commands.
    this.wake = null;
    if (terminalId === 0) {
      globalThis.epsilon?.onEvent?.((evt) => {
        if (evt?.type === 'wake') this._onWakeWord();
        if (evt?.type === 'wake_state') this._onWakeState(evt.payload);
      });
    }

    this.speechQueue = [];
    this.isSpeaking = false;

    this.initSpeech();
    try {
      this.initUI();
      this.bindCanvasEvents();
    } catch (e) {
      console.warn("Agent Epsilon UI initialization failed:", e);
    }
    
    // Core interaction events
    eventBus.on('epsilon:speak', (text) => this.speak(text));
    eventBus.on('epsilon:command', (cmd) => this.processCommand(cmd));
    
    // System Context Retrieval
    this.boot();
    
    // Legacy support
    eventBus.on('jarvia:command', (cmd) => this.processCommand(cmd));
    eventBus.on('vision:sketch_completed', (data) => this.analyzeSketchVisual(data));
    
    // Listen for reasoning updates
    eventBus.on('epsilon:reasoning', (data) => this.displayReasoning(data.text));

    // Switching chats swaps what is on screen AND what the engine was seeded
    // with, so the session is rebuilt rather than merely re-pointed.
    if (terminalId === 0) {
      eventBus.on('epsilon:conversation_switch', (conv) => this.switchConversation(conv));
    }
  }

  /**
   * v35.0: SHARED SENSORY BRIDGE
   * Prevents hardware multi-request conflicts by sharing a single stream
   */
  async getSharedStream() {
    if (this.sharedStream && this.sharedStream.active) {
      return this.sharedStream;
    }
    try {
      this.sharedStream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        } 
      });
      console.log("AgentEpsilon: Unified Sensory Stream Established.");
      return this.sharedStream;
    } catch (e) {
      console.error("AgentEpsilon: Sensory Link Denied:", e);
      return null;
    }
  }

  initSpeech() {
    // Push-to-talk (mic button) still runs through the one-shot recognizer.
    this.sttService.onResult((text) => {
      if (!text || !text.trim()) return;
      this.processCommand(text);
      const input = document.getElementById('chat-input');
      if (input) input.value = '';
    });
  }

  repowerMic() {
    this.sttService.stop();
    this._pauseWake(true);
    setTimeout(() => this._pauseWake(false), 400);
  }

  /**
   * Silence or revive the wake listener. Never revives while a recording is in
   * flight — the recorder owns the microphone until it is finished, and a
   * listener waking underneath it would hear the tail of the command.
   */
  _pauseWake(paused) {
    if (this.terminalId !== 0) return;
    if (!paused && this.ptt?.busy) return;
    globalThis.epsilon?.wakePause?.(Boolean(paused));
  }

  initUI() {
    this.chatHistory = document.getElementById(`chat-history-${this.terminalId}`) || document.getElementById('chat-history');
    this.chatInput = document.getElementById(`chat-input-${this.terminalId}`) || document.getElementById('chat-input');
    this.micBtn = document.getElementById(`btn-mic-${this.terminalId}`) || document.getElementById('btn-mic');
    
    // Fallback for dirac chat history
    if (!this.chatHistory && this.terminalId === 0) {
      this.chatHistory = document.getElementById('dirac-chat-history');
    }

    this.diracChatInput = document.getElementById('dirac-chat-input');
    this.diracBtnMic = document.getElementById('dirac-btn-mic');

    // v44.18: Epsilon Canvas Elements
    this.canvas = document.getElementById('epsilon-canvas');
    this.canvasContent = document.getElementById('canvas-content');
    this.canvasTitle = document.getElementById('canvas-title');
    this.btnCanvasClose = document.getElementById('btn-canvas-close');
    this.btnCanvasCopy = document.getElementById('btn-canvas-copy');
    this.btnCanvasSave = document.getElementById('btn-canvas-save');
    this.btnCanvasPdf = document.getElementById('btn-canvas-pdf');

    this.isSpeaking = false;

    this.chatInputs = [this.chatInput, this.diracChatInput].filter(Boolean);
    this.micBtns = [this.micBtn, this.diracBtnMic].filter(Boolean);

    this.micBtns.forEach(btn => {
      btn?.addEventListener('mousedown', () => this.toggleListening());
      btn?.addEventListener('touchstart', (e) => {
        e.preventDefault();
        this.toggleListening();
      });
      
      eventBus.on('epsilon:listening_state', (state) => {
        if(state) btn.classList.add('listening');
        else btn.classList.remove('listening');
      });
    });

    this.chatInputs.forEach(input => {
      input?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && input.value.trim() !== '') {
          const text = input.value.trim();
          input.value = '';
          this.processCommand(text);
        }
      });
      // Typing "/" opens the command menu. It binds in the capture phase, so it
      // takes Enter only while it is open and leaves the handler above alone
      // the rest of the time.
      if (input) {
        new CommandPalette({
          input,
          registry: this.commands,
          onSubmit: (text) => this.processCommand(text),
        });
      }
    });

    // v44.0: Restore blueprint upload logic
    const uploadBtn = document.getElementById('btn-upload-blueprint');
    const fileInput = document.getElementById('file-blueprint');
    if (uploadBtn && fileInput) {
      uploadBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
          console.log(`AgentEpsilon: Blueprint upload initiated: ${e.target.files[0].name}`);
          this.speak("Reference blueprint received. Integrating into workspace context.");
        }
      });
    }

    this.epsilonPanels = document.querySelectorAll('.epsilon-panel');

    // Memory Core Popup
    const btnCloseMemory = document.getElementById('btn-close-memory');
    if (btnCloseMemory) {
      btnCloseMemory.addEventListener('click', () => {
        document.getElementById('memory-core-popup').style.display = 'none';
      });
    }

    eventBus.on('ui:spawn_agent', () => {
      this.spawnNewAgentConsole();
    });
  }

  spawnNewAgentConsole() {
    let container = document.getElementById('right-panel');
    let isFloating = false;
    
    // If we're in Epsilon Mode, there is no right-panel. We must create a floating one.
    if (!container) {
      container = document.getElementById('epsilon-mode') || document.body;
      isFloating = true;
    }

    const newId = 'agent-' + Date.now();
    
    const clone = document.createElement('div');
    clone.className = 'epsilon-panel holo-panel interactive agent-instance';
    clone.id = newId;
    
    // If floating in epsilon-mode, style it absolutely
    if (isFloating) {
      clone.style.position = 'fixed';
      clone.style.right = '20px';
      clone.style.top = '70px';
      clone.style.width = '340px';
      clone.style.height = '400px';
      clone.style.zIndex = '50000';
    }
    clone.innerHTML = `
      <div class="panel-header" style="border-bottom-color: #ff00ff;">
        <h3 class="epsilon-title" style="color: #ff00ff;">Sub-Agent Node</h3>
        <button class="btn btn-close-agent" style="margin-left: 10px; font-size: 10px; padding: 3px 6px;">[Close]</button>
      </div>
      <div class="chat-history" id="${newId}-history">
        <div class="msg system">Sub-Agent online. Independent thread active.</div>
      </div>
      <div class="chat-input-area">
        <input type="text" class="cmd-input" id="${newId}-input" placeholder="Sub-Agent neural link..." />
      </div>
    `;
    
    container.appendChild(clone);

    // Bind local events for this specific agent
    const input = clone.querySelector('.cmd-input');
    const history = clone.querySelector('.chat-history');
    const closeBtn = clone.querySelector('.btn-close-agent');

    // Each sub-agent console is a genuinely independent agent: its own Claude
    // Code session, its own context, its own tool history.
    const subAgent = new EpsilonBrain(newId);
    subAgent.boot({ model: 'sonnet', effort: 'high' });

    const append = (cls, content) => {
      const el = document.createElement('div');
      el.className = `msg ${cls}`;
      el.textContent = content;
      history.appendChild(el);
      history.scrollTop = history.scrollHeight;
      return el;
    };

    let subStream = null;
    subAgent.onDelta = (chunk) => {
      if (!subStream) subStream = append('assistant streaming', '');
      subStream.textContent += chunk;
      history.scrollTop = history.scrollHeight;
    };
    subAgent.onTool = (evt) => {
      if (evt.phase === 'start') append('system tool-chip', `[${evt.label || evt.name}]`);
    };
    subAgent.onTurn = () => { subStream = null; };
    subAgent.onError = ({ message }) => append('system error', message);

    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || input.value.trim() === '') return;
      const prompt = input.value.trim();
      input.value = '';
      append('user', prompt);
      subAgent.send(prompt);
    });

    closeBtn.addEventListener('click', () => {
      subAgent.dispose();
      clone.remove();
    });
  }

  setProcessing(state) {
    this.epsilonPanels.forEach(p => {
      if (state) p.classList.add('processing');
      else p.classList.remove('processing');
    });
  }

  /**
   * The mic button is push-to-talk: press to record, press again (or just stop
   * talking) to send. Nothing is transcribed until you stop, and the transcript
   * is submitted as an ordinary text prompt so the path is identical to typing.
   */
  toggleListening(forceState) {
    if (forceState === false) { this.ptt.stop(); return; }
    this.ptt.toggle();
  }

  /**
   * Turn hands-free listening on or off.
   *
   * The recognizer lives in the main process, so this is a preference toggle
   * rather than a device handshake — but the microphone permission is still
   * asked for here, where a denial can be explained out loud instead of
   * failing silently.
   */
  async startVoiceActivation(on = true) {
    if (this.terminalId !== 0) return false;
    if (!globalThis.epsilon?.wake) {
      this.speak('Voice activation is not available in this build. The mic button still works.');
      return false;
    }
    if (on && !(await this.getSharedStream())) {
      this.speak('I need microphone access for voice activation. Enable it in System Settings, Privacy, Microphone.');
      return false;
    }
    const status = await globalThis.epsilon.wake(on);
    this.vocalState = on ? 'ACTIVE' : 'OFF';
    if (status?.state === 'error') {
      this.addMessage(`Hands-free can't hear you: ${status.detail}`, 'system error');
      return false;
    }
    return true;
  }

  // DEPRECATED: startWakeWordService removed in favor of Unified Logic

  /**
   * Reopen the last conversation, on screen and in the model.
   *
   * Both halves matter. Restoring only the transcript would show the user a
   * history Epsilon cannot see, which invites "as I said earlier" and gets a
   * blank stare; the engine is seeded with the same tail in
   * AgentOrchestrator._newLoopSession.
   */
  async restoreConversation() {
    if (this.terminalId !== 0 || !globalThis.epsilon?.convActive) return null;
    try {
      const conv = await globalThis.epsilon.convActive();
      if (!conv) return null;
      this.conversationId = conv.id;
      const recent = (conv.messages || []).slice(-60);
      if (recent.length && this.chatHistory) {
        for (const m of recent) {
          const el = document.createElement('div');
          el.className = `msg ${m.role} restored`;
          el.textContent = m.text;
          this.chatHistory.appendChild(el);
        }
        const mark = document.createElement('div');
        mark.className = 'msg system restore-mark';
        mark.textContent = `— continued from ${new Date(conv.updatedAt).toLocaleString()} —`;
        this.chatHistory.appendChild(mark);
        this.chatHistory.scrollTop = this.chatHistory.scrollHeight;
      }
      eventBus.emit('epsilon:conversation_changed', { id: conv.id, title: conv.title });
      return conv;
    } catch { return null; }
  }

  /** Load another conversation: transcript, then a fresh session seeded from it. */
  async switchConversation(conv) {
    if (!conv) return;
    this.conversationId = conv.id;
    if (this.chatHistory) this.chatHistory.innerHTML = '';
    for (const m of (conv.messages || []).slice(-60)) {
      const el = document.createElement('div');
      el.className = `msg ${m.role} restored`;
      el.textContent = m.text;
      this.chatHistory?.appendChild(el);
    }
    this.addMessage(conv.messages?.length
      ? `— ${conv.title} —`
      : 'New chat. Nothing here yet.', 'system');
    try {
      // Rebuild the agent so it is seeded with THIS conversation. Reusing the
      // old session would leave the model discussing the chat you just left.
      await globalThis.epsilon?.destroyAgent?.(this.brain.agentId);
      await this.brain.boot({ model: 'opus', effort: 'xhigh' });
    } catch { /* the transcript is still correct */ }
  }

  async boot() {
    await this.restoreConversation();
    // Bring the reasoning engine up first — everything else is decoration.
    const started = await this.brain.boot({ model: 'opus', effort: 'xhigh' });

    // HUD telemetry is best-effort and must never delay the agent. The agent
    // itself has system_info and list_apps tools when it needs the real thing.
    this.fetchSystemContext()
      .then(() => this.inventorySystem())
      .catch(() => {});

    this.initMicMonitor();

    setTimeout(() => {
      if (started && started.ok !== false) {
        const toolCount = this.brain.tools.length;
        // Only promise hands-free if the listener actually came up.
        globalThis.epsilon?.wakeStatus?.().then((w) => {
          const live = w && w.state === 'listening';
          this.speak([
            toolCount ? `Online, with ${toolCount} tools and full control of this machine.` : 'Online.',
            live ? 'Just say, hey Epsilon, whenever you need me.' : '',
          ].filter(Boolean).join(' '));
        }).catch(() => this.speak('Online.'));
      }
      // The engine reports its own failures through brain.onError, which already
      // speaks and explains the remedy — don't talk over it with a greeting.

      // Hands-free listening is opt-in now; the mic button is the reliable
      // path and does not depend on a recognizer that Electron cannot reach.
      if (this._wantsWakeWord) this.startVoiceActivation();
    }, 1200);
  }

  async inventorySystem() {
    try {
      if (window.macBridge && window.macBridge.isElectron) {
        // Deep Inventory Synchronization
        const apps = await window.macBridge.getAppList();
        const network = await window.macBridge.getNetworkStats();
        
        // PREVENT BLOAT: Limit directory scanning to the first 100 items
        const desktop = (await window.macBridge.readDirectory('~/Desktop')).slice(0, 100);
        const docs = (await window.macBridge.readDirectory('~/Documents')).slice(0, 100);
        
        this.systemInventory = {
          apps: apps.slice(0, 50),
          network: network,
          location: network.location,
          fileMap: {
            desktop: desktop.filter(f => !f.startsWith('.')),
            documents: docs.filter(f => !f.startsWith('.'))
          }
        };
        console.log("AgentEpsilon: Logic Map Synchronized with System Context.", this.systemInventory);
      }
    } catch (e) {
      console.warn("AgentEpsilon: Inventory synchronization failed.");
    }
  }

  async fetchSystemContext() {
    try {
      if (window.macBridge && window.macBridge.isElectron) {
        this.systemContext = await window.macBridge.getSystemInfo();
        // Inject Inventory into context for LLM
        if (this.systemInventory) {
          this.systemContext.inventory = this.systemInventory;
        }
        console.log("AgentEpsilon: System Context Integrated (Native)", this.systemContext);
      } else {
        const response = await fetch('/system-info');
        this.systemContext = await response.json();
      }
    } catch (e) {
      console.warn("AgentEpsilon: Could not fetch system context");
    }
  }

  /**
   * Small spoken acknowledgements while the agent works.
   *
   * A long silence between "open Safari and find X" and the answer reads as the
   * thing having crashed. One short line at the start, and an occasional nudge
   * on a long run, makes it feel like someone is actually on it — without
   * narrating every tool call, which gets grating fast.
   */
  backchannel(evt) {
    const now = Date.now();
    this._turnStartedAt = this._turnStartedAt || now;

    // Start of a turn: acknowledge immediately, the way a person says "sure"
    // before they start rather than after they finish.
    if (!this._acked) {
      this._acked = true;
      this._lastFiller = now;
      const opener = evt && /search|browse|fetch|weather|read/i.test(evt.name || '')
        ? ['Let me look.', 'Checking now.', 'One moment, looking that up.',
          "I'll go and find out.", 'Hang on, checking.']
        : ['On it.', 'Right, doing that now.', 'Sure — working on it.',
          'Okay, let me get that.', "I'm on it.", 'Give me a second.',
          'Right then.', 'Let me sort that out.'];
      this.speak(this._pick('open', opener));
      return;
    }

    // Long runs only, and never on top of speech already queued.
    if (now - this._lastFiller < 18000 || this.speechQueue.length || this.isSpeaking) return;
    this._lastFiller = now;
    this.speak(this.composeUpdate());
  }

  /**
   * Say something true about THIS moment, rather than reciting a filler.
   *
   * Three canned lines on a twenty-second timer is a loop you notice by the
   * third repeat, and it tells you nothing you did not already know. A person
   * waiting on something says what they are waiting on, how long it has been,
   * and how far they have got — so this composes from exactly that: elapsed
   * time, how many steps have run, what the current step is, and whether
   * anything has moved recently.
   *
   * Nothing is repeated within a turn: once a sentence has been used it is
   * struck off, and only when every option is exhausted does it start over.
   */
  composeUpdate() {
    const now = Date.now();
    const elapsed = Math.round((now - (this._turnStartedAt || now)) / 1000);
    const tools = this._turnTools || [];
    const steps = tools.length;
    const last = tools[steps - 1];
    const sinceTool = this._lastToolAt ? Math.round((now - this._lastToolAt) / 1000) : null;
    const doing = last ? String(last.label || last.name).toLowerCase() : null;

    const options = [];

    // Stalled: nothing has happened for a long while. Say so plainly — this is
    // the case where cheerful reassurance is actually a lie.
    if (elapsed > 150 && (sinceTool === null || sinceTool > 60)) {
      options.push(
        `It has been ${Math.round(elapsed / 60)} minutes and the engine still hasn't come back. Say stop if you want to drop it.`,
        "Nothing's come back for a while now. I can keep waiting, or say stop and we'll try another way.",
        `That's ${Math.round(elapsed / 60)} minutes without a response. Might be worth checking slash diag.`,
      );
    } else if (steps === 0) {
      // Thinking, no actions yet.
      options.push(
        elapsed > 60 ? "Still thinking this one through — it's a bigger question than it looked."
          : 'Still thinking about how to do this.',
        'Working out the approach.',
        elapsed > 90 ? "This is taking me longer than I'd like." : 'Give me a moment on this one.',
      );
    } else {
      // Actually doing things: report progress, and what it is on.
      if (doing) {
        // The tool label reads like "read foo.js" or "browse example.com";
        // dropping the verb leaves the subject, which is the interesting half.
        const subject = doing.replace(/^(run|read|write|edit|browse|list|search|open|forge):?\s*/i, '');
        options.push(`Still on it — ${doing} at the moment.`);
        if (subject && subject !== doing) options.push(`Working through ${subject} now.`);
      }
      options.push(
        `${steps} step${steps === 1 ? '' : 's'} in, still going.`,
        elapsed > 90
          ? `Been at this ${Math.round(elapsed / 60)} minute${elapsed > 119 ? 's' : ''} — ${steps} steps so far.`
          : `That's ${steps} done, a bit more to go.`,
      );
      if (sinceTool !== null && sinceTool > 30) {
        options.push("The last step is taking a while to come back.");
      }
    }

    // Never say the same thing twice in one turn.
    this._said = this._said || new Set();
    const fresh = options.filter((o) => !this._said.has(o));
    const pool = fresh.length ? fresh : options;
    const choice = pool[Math.floor(Math.random() * pool.length)];
    this._said.add(choice);
    return choice;
  }

  /**
   * Say what it is doing, not just that it is doing something.
   *
   * "Reading the file" tells you the machine understood you; "still working"
   * only tells you it is alive. The tool chips already carry a human label —
   * this speaks it, rate-limited so a burst of five tool calls does not turn
   * into five sentences talking over each other.
   */
  narrateTool(evt) {
    if (!this._acked) return this.backchannel(evt);

    const now = Date.now();
    if (now - (this._lastNarration || 0) < 7000) return;
    if (this.speechQueue.length || this.isSpeaking) return;
    this._lastNarration = now;

    const label = String(evt?.label || evt?.name || '').trim();
    if (!label) return;
    // Tool labels read as terse imperatives ("Read foo.js", "Browse example.com").
    // A leading verb-phrase becomes a sentence with almost no work.
    const spoken = label
      .replace(/^Run:?\s*/i, 'Running ')
      .replace(/^Read\s+/i, 'Reading ')
      .replace(/^Write\s+/i, 'Writing ')
      .replace(/^Edit\s+/i, 'Editing ')
      .replace(/^Browse\s+/i, 'Looking at ')
      .replace(/^List\s+/i, 'Listing ')
      .replace(/^Search\s+/i, 'Searching ')
      .replace(/^Open\s+/i, 'Opening ')
      .replace(/^Forge\s+/i, 'Forging ');
    this.speak(`${spoken}.`);
  }

  /** Rotate through options so the same line never repeats back-to-back. */
  _pick(bucket, options) {
    this._lastPick = this._lastPick || {};
    const available = options.filter((o) => o !== this._lastPick[bucket]);
    const choice = available[Math.floor(Math.random() * available.length)] || options[0];
    this._lastPick[bucket] = choice;
    return choice;
  }

  /**
   * Bind the agent's event stream to the HUD.
   *
   * Text arrives as deltas so the transcript types itself; tool calls surface
   * as chips; the completed utterance is what gets spoken, so speech stays
   * sentence-shaped rather than stuttering token by token.
   */
  _wireBrain() {
    let streamEl = null;

    this.brain.onStatus = (status) => {
      if (status === 'thinking') {
        this._acked = false;
        this._turnStartedAt = Date.now();
        this._turnTools = [];
        this._lastToolAt = null;
        this._said = new Set();
        // Speak as soon as the work starts. Waiting for the first tool meant a
        // turn that thinks before acting — or uses no tools at all — sat in
        // total silence, which is what made it feel unresponsive.
        this.backchannel(null);
        // And keep checking in. The follow-up lines used to be driven off tool
        // events, so a turn that thinks for a long time without calling
        // anything — or one where the engine stalls, which I have watched
        // happen — said one sentence and then went quiet indefinitely. A
        // person working on something for you does not do that.
        clearInterval(this._heartbeat);
        this._heartbeat = setInterval(() => {
          if (this.brain?.status !== 'thinking') return clearInterval(this._heartbeat);
          this.backchannel(null);
        }, 20000);
      } else {
        clearInterval(this._heartbeat);
        this._heartbeat = null;
      }
      this.setProcessing(status === 'thinking');
      eventBus.emit('epsilon:agent_state', status);
    };

    this.brain.onDelta = (chunk) => {
      if (!this.chatHistory) return;
      if (!streamEl) {
        streamEl = document.createElement('div');
        streamEl.className = 'msg assistant streaming';
        this.chatHistory.appendChild(streamEl);
      }
      streamEl.textContent += chunk;
      this.chatHistory.scrollTop = this.chatHistory.scrollHeight;
    };

    this.brain.onThinking = (text) => this.displayReasoning(text);

    this.brain.onTool = (evt) => {
      if (evt.phase === 'start') {
        this.addMessage(`[${evt.label || evt.name}]`, 'system tool-chip');
        this._turnTools = this._turnTools || [];
        this._turnTools.push({ name: evt.name, label: evt.label, at: Date.now() });
        this._lastToolAt = Date.now();
        this.narrateTool(evt);
      } else if (evt.isError) {
        this.addMessage(`[${evt.name} failed] ${evt.preview || ''}`, 'system tool-error');
      }
    };

    this.brain.onTurn = (turn) => {
      this._acked = false;
      this._turnStartedAt = null;
      if (streamEl) { streamEl.remove(); streamEl = null; }
      if (turn.text) {
        // Show everything, say the gist.
        //
        // The answer now carries code blocks, command output and structure —
        // which is what makes it useful on screen and unbearable read aloud.
        // The transcript gets the whole thing; the voice gets one sentence.
        this.addMessage(turn.text, 'assistant');
        this.speak(this.spokenSummary(turn.text));
      } else if (!turn.ok) {
        // A stalled hosted engine is the most common failure by far, and it is
        // not something the user did. Offer the local engine, which is free,
        // always available, and does not queue behind anyone else.
        const msg = turn.recoverable
          ? `${turn.reason} ${turn.advice || ''}`.trim()
          : `That run ended early (${turn.reason}). Tell me how you'd like to proceed.`;
        this.addMessage(msg, 'assistant');
        this.speak(msg);
      }
    };

    this.brain.onError = ({ code, message, remedy }) => {
      if (streamEl) { streamEl.remove(); streamEl = null; }
      this.setProcessing(false);
      const spoken = code === 'CLAUDE_NOT_FOUND'
        ? "I can't reach my reasoning core. Claude Code isn't installed on this machine."
        : `My reasoning core reported a problem: ${message}`;
      this.addMessage(message + (remedy ? `\n\n\`${remedy}\`` : ''), 'system error');
      this.speak(spoken);
    };

    // The agent can paint the canvas as a tool call.
    eventBus.on('epsilon:artifact', ({ title, content, format, show }) => {
      this.handleCreateArtifact(title, content, format);
      if (show) this.toggleCanvas(true);
    });
  }

  async processCommand(text) {
    console.log(`AgentEpsilon: Processing command: "${text}"`);
    
    // v44.0: Global Command Interception
    const lowerText = text.toLowerCase().trim();
    
    if (lowerText.includes('dirac delta')) {
      this.addMessage(text, 'user');
      this.addMessage("Activating Dirac-Delta workspace. Spatial systems engaging.", 'assistant');
      this.speak("Activating Dirac-Delta workspace. Spatial systems engaging.");
      eventBus.emit('mode:switch_dirac');
      return;
    }
    
    if (/^agent\s*epsilon$/i.test(lowerText) || 
        /epsilon\s*mode/i.test(lowerText) ||
        /return\s+to\s+epsilon/i.test(lowerText) ||
        /open\s+epsilon/i.test(lowerText)) {
      this.addMessage(text, 'user');
      this.addMessage("Returning to Epsilon terminal.", 'assistant');
      this.speak("Returning to Epsilon terminal.");
      eventBus.emit('mode:switch_epsilon');
      return;
    }
    
    // Every "/" command lives in CommandRegistry now, so the palette, /help and
    // this parser stay in agreement by construction. Only `/spawn agent` is
    // still matched here: it is two words, which the single-token grammar the
    // registry uses cannot express.
    if (lowerText.startsWith('/spawn agent')) {
      this.addMessage(text, 'user');
      eventBus.emit('ui:spawn_agent');
      return;
    }
    if (text.trim().startsWith('/')) {
      this.addMessage(text, 'user');
      if (this.commands.run(text)) return;
    }

    // Engine and model switching in ordinary speech, so the picker in /diag is
    // a convenience rather than the only way. Named after how people actually
    // say them, not the provider's model ids.
    if (/\b(?:switch|change|use|run on|swap)\b.*\b(engine|model|nvidia|nim|ollama|local|claude|gemini|nemotron|llama|gemma|glm|qwen|opus|sonnet|haiku|ultra|super)\b/i.test(lowerText)) {
      this.addMessage(text, 'user');
      this.switchEngineByPhrase(lowerText);
      return;
    }

    // Heuristic fast-path: greetings and hardware commands don't need the model.
    const fastResponse = this.heuristicResponse(lowerText);
    if (fastResponse) {
      this.addMessage(text, 'user');
      this.addMessage(fastResponse, 'assistant');
      this.speak(fastResponse);
      return;
    }

    // Spoken forms of /stop — no slash to route on, so they stay here.
    if (lowerText === 'stop' || lowerText === 'cancel that') {
      this.addMessage(text, 'user');
      this.brain.interrupt();
      this.speak('Stopping.');
      return;
    }

    this.addMessage(text, 'user');
    this.dispatch(text);
  }

  /**
   * Route one utterance.
   *
   * Small talk is answered by the cheap Gemini triage layer so the agentic
   * loop never spins up; anything that needs the machine goes to the agent.
   * Triage fails open — if it is unsure, over budget, rate-limited, or the key
   * is missing, it defers and Epsilon behaves exactly as it would without it.
   */
  async dispatch(text, opts = {}) {
    // `/loop` skips triage entirely. Triage exists to answer small talk without
    // waking the agent, and a task explicitly sent to the loop is by definition
    // not small talk — letting it be short-circuited would silently ignore the
    // command.
    if (globalThis.epsilon?.triage && !opts.persistent) {
      try {
        const t = await globalThis.epsilon.triage(text);
        if (t && !t.defer && t.reply) {
          this.addMessage(t.reply, 'assistant');
          this.speak(t.reply);
          eventBus.emit('epsilon:triage_hit', t);
          return;
        }
      } catch { /* triage is an optimisation; never let it block a turn */ }
    }

    // One send, one autonomous run. The agent plans, calls tools, reads what
    // they return, corrects, and keeps going until the task is actually done.
    // Everything after this point arrives through the handlers in _wireBrain().
    this.brain.send(text, opts);
  }

  processLocalIntent(intent) {
    if (intent.action === 'CREATE') {
      eventBus.emit('scene:add_component', { type: intent.target });
      this.speak(`Local systems identified request for ${intent.target}.`);
    } else if (intent.action === 'TRANSFORM') {
      eventBus.emit('transform:modeChanged', { mode: intent.mode });
      this.speak(`Recalibrating tools for ${intent.mode}.`);
    } else if (intent.action === 'MAX_DESIGN') {
      this.handleMaxDesign(intent.subcommand);
    }
  }

  async handleMaxDesign(subcommand) {
    // Dynamic import to avoid heavy boot sequence if not used
    const { DesignIntelligence } = await import('./DesignIntelligence.js');
    
    // We need scene access, which is usually managed by DiracDeltaMode
    // We emit an event to request an audit/theme change, and the Mode responds
    if (subcommand.type === 'audit') {
      this.addMessage("[MAX_DESIGN] Requesting scene audit...", 'system');
      this.speak("Initiating design audit on current spatial geometries.");
      eventBus.emit('design:audit_request');
    } 
    else if (subcommand.type === 'palette') {
      const results = DesignIntelligence.suggestPalette(subcommand.keywords);
      const list = DesignIntelligence.formatPaletteList(results);
      this.addMessage(list, 'assistant');
      this.speak(`Found ${results.length} matching design palettes.`);
    }
    else if (subcommand.type === 'theme') {
      this.addMessage(`[MAX_DESIGN] Applying theme: ${subcommand.theme}`, 'system');
      this.speak(`Recalibrating aesthetic parameters to theme: ${subcommand.theme}`);
      eventBus.emit('design:apply_theme', subcommand.theme);
    }
  }

  /**
   * The one line worth hearing out of a full answer.
   *
   * Strips fenced code, inline code, links and markdown furniture, then takes
   * the first real sentence — which the persona is told to write as a plain
   * summary for exactly this purpose. Reading a code block aloud is the
   * fastest way to make someone turn the voice off.
   */
  spokenSummary(text) {
    if (!text) return '';
    const prose = String(text)
      .replace(/```[\s\S]*?```/g, ' ')        // fenced code
      .replace(/`([^`]*)`/g, '$1')             // inline code: keep the words
      .replace(/^\s{4,}\S.*$/gm, ' ')          // indented code
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1') // links and images
      .replace(/^#{1,6}\s*/gm, '')             // headings
      .replace(/^[-*+]\s+/gm, '')              // bullets
      .replace(/\*\*([^*]+)\*\*/g, '$1')      // bold
      .replace(/\s+/g, ' ')
      .trim();
    if (!prose) return 'Done — the details are on screen.';

    // First sentence, unless it is a fragment; then take two.
    const sentences = prose.match(/[^.!?]+[.!?]+/g) || [prose];
    let out = sentences[0].trim();
    if (out.length < 25 && sentences[1]) out += ` ${sentences[1].trim()}`;
    if (out.length > 240) out = `${out.slice(0, 237).trim()}…`;
    // If the answer was mostly code, say so rather than pretending otherwise.
    return out;
  }

  async speak(text) {
    if (!text) return;
    this.speechQueue.push(text);
    if (this.isSpeaking) return;
    this._processSpeechQueue();
  }

  async _processSpeechQueue() {
    if (this.speechQueue.length === 0) {
      this.isSpeaking = false;
      return;
    }
    // Never talk over the recorder. TTS plays through the system `say`, which
    // is outside Chromium and therefore outside its echo cancellation, so
    // anything said while recording lands in the microphone as if the user had
    // said it — holding the silence detector open and polluting the transcript.
    // Wait rather than drop: the reply is still wanted, just not yet.
    if (this.ptt?.busy) {
      this.isSpeaking = false;
      setTimeout(() => this._processSpeechQueue(), 400);
      return;
    }
    this.isSpeaking = true;
    const text = this.speechQueue.shift();

    // VOCAL SANITATION v32.0: Filter out reasoning/metadata but PRESERVE LaTeX brackets
    const sanitizedText = text
      .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '') // Remove reasoning blocks
      .replace(/<message>|<\/message>/gi, '') // Remove message tags
      .replace(/\[(SYSTEM|REASONING|DATA_POINT_\d*|SEARCH_BRIDGE_RESULT|ATMOSPHERE_REPORT)\][^\n]*/gi, '') // Remove metadata tags only
      .replace(/\*\*[\s\S]*?\*\*/g, (match) => match.replace(/\*\*/g, '')) // Remove bold markers but keep text
      .trim();

    if (!sanitizedText) {
      setTimeout(() => this._processSpeechQueue(), 50);
      return;
    }

    // v44.6: OPERATIONAL SILENCE — Skip TTS in Dirac-Delta Workspace
    const isDiracMode = document.getElementById('dirac-mode')?.classList.contains('active');
    if (isDiracMode) {
      console.log("AgentEpsilon: Dirac Workspace Active — Suppressing vocalization.");
      // Still emit pulses for visual confirmation
      eventBus.emit('epsilon:speaking_state', true);
      setTimeout(() => {
        eventBus.emit('epsilon:speaking_state', false);
        this._processSpeechQueue();
      }, 1500);
      return;
    }

    // Not written to the transcript. Spoken lines are either a summary of an
    // answer that is already on screen in full, or a progress noise like "on
    // it" — echoing both gave every reply a shrunken duplicate underneath it.
    eventBus.emit('epsilon:speaking_state', true);
    
    // Deafen while speaking, or macOS `say` gets transcribed back in as a
    // command and Epsilon starts a conversation with itself.
    this.sttService.stop();
    this._pauseWake(true);

    const safetyTimer = setTimeout(() => {
      console.log("AgentEpsilon: VAD Silence threshold met. Closing sensory window.");
      if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
        this.mediaRecorder.stop();
      }
      console.warn("AgentEpsilon: Safety valve triggered — resetting isSpeaking");
      this._pauseWake(false);
      eventBus.emit('epsilon:speaking_state', false);
      this._processSpeechQueue();
    }, 5000);

    try {
      await this.ttsService.speak(sanitizedText);
      
      setTimeout(() => {
        eventBus.emit('epsilon:speaking_state', false);
        clearTimeout(safetyTimer);
        
        this._pauseWake(false);
        setTimeout(() => this._processSpeechQueue(), 50);
      }, 300);
      
    } catch (e) {
      console.error("AgentEpsilon: Speech synthesis failure:", e);
      this._pauseWake(false);
      eventBus.emit('epsilon:speaking_state', false);
      clearTimeout(safetyTimer);
      setTimeout(() => this._processSpeechQueue(), 50);
    }
  }

  displayReasoning(text) {
    if (!this.chatHistory) return;
    let reasonEl = document.querySelector('.msg.reasoning');
    if (!reasonEl) {
      reasonEl = document.createElement('div');
      reasonEl.className = 'msg reasoning';
      this.chatHistory.appendChild(reasonEl);
    }
    reasonEl.innerHTML = `<span class="reason-label">[REASONING]:</span> ${text}`;
    this.chatHistory.scrollTop = this.chatHistory.scrollHeight;
  }

  /**
   * The wake phrase landed. Start recording exactly as the mic button does —
   * one recording path, so hands-free cannot drift from press-to-talk.
   *
   * A short chime rather than a spoken "yes?": speaking would be heard by the
   * recorder that is about to open, and the round trip would eat the first
   * word of the command.
   */
  async _onWakeWord() {
    if (this.ptt.busy) return;          // already recording; ignore the echo

    // Barge-in, and then wait for actual silence before opening the recorder.
    //
    // Epsilon's voice reaches the microphone as ordinary room audio: TTS goes
    // out through the system `say`, which is a different process, so the
    // browser's echo cancellation cannot remove it. If the recorder opens
    // while Epsilon is still talking it hears a continuous voice, the silence
    // timer never elapses, and the recording runs to the hard cap. That is the
    // "it never stops" bug — nothing to do with the microphone or the room.
    this.speechQueue.length = 0;
    for (let i = 0; i < 20 && this.isSpeaking; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
    }

    this.chime();
    // The chime plays through the speakers too. Let it finish, or the recorder
    // starts by listening to it.
    await new Promise((r) => setTimeout(r, 220));
    this.ptt.start();
  }

  /** Reflect the listener's health in the HUD, and say so when it breaks. */
  _onWakeState(status) {
    if (!status) return;
    document.body.classList.toggle('vocal-active', status.state === 'listening');
    eventBus.emit('epsilon:wake_state', status);
    if ((status.state === 'error' || status.state === 'blocked')
        && status.detail && status.detail !== this._lastWakeError) {
      this._lastWakeError = status.detail;
      this.addMessage(`Hands-free can't hear you: ${status.detail}`, 'system error');
    }
  }

  /**
   * A short rising tone, synthesised rather than shipped as an asset so there
   * is nothing to load and nothing to go missing in a packaged build.
   */
  chime() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(990, ctx.currentTime + 0.09);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
      osc.start();
      osc.stop(ctx.currentTime + 0.18);
      osc.onended = () => ctx.close().catch(() => {});
    } catch { /* audio unavailable; the red dots still show the state */ }
  }

  /**
   * Adopt a terminal that appeared after boot.
   *
   * Epsilon binds its inputs in `initUI`, which runs long before Dirac-Delta
   * exists — so the forge console, created when the workbench boots, would
   * otherwise be an input box with no command palette, no microphone and no
   * skills. Handing it here gives it the same terminal as Epsilon mode, rather
   * than a second one that merely resembles it.
   */
  attachTerminal({ input, mic } = {}) {
    if (input && !this.chatInputs.includes(input)) {
      this.chatInputs.push(input);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && input.value.trim() !== '') {
          const text = input.value.trim();
          input.value = '';
          this.processCommand(text);
        }
      });
      new CommandPalette({
        input,
        registry: this.commands,
        onSubmit: (text) => this.processCommand(text),
      });
    }
    if (mic && !this.micBtns.includes(mic)) {
      this.micBtns.push(mic);
      mic.addEventListener('mousedown', () => this.toggleListening());
    }
    return { input: Boolean(input), mic: Boolean(mic) };
  }

  /**
   * Wipe the visible transcript. The agent's own conversation is untouched —
   * clearing the screen should not silently make it forget what you were both
   * talking about. `/stop` ends the turn; a new session resets the memory.
   */
  clearHistory() {
    if (this.chatHistory) this.chatHistory.innerHTML = '';
    this.addMessage('Screen cleared. Epsilon still remembers the conversation.', 'system');
  }

  addMessage(text, sender, isReasoning = false) {
    // Broadcast every line, so surfaces other than this transcript can show
    // the conversation — the forge console in Dirac-Delta is one, and it must
    // not have to reach into another module's DOM to read a reply.
    eventBus.emit('epsilon:message', { text, sender, isReasoning, terminalId: this.terminalId });
    // …and write it down. Only the primary terminal persists, and only real
    // conversation: tool chips and status lines would bloat the file and add
    // nothing when the chat is reopened.
    if (this.terminalId === 0 && this.conversationId && !isReasoning
        && (sender === 'user' || sender === 'assistant')) {
      globalThis.epsilon?.convAppend?.(this.conversationId, { role: sender, text, at: Date.now() })
        .catch(() => { /* history is a convenience; never break the turn for it */ });
    }
    if (!this.chatHistory) return;

    if (this.terminalId === 0 && this.chatHistory.style.display === 'none') {
      // Intentionally kept hidden based on user preference
    }

    const msg = document.createElement('div');
    msg.className = `msg ${sender} ${isReasoning ? 'reasoning' : ''}`;  
    
    // v38.0: Unified Rendering (Markdown -> LaTeX)
    try {
      if (window.marked) {
        marked.setOptions({ gfm: true, breaks: true });
        msg.innerHTML = marked.parse(text);
      } else {
        msg.innerHTML = text.replace(/\n/g, '<br>');
      }
    } catch (e) {
      console.warn("AgentEpsilon: Markdown parse error:", e);
      msg.textContent = text;
    }

    this.chatHistory.appendChild(msg);
    this.chatHistory.scrollTop = this.chatHistory.scrollHeight;

    // v38.0: Double-Pass LaTeX Rendering (Katex)
    if (window.renderMathInElement && (text.includes('$') || text.includes('\\['))) {
      try {
        window.renderMathInElement(msg, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
            { left: "\\(", right: "\\)", display: false },
            { left: "\\[", right: "\\]", display: true }
          ],
          throwOnError: false
        });
      } catch (e) {}
    }

    if (sender === 'user' && this.terminalId === 0) {
      const diracHist = document.getElementById('dirac-chat-history');
      if (diracHist && diracHist !== this.chatHistory) {
         const dMsg = document.createElement('div');
         dMsg.className = `msg ${sender}`;
         dMsg.innerHTML = text;
         diracHist.appendChild(dMsg);
         diracHist.scrollTop = diracHist.scrollHeight;
      }
    }

    if (sender === 'user') {
      console.log(`[AgentEpsilon] User Intent Logged: "${text.substring(0, 30)}..."`);
    }

    // v44.9: Global History Sync for Diagnostics HUD
    eventBus.emit('epsilon:history_sync', { text, sender, timestamp: Date.now() });
  }

  offlineHeuristicAssembly(sketchData) {
    this.speak("Construct mapped to memory databanks.");
  }

  async analyzeSketchVisual(sketchData) {
    const { bounds } = sketchData || {};
    if (!bounds) return;
    this.speak('Analyzing the trace.');
    this.brain.send(
      `The user sketched a 3D form in the workspace with bounding volume ` +
      `${bounds.width.toFixed(0)} x ${bounds.height.toFixed(0)} x ${bounds.depth.toFixed(0)}. ` +
      `Work out which aerospace components it decomposes into and build it with the scene_add tool.`,
    );
  }

  /**
   * Zero-cost replies for a handful of fixed utterances.
   *
   * These patterns are anchored to the WHOLE utterance on purpose. v45 tested
   * unanchored substrings, so a bare `hi` matched "t-hi-s", "mac-hi-ne", and
   * "t-hi-ng" — meaning "create a file and download this" was answered with
   * "Systems online" and never reached the agent at all. If you add a pattern
   * here, anchor it; a false match silently swallows real work.
   */
  heuristicResponse(text) {
    const t = String(text).trim().toLowerCase().replace(/[!.?,\s]+$/, '');

    if (/^(?:hi|hey|hello|yo|sup)(?:\s+epsilon)?$/.test(t) || /^epsilon$/.test(t)) {
      return 'Online. What do you need?';
    }
    if (/^(?:how are you|how's it going|hows it going|status|status check)$/.test(t)) {
      return 'All systems nominal. Ready when you are.';
    }
    if (/^(?:who are you|what are you)$/.test(t)) {
      return 'I am Agent Epsilon. I run this Mac for you — code, files, apps, the web.';
    }
    if (/^(?:thanks|thank you|cheers|nice|perfect|great)$/.test(t)) {
      return 'Anytime.';
    }
    if (/^(?:reset sensors|mic check|recalibrate)$/.test(t)) {
      this.repowerMic();
      return 'Sensory bridge recycled.';
    }
    if (/^(?:goodbye|bye|go to sleep|lock systems|stand down)$/.test(t)) {
      this.toggleListening(false);
      return 'Standing by.';
    }
    return null;
  }

  // v23.0: Hardware Signal Monitor (HUD Integration)
  async initMicMonitor() {
    try {
      // v35.0: Use shared stream to avoid conflict
      const stream = await this.getSharedStream();
      if (!stream) return;

      const audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const analyser = audioContext.createAnalyser();
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);
      
      analyser.fftSize = 256;
      const bufferLength = analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);
      
      const updateMeter = () => {
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < bufferLength; i++) sum += dataArray[i];
        const average = sum / bufferLength;
        const level = Math.min(100, Math.round((average / 128) * 100));
        
        const meter = document.getElementById('mic-signal-meter');
        if (meter) {
          meter.style.width = `${level}%`;
          meter.style.opacity = level > 5 ? '1' : '0.3';
        }
      };
      
      this.micInterval = setInterval(updateMeter, 150);
      console.log("[Epsilon Hardware]: Mic Signal Monitor Locked.");
    } catch (e) {
      console.warn("[Epsilon Hardware]: Mic Monitor Failed:", e);
    }
  }

  // v44.18: ARTIFACT & CANVAS CONTROL
  bindCanvasEvents() {
    if (this.btnCanvasClose) this.btnCanvasClose.onclick = () => this.toggleCanvas(false);
    
    if (this.btnCanvasCopy) {
      this.btnCanvasCopy.onclick = () => {
        const content = this.canvasContent.innerText;
        if (window.macBridge) {
          window.macBridge.clipboardWrite(content);
          this.speak("Artifact contents copied to clipboard.");
        }
      };
    }

    if (this.btnCanvasSave) {
      this.btnCanvasSave.onclick = async () => {
        if (window.macBridge && window.macBridge.saveFileDialog) {
          const title = this.canvasTitle.innerText.toLowerCase().replace(/\s+/g, '-');
          const ext = this.currentArtifactFormat === 'javascript' ? 'js' : 
                      this.currentArtifactFormat === 'python' ? 'py' : 'txt';
          
          await window.macBridge.saveFileDialog(`${title}.${ext}`, this.canvasContent.innerText);
        }
      };
    }

    if (this.btnCanvasPdf) {
      this.btnCanvasPdf.onclick = async () => {
        if (window.macBridge && window.macBridge.exportPdf) {
          const title = this.canvasTitle.innerText;
          const html = this.canvasContent.innerHTML;
          await window.macBridge.exportPdf(html, `${title.replace(/\s+/g, '_')}.pdf`);
        }
      };
    }
  }

  toggleCanvas(visible) {
    if (visible) {
      this.canvas.classList.add('visible');
    } else {
      this.canvas.classList.remove('visible');
    }
  }

  handleCreateArtifact(title, content, format = 'markdown') {
    if (!this.canvas || !this.canvasContent) return;
    
    this.currentArtifactFormat = format;
    this.canvasTitle.innerText = title || "Generated Artifact";
    
    try {
      if (window.marked) {
        this.canvasContent.innerHTML = marked.parse(content);
      } else {
        this.canvasContent.innerText = content;
      }
    } catch (e) {
      this.canvasContent.innerText = content;
    }
    
    // v44.18: SILENT GENERATION — Do NOT auto-open canvas.
    // Instead, notify the user that an artifact is ready.
    this.addMessage(`[NEURAL CORE]: New Artifact Prepared — "${title || 'Untitled'}"`, 'system');
    
    // We only speak about it if requested or major content
    if (!this.isSpeaking) {
       this.speak(`I've prepared the ${title || 'artifact'} for you in the canvas.`);
    }
  }
}
