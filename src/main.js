/**
 * Application Entry (main.js) — v44.0 DUAL-MODE ARCHITECTURE
 * Mode Router for Agent Epsilon (AI Terminal) and Dirac-Delta (3D Workspace)
 */
import './styles/index.css';
import './styles/hud.css';
import { AgentEpsilon } from './ai/AgentEpsilon.js';
import { NvidiaTTSService } from './ai/NvidiaTTSService.js';
import { LatticeCore } from './ui/LatticeCore.js';
import { VoiceDots } from './ui/VoiceDots.js';
import { DiagnosticsPanel } from './ui/DiagnosticsPanel.js';
import { ContextGraphUI } from './ui/ContextGraphUI.js';
import { eventBus } from './utils/EventBus.js';

class DiracDeltaApp {
  constructor() {
    console.log("Initializing Dual-Mode Architecture (v44.0)...");
    
    // UI Elements
    this.startupScreen = document.getElementById('startup-screen');
    this.startBtn = document.getElementById('btn-start');
    this.logEl = document.getElementById('startup-log');
    
    // Mode State
    this.currentMode = 'epsilon'; // Default boot: Epsilon Mode
    this.diracInitialized = false;
    this.diracActive = false;
    
    // Shared Services
    this.ttsService = new NvidiaTTSService();
    this.epsilonAgents = [];
    this.epsilonAI = null; // Kept for legacy/default binding
    this.latticeCore = null;
    this.voiceDots = null;
    this.diagnosticsPanel = null;
    
    // Dirac Subsystems (lazy-loaded)
    this.sceneManager = null;
    this.handTracker = null;
    this.gestureRecognizer = null;
    this.drawingInterpreter = null;
    this.visionProcessor = null;
    this.timeline = null;
    this.exportManager = null;
    
    this.initBootSequence();
  }
  
  async initBootSequence() {
    const logs = [
      "Authenticating Neural Bridge...",
      "Syncing Dual-Core Intelligence...",
      "Epsilon Mode: STANDING BY."
    ];
    
    for (let i = 0; i < logs.length; i++) {
      await new Promise(r => setTimeout(r, 400));
      const div = document.createElement('div');
      div.className = 'log-line';
      div.textContent = `> ${logs[i]}`;
      this.logEl.appendChild(div);
      this.logEl.scrollTop = this.logEl.scrollHeight;
    }
    
    this.startBtn.style.display = 'block';
    this.startBtn.style.visibility = 'visible';
    this.startBtn.classList.add('visible');
    
    this.startBtn.addEventListener('click', () => {
      this.ttsService.warmup();
      this.startPlatform();
    });
  }

  async startPlatform() {
    console.log("BOOT: Launching Epsilon Mode...");
    this.startupScreen.classList.remove('visible');
    
    // 1. Initialize Default Agent Epsilon (Terminal 0)
    try {
      this.spawnTerminal(0, true);
      
      const latticeContainer = document.getElementById('epsilon-lattice');
      if (latticeContainer) {
        this.latticeCore = new LatticeCore(latticeContainer);
      }
      
      const dotsContainer = document.getElementById('epsilon-voice-dots');
      if (dotsContainer) {
        this.voiceDots = new VoiceDots(dotsContainer);
      }

      this.diagnosticsPanel = new DiagnosticsPanel();

      // The thought stream records from boot whether or not anyone is looking,
      // so `/think` can show a run that already happened rather than starting
      // from the moment it is opened.
      const { ThoughtStreamUI } = await import('./ui/ThoughtStreamUI.js');
      this.thoughtStreamUI = new ThoughtStreamUI();
      const { ChatHistoryUI } = await import('./ui/ChatHistoryUI.js');
      this.chatHistoryUI = new ChatHistoryUI();
      // Drives the HUD's working/output/error colour off the agent's own
      // events, so nothing has to remember to set it.
      const { LoopMode } = await import('./ui/LoopMode.js');
      this.loopMode = new LoopMode();
      
      if (this.epsilonAI) {
         this.contextGraphUI = new ContextGraphUI();
      }

      // Native Electron Integration
      if (window.macBridge && window.macBridge.isElectron) {
        const nativeControls = document.getElementById('native-controls-epsilon');
        if (nativeControls) nativeControls.style.display = 'flex';
        
        document.getElementById('win-min-e')?.addEventListener('click', () => window.macBridge.minimize());
        document.getElementById('win-close-e')?.addEventListener('click', () => window.macBridge.close());
      }

      // Audio ping
      if (this.epsilonAI.ttsService) {
        await this.epsilonAI.ttsService.ping();
      }
    } catch (e) {
      console.error("FATAL: Epsilon initialization failed:", e);
    }

    // 2. Register Mode Switching Events
    eventBus.on('mode:switch_dirac', () => this.switchToDirac());
    eventBus.on('mode:switch_epsilon', () => this.switchToEpsilon());
    
    // Hand Tracker UI Status
    eventBus.on('tracker:webcam_status', (active) => {
      const el = document.getElementById('cam-status');
      if (el) el.classList.toggle('online', active);
    });
    
    // Split-Pane dynamic spawning
    eventBus.on('ui:spawn_terminal', () => {
      const newId = this.epsilonAgents.length;
      this.spawnTerminal(newId, false);
    });

    console.log("BOOT SEQUENCE COMPLETE — Epsilon Mode Active.");
    
    if (this.epsilonAI && this.epsilonAI.chatInputs && this.epsilonAI.chatInputs[0]) {
      this.epsilonAI.chatInputs[0].focus();
    }
  }

  spawnTerminal(id, isPrimary) {
    if (!isPrimary) {
      const container = document.getElementById('epsilon-terminals-container');
      if (container) {
        // Clone the DOM structure
        const firstTerm = document.getElementById('epsilon-terminal-0');
        if (firstTerm) {
          const clone = firstTerm.cloneNode(true);
          clone.id = `epsilon-terminal-${id}`;
          
          // Update nested IDs
          const hist = clone.querySelector('#chat-history-0');
          if(hist) { hist.id = `chat-history-${id}`; hist.innerHTML = ''; }
          
          const cmdBar = clone.querySelector('#command-bar-0');
          if(cmdBar) cmdBar.id = `command-bar-${id}`;
          
          const input = clone.querySelector('#chat-input-0');
          if(input) { input.id = `chat-input-${id}`; input.value = ''; }
          
          const mic = clone.querySelector('#btn-mic-0');
          if(mic) mic.id = `btn-mic-${id}`;
          
          // Keep history container hidden per user preference
          if(hist) hist.style.display = 'none';

          // Ensure original history is also hidden
          document.getElementById('chat-history-0').style.display = 'none';
          
          container.appendChild(clone);
        }
      }
    } else {
       // Primary terminal starts with history hidden per user preference
       const hist = document.getElementById('chat-history-0');
       if(hist) hist.style.display = 'none';
    }

    const agent = new AgentEpsilon(this.ttsService, id);
    this.epsilonAgents.push(agent);
    
    if (isPrimary) {
      this.epsilonAI = agent;
      window.epsilonAI = agent;
    }
  }

  // ============================================================
  // MODE SWITCHING ENGINE
  // ============================================================

  async switchToDirac() {
    if (this.currentMode === 'dirac') return;
    console.log("MODE SWITCH: Epsilon → Dirac-Delta");
    
    this.epsilonAI?.speak("Activating Dirac-Delta workspace. All spatial systems engaging.");

    const epsilonMode = document.getElementById('epsilon-mode');
    const diracMode = document.getElementById('dirac-mode');

    // Cinematic transition out
    epsilonMode.classList.add('transitioning-out');
    
    await new Promise(r => setTimeout(r, 400));

    epsilonMode.classList.remove('active', 'transitioning-out');
    diracMode.classList.add('active');

    this.diracActive = true;

    // Lazy-initialize Dirac subsystems on first switch
    if (!this.diracInitialized) {
      await this.initDiracSubsystems();
      this.diracInitialized = true;
    } else {
      this.lastTime = performance.now();
      this.renderLoop();
    }

    this.currentMode = 'dirac';
  }

  async switchToEpsilon() {
    if (this.currentMode === 'epsilon') return;
    console.log("MODE SWITCH: Dirac-Delta → Epsilon");
    
    this.diracActive = false;
    
    // v44.6: Terminate camera hardware immediately on exit from 3D space
    if (this.handTracker) {
      this.handTracker.terminateCamera();
    }

    if (this.epsilonAI) {
      this.epsilonAI.speak("Returning to Epsilon terminal. Spatial systems on standby.");
    }

    const epsilonMode = document.getElementById('epsilon-mode');
    const diracMode = document.getElementById('dirac-mode');

    diracMode.classList.add('transitioning-out');
    
    await new Promise(r => setTimeout(r, 400));

    diracMode.classList.remove('active', 'transitioning-out');
    epsilonMode.classList.add('active');

    this.currentMode = 'epsilon';
    
    if (this.epsilonAI && this.epsilonAI.chatInputs && this.epsilonAI.chatInputs[0]) {
      this.epsilonAI.chatInputs[0].focus();
    }
  }

  // ============================================================
  // DIRAC LAZY INITIALIZATION
  // ============================================================

  /**
   * Boot the hologram model editor.
   *
   * Dirac-Delta IS the editor now. Its previous subsystems — SceneManager,
   * SelectionManager, the component library, the sketch interpreter — are
   * superseded by AGENT FORGE's stage, interaction, hand control and part
   * editor, which are the interface that was asked for. Running both would
   * mean two WebGL contexts fighting over one canvas and two HUDs stacked on
   * each other, so the old path is retired rather than layered.
   *
   * What survives is the part that matters: Epsilon. The forge console's
   * design agent is Epsilon's engine (see forge/ai/agent.js), so the assistant
   * that runs the Mac is the same one that shapes the hardware — one brain,
   * one bill, and it can see what you are looking at.
   */
  async initDiracSubsystems() {
    console.log('Booting the hologram model editor…');
    try {
      // AGENT FORGE's own stylesheet, machine-scoped to #dirac-mode so it
      // dresses the workspace completely without reaching Epsilon mode.
      await import('./forge/forge.scoped.css');
      // Importing the module IS the boot: it is a top-level program, and it
      // needs its DOM present first, which index.html now provides.
      this.forge = await import('./forge/boot.js');
      window.forge = this.forge;

      // Hand the console over to Epsilon: command palette, microphone, skills.
      // Without this it is an input box that merely looks like the terminal.
      const input = document.getElementById('dirac-chat-input');
      const mic = document.getElementById('dirac-btn-mic');
      const attached = this.epsilonAI?.attachTerminal?.({ input, mic });
      console.log('Hologram model editor online.', 'terminal:', JSON.stringify(attached));
    } catch (e) {
      console.error('Editor boot failed:', e);
      const rail = document.getElementById('rail-assembly');
      if (rail) rail.textContent = `boot failed: ${e.message}`;
    }
  }

  updateTreeView() {
    const treeContent = document.querySelector('.tree-content');
    if (!treeContent || !this.sceneManager) return;
    
    const objects = this.sceneManager.getSceneObjects();
    let html = '';
    
    if (objects.length === 0) {
       html = '<div style="padding: 10px; color: rgba(255,255,255,0.5); font-size: 0.8rem;">No parts present</div>';
    } else {
       objects.forEach((obj, idx) => {
         const name = obj.name || (obj.userData && obj.userData.type) || `Object ${idx+1}`;
         html += `
           <div class="tree-item expanded" data-uuid="${obj.uuid}">
             <span class="tree-toggle">˅</span> ${name}
             <div class="tree-children">`;
             
         let childCount = 0;
         obj.traverse(child => {
           // Skip if it's the parent group itself, or not a mesh, or if it's our holographic wireframe/point overlays
           if (child.isMesh && child !== obj && !child.userData.isHoloProcessed) {
             const childName = child.name || (child.userData && child.userData.componentName) || `Mesh ${childCount+1}`;
             html += `<div class="tree-item leaf" data-uuid="${child.uuid}">${childName}</div>`;
             childCount++;
           }
         });
         if (childCount === 0) html += `<div class="tree-item leaf">Base Component</div>`;
         
         html += `</div></div>`;
       });
    }
    
    treeContent.innerHTML = html;
    
    // Re-bind click listeners
    treeContent.querySelectorAll('.tree-item:not(.leaf)').forEach(item => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        const parent = e.currentTarget;
        parent.classList.toggle('expanded');
        const toggleIcon = parent.querySelector('.tree-toggle');
        if (toggleIcon) {
          if (parent.classList.contains('expanded')) {
            toggleIcon.textContent = '˅';
          } else {
            toggleIcon.textContent = '>';
          }
        }
      });
    });

    // Re-bind leaf listeners so parts can be accessed
    treeContent.querySelectorAll('.tree-item.leaf').forEach(leaf => {
      leaf.addEventListener('click', (e) => {
        e.stopPropagation();
        const uuid = e.currentTarget.getAttribute('data-uuid');
        if (uuid && this.sceneManager) {
          const obj = this.sceneManager.scene.getObjectByProperty('uuid', uuid);
          if (obj) {
             this.sceneManager.selectionManager.select(obj);
          }
        } else if (this.sceneManager) {
          // Fallback if it's the mock tree
          const objs = this.sceneManager.getSceneObjects();
          objs.forEach(o => this.sceneManager.explodeModel(o, true));
          setTimeout(() => {
             objs.forEach(o => this.sceneManager.explodeModel(o, false));
          }, 2000);
        }
      });
    });
  }

  bindDiracHUDControls(createComponent) {
    // Sync Tree View when objects change
    eventBus.on('scene:objectAdded', () => this.updateTreeView());
    eventBus.on('scene:objectRemoved', () => this.updateTreeView());
    eventBus.on('scene:cleared', () => this.updateTreeView());
    // Toolbar
    const setMode = (mode, btnId) => {
      eventBus.emit('transform:modeChanged', { mode });
      document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
      document.getElementById(btnId)?.classList.add('active');
    };
    
    document.getElementById('btn-translate')?.addEventListener('click', () => setMode('translate', 'btn-translate'));
    document.getElementById('btn-rotate')?.addEventListener('click', () => setMode('rotate', 'btn-rotate'));
    document.getElementById('btn-scale')?.addEventListener('click', () => setMode('scale', 'btn-scale'));
    document.getElementById('btn-draw')?.addEventListener('click', () => setMode('draw', 'btn-draw'));
    
    // WebCam Toggle
    document.getElementById('btn-cam')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if(btn.classList.contains('active')) {
        btn.classList.remove('active');
        this.handTracker?.enableWebcam();
      } else {
        btn.classList.add('active');
        await this.handTracker?.enableWebcam();
      }
    });

    document.getElementById('btn-delete')?.addEventListener('click', () => {
      eventBus.emit('scene:delete_selected');
    });

    document.getElementById('btn-export')?.addEventListener('click', () => {
      eventBus.emit('export:trigger');
    });

    document.getElementById('btn-add-keyframe')?.addEventListener('click', () => {
      eventBus.emit('timeline:add_keyframe');
    });

    document.getElementById('btn-blueprint')?.addEventListener('click', () => {
      if (this.epsilonAI) {
        this.epsilonAI.triggerBlueprintScan(this.sceneManager);
      }
    });

    document.getElementById('btn-snap')?.addEventListener('click', async () => {
      if (this.visionProcessor && this.handTracker) {
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = 640; tempCanvas.height = 480;
        const ctx = tempCanvas.getContext('2d');
        if (this.handTracker.video && this.handTracker.video.readyState >= 2) {
          ctx.drawImage(this.handTracker.video, 0, 0, tempCanvas.width, tempCanvas.height);
          const dataUrl = tempCanvas.toDataURL('image/jpeg');
          this.visionProcessor.processSnapshot(dataUrl);
        } else {
          eventBus.emit('epsilon:speak', "Camera not ready for snapshot.");
        }
      }
    });

    eventBus.on('scene:trigger_explode', (data) => {
      if (this.sceneManager) {
        const objs = this.sceneManager.getSceneObjects();
        objs.forEach(o => this.sceneManager.explodeModel(o, data.expand));
      }
    });

    const fileInput = document.getElementById('file-blueprint');
    document.getElementById('btn-upload-blueprint')?.addEventListener('click', () => {
      fileInput?.click();
    });

    if (fileInput) {
      fileInput.onchange = (e) => {
        const file = e.target.files[0];
        if (file && this.visionProcessor) {
          const reader = new FileReader();
          reader.onload = async (event) => {
            const img = new Image();
            img.onload = async () => {
              const tempCanvas = document.createElement('canvas');
              tempCanvas.width = img.width;
              tempCanvas.height = img.height;
              tempCanvas.getContext('2d').drawImage(img, 0, 0);
              await this.visionProcessor.processCapture(tempCanvas);
            };
            img.src = event.target.result;
          };
          reader.readAsDataURL(file);
        }
      };
    }

    // v45.0: Bind UI Tabs & Tree View
    document.querySelectorAll('.nav-tab').forEach(tab => {
      tab.addEventListener('click', (e) => {
        document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
        e.currentTarget.classList.add('active');
      });
    });

    // Expand/collapse logic for the entire tree item row
    document.querySelectorAll('.tree-item:not(.leaf)').forEach(item => {
      item.addEventListener('click', (e) => {
        e.stopPropagation(); // prevent child clicks from bubbling
        const parent = e.currentTarget;
        parent.classList.toggle('expanded');
        const toggleIcon = parent.querySelector('.tree-toggle');
        if (toggleIcon) {
          if (parent.classList.contains('expanded')) {
            toggleIcon.textContent = '˅';
          } else {
            toggleIcon.textContent = '>';
          }
        }
      });
    });
    
    document.querySelectorAll('.tree-item.leaf').forEach(leaf => {
      leaf.addEventListener('click', (e) => {
        e.stopPropagation();
        // Mock Explode trigger
        if(this.sceneManager) {
          const objs = this.sceneManager.getSceneObjects();
          objs.forEach(o => this.sceneManager.explodeModel(o, true));
          setTimeout(() => {
             objs.forEach(o => this.sceneManager.explodeModel(o, false));
          }, 2000);
        }
      });
    });


    // Gesture Status HUD Update
    const gestureNameEl = document.getElementById('gesture-name');
    let gestureFrameCount = 0;
    eventBus.on('gesture:detected', (data) => {
      gestureFrameCount++;
      if (gestureFrameCount % 3 !== 0) return;
      if (gestureNameEl) {
        gestureNameEl.textContent = data.action === 'IDLE' ? 'IDLE' : `[ ${data.action} ]`;
      }
    });

    // Global Scene Events

    eventBus.on('design:audit_request', async () => {
      if (!this.sceneManager) return;
      const { DesignIntelligence } = await import('./ai/DesignIntelligence.js');
      const audit = DesignIntelligence.auditScene(this.sceneManager);
      const report = DesignIntelligence.formatAuditReport(audit);
      eventBus.emit('epsilon:speak', `Audit complete. Score: ${audit.score} out of 100.`);
      
      // We push this directly to the chat interface using the AgentEpsilon instance if possible,
      // but since main.js doesn't easily access agentEpsilon's chat directly, we can
      // use the UI to display the markdown in the inspector or send it back via chat.
      // Easiest is just pushing it to inspector
      const p = document.getElementById('inspector-body');
      if (p && window.marked) {
        p.innerHTML = marked.parse(report);
      }
    });

    eventBus.on('design:apply_theme', async (themeName) => {
      if (!this.sceneManager) return;
      const { DesignIntelligence } = await import('./ai/DesignIntelligence.js');
      const result = DesignIntelligence.applyTheme(this.sceneManager, themeName);
      if (result.success) {
        eventBus.emit('epsilon:speak', result.message);
      } else {
        eventBus.emit('epsilon:speak', `Failed to apply theme: ${result.message}`);
      }
    });

    eventBus.on('scene:add_component', (data) => {
      const { createComponent: cc } = data._createFn || {};
      const obj = createComponent(data.type, data.params || {}, data.curve);

      if (obj) {
        if (data.position) obj.position.copy(data.position);
        if (data.rotation !== undefined) obj.rotation.z = data.rotation;
        if (data.scale) obj.scale.set(data.scale.x, data.scale.y, data.scale.z || 1);

        this.sceneManager.addObject(obj);
        this.sceneManager.selectionManager.select(obj);
      }
    });
    
    eventBus.on('scene:delete_selected', () => {
      this.sceneManager?.selectionManager?.deleteSelected();
    });

    eventBus.on('object:selected', (data) => {
      const p = document.getElementById('inspector-body');
      if (!p) return;
      const uData = data.object.userData;
      const meshData = data.object.isMesh ? uData : (data.object.children[0]?.userData || uData);

      p.innerHTML = `
        <div class="property-group">
          <strong>Component:</strong> <span class="data-value">${meshData.componentName || 'Unknown'}</span>
        </div>
        <div class="property-group">
          <strong>Type:</strong> <span class="data-value" style="color: #00d4ff">${meshData.componentType || 'N/A'}</span>
        </div>
        <div class="property-group">
          <strong>Position:</strong> 
          <span class="data-value">X:${data.object.position.x.toFixed(1)} Y:${data.object.position.y.toFixed(1)} Z:${data.object.position.z.toFixed(1)}</span>
        </div>
        <div class="property-group" style="margin-top: 10px; border-top: 1px solid rgba(0,212,255,0.2); padding-top: 10px;">
           <strong>Specifications:</strong>
           <div style="font-size: 10px; opacity: 0.8; margin-top: 5px;">
             ${this.formatParams(meshData.params)}
           </div>
        </div>
        <button class="btn" id="btn-materialize" style="margin-top:15px; width:100%">Finalize Structure</button>
      `;
      
      document.getElementById('btn-materialize')?.addEventListener('click', () => {
        data.object.traverse((child) => {
           if(child.isMesh && child.material) {
              child.material.wireframe = false;
              child.material.opacity = 1;
              if (child.material.emissiveIntensity) child.material.emissiveIntensity *= 0.5;
           }
        });
        eventBus.emit('epsilon:speak', "Structure finalized for production.");
      });
    });

    eventBus.on('object:deselected', () => {
      const p = document.getElementById('inspector-body');
      if (p) {
        p.innerHTML = `
          <div style="text-align: center; color: rgba(255,255,255,0.5); padding-top: 50px;">
            No object selected
          </div>
        `;
      }
    });
  }

  formatParams(params) {
    if (!params) return 'N/A';
    return Object.entries(params)
      .map(([k, v]) => `<div>${k}: <span style="color:#00d4ff">${typeof v === 'number' ? v.toFixed(2) : JSON.stringify(v)}</span></div>`)
      .join('');
  }

  buildComponentLibraryUI(getCategories, getComponentsByCategory, createComponent) {
    console.log("Building Component Library UI...");
    const list = document.getElementById('component-library-body');
    if (!list) return;

    const categories = getCategories();
    if (!categories || categories.length === 0) {
      list.innerHTML = `<div style="text-align:center; padding:20px; color:rgba(255,255,255,0.4)">No components available.</div>`;
      return;
    }
    
    let html = '';
    categories.forEach(cat => {
      html += `<div class="component-category">
                 <div class="category-title">${cat}</div>
                 <div class="component-grid">`;
      
      const items = getComponentsByCategory(cat);
      items.forEach(item => {
        html += `<div class="component-item" data-id="${item.id}">
                   <div class="component-icon" style="background: rgba(0, 212, 255, 0.1); border-radius:4px; display:flex; align-items:center; justify-content:center;">${item.icon === 'cylinder' ? '⌭' : item.icon === 'triangle' ? '△' : '⛋'}</div>
                   <div class="component-name">${item.name}</div>
                 </div>`;
      });
      
      html += `  </div>
               </div>`;
    });
    
    list.innerHTML = html;
    
    list.querySelectorAll('.component-item').forEach(el => {
      el.addEventListener('click', (e) => {
        const id = e.currentTarget.getAttribute('data-id');
        eventBus.emit('scene:add_component', { type: id });
        eventBus.emit('epsilon:speak', `Spawning ${id.split('_').join(' ')}`);
      });
    });
  }

  renderLoop() {
    if (!this.diracActive) return;
    requestAnimationFrame(() => this.renderLoop());
    
    const time = performance.now();
    const dt = (time - this.lastTime) / 1000;
    this.lastTime = time;

    if (this.sceneManager) this.sceneManager.update();
    if (this.timeline) this.timeline.update(dt);
  }
}

// Start Application
window.addEventListener('DOMContentLoaded', () => {
  window.app = new DiracDeltaApp();
});
