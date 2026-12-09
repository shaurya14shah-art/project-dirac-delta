/**
 * DiagnosticsPanel.js - HUD System Telemetry (v44.7)
 * Manages real-time data binding for hardware metrics and active objective tracking.
 */
import { eventBus } from '../utils/EventBus.js';

export class DiagnosticsPanel {
  constructor() {
    this.panel = document.getElementById('diagnostics-panel');
    this.activePromptEl = document.getElementById('diag-active-prompt');
    this.latencyEl = document.getElementById('diag-latency');
    this.cpuEl = document.getElementById('diag-cpu');
    this.signalEl = document.getElementById('diag-signal');
    
    // v44.9 NEW
    this.historyContainer = document.getElementById('diag-history-container');
    this.historyCountEl = document.getElementById('diag-history-count');
    this.modelNameEl = document.getElementById('diag-active-model');
    this.availableModelsEl = document.getElementById('diag-available-models');
    this.modelAvailEl = document.getElementById('diag-available-models');
    this.engineSelect = document.getElementById('diag-engine-select');
    this.modelSelect = document.getElementById('diag-model-select');
    this.engineNote = document.getElementById('diag-engine-note');
    this.engineData = null;
    this._initEnginePicker();
    
    this.isVisible = false;
    this.updateTimer = null;
    this.history = [];
    this.maxHistory = 10;

    // v44.11: Early return if core panel is missing
    if (!this.panel) {
      console.warn("DiagnosticsPanel: Core panel not found in DOM components.");
      return;
    }
    
    this.initListeners();
    // v44.11: Immediate Model Sync on creation (requires AgentEpsilon to be ready)
    setTimeout(() => this.syncInitialState(), 100);
  }

  syncInitialState() {
    // Attempt to pull initial model info if AgentEpsilon is available globally
    if (window.epsilonAI && window.epsilonAI.llmService) {
      const info = window.epsilonAI.llmService.getModelInfo();
      eventBus.emit('epsilon:model_update', info);
    }
  }

  initListeners() {
    eventBus.on('ui:toggle_diagnostics', () => this.toggle());

    // v44.7 -> v44.9: Enhanced Prompt Tracking
    eventBus.on('epsilon:active_prompt', (text) => {
      if (this.activePromptEl) {
        this.activePromptEl.textContent = text;
        this.activePromptEl.classList.add('active');
      }
      // Highlight the specific entry in the history feed
      this.highlightProcessingEntry(text);
    });

    eventBus.on('epsilon:neural_latency', (latency) => {
      if (this.latencyEl) {
        this.latencyEl.textContent = `${latency} ms`;
        setTimeout(() => {
          if (this.activePromptEl) this.activePromptEl.classList.remove('active');
          this.clearProcessingHighlight();
        }, 3000);
      }
    });

    // v44.9: History Sync
    eventBus.on('epsilon:history_sync', (entry) => {
      this.addHistoryEntry(entry);
    });

    // v44.9: Model Update
    // The label used to read "NVIDIA / …" regardless of what was running,
    // which made it impossible to tell what an Epsilon turn actually spends.
    // Name the real engine and the real billing source.
    eventBus.on('epsilon:model_update', (info) => {
      if (this.modelNameEl) {
        const shortName = String(info.active || 'unknown').split('/').pop();
        const vendor = info.protocol === 'claude-code' ? 'Claude Code' : (info.protocol || 'engine');
        this.modelNameEl.textContent = `${vendor} / ${shortName}`;
      }
      if (this.availableModelsEl) {
        this.availableModelsEl.textContent = info.billing
          ? `Billing: ${info.billing}`
          : `Tools: ${info.tools ?? '—'}`;
      }
    });

    eventBus.on('epsilon:engine_state', ({ enabled, reason }) => {
      if (!this.modelNameEl) return;
      if (!enabled) this.modelNameEl.textContent = `Engine OFF — ${reason || 'disabled'}`;
    });
  }

  /**
   * Engine + model pickers.
   *
   * Which backend is running is a spending decision, not a detail — Claude Code
   * draws on the owner's Claude Pro quota while NVIDIA and Ollama do not. The
   * billing line is shown next to every choice so that is never a surprise.
   */
  async _initEnginePicker() {
    if (!this.engineSelect || !globalThis.epsilon?.engines) return;

    // Populate whenever the panel is opened, not just once at construction:
    // engine readiness changes as credentials import in the background, and a
    // single attempt at boot could land before any of that settled.
    eventBus.on('ui:toggle_diagnostics', () => this.refreshEngines());
    const retry = setInterval(() => {
      if (this.engineSelect.options.length) { clearInterval(retry); return; }
      this.refreshEngines();
    }, 2500);
    setTimeout(() => clearInterval(retry), 30000);

    await this.refreshEngines();

    this.engineSelect.addEventListener('change', async () => {
      const id = this.engineSelect.value;
      this._renderModels(id);
      await globalThis.epsilon.setEngine(id, this.modelSelect.value || null);
      await this.refreshEngines();
      eventBus.emit('epsilon:speak', `Switched to ${this._label(id)}.`);
    });

    this.modelSelect.addEventListener('change', async () => {
      await globalThis.epsilon.setEngine(this.engineSelect.value, this.modelSelect.value);
      await this.refreshEngines();
    });

    // Voice and text can drive the same switch.
    eventBus.on('epsilon:engine_changed', () => this.refreshEngines());
  }

  _label(id) {
    return this.engineData?.engines.find((e) => e.id === id)?.label || id;
  }

  async refreshEngines() {
    if (!globalThis.epsilon?.engines) return;
    try {
      this.engineData = await globalThis.epsilon.engines();
    } catch (e) {
      console.warn('[Diagnostics] engine list unavailable:', e.message);
      return;
    }
    const { engines, active } = this.engineData;
    const selected = engines.find((e) => e.selected) || engines.find((e) => e.id === active);

    this.engineSelect.innerHTML = engines.map((e) => {
      const state = e.ready ? '' : ' — needs a key';
      return `<option value="${e.id}"${e.selected ? ' selected' : ''}${e.ready ? '' : ' disabled'}>`
        + `${e.label}${state}</option>`;
    }).join('');

    this._renderModels(selected?.id || active);
    this._renderNote(selected, active);
  }

  _renderModels(engineId) {
    const e = this.engineData?.engines.find((x) => x.id === engineId);
    if (!e) return;
    this.modelSelect.innerHTML = (e.models || []).map((m) => {
      const warn = m.tools === false ? ' (no tool calls)' : '';
      return `<option value="${m.id}"${m.id === e.model ? ' selected' : ''}>${m.label}${warn}</option>`;
    }).join('');
    const m = (e.models || []).find((x) => x.id === this.modelSelect.value);
    if (m?.note && this.engineNote) this.engineNote.textContent = m.note;
  }

  _renderNote(selected, active) {
    if (!this.engineNote || !selected) return;
    const bits = [`Billing: ${selected.billing}`];
    if (selected.keys) bits.push(`${selected.keys} keys pooled`);
    if (selected.spendsUserQuota) bits.push('⚠ spends your Claude Pro quota');
    if (active && selected.id !== active) bits.push(`falling back to ${active}`);
    this.engineNote.textContent = bits.join(' · ');
  }

  addHistoryEntry(entry) {
    this.history.push(entry);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    this.renderHistory();
  }

  renderHistory() {
    if (!this.historyContainer) return;
    this.historyContainer.innerHTML = '';
    
    this.history.forEach(item => {
      const entryDiv = document.createElement('div');
      entryDiv.className = `diag-entry ${item.sender}`;
      // v44.12: FORCE TEXT-ONLY to prevent HTML/Card injection crash
      const textEl = document.createElement('div');
      textEl.className = 'diag-entry-text';
      textEl.textContent = item.text;
      entryDiv.appendChild(textEl);
      this.historyContainer.appendChild(entryDiv);
    });

    if (this.historyCountEl) {
      this.historyCountEl.textContent = `${this.history.length}/${this.maxHistory}`;
    }
    this.historyContainer.scrollTop = this.historyContainer.scrollHeight;
  }

  highlightProcessingEntry(text) {
    if (!this.historyContainer || !text) return;
    const entries = this.historyContainer.querySelectorAll('.diag-entry');
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].textContent.includes(text)) {
        entries[i].classList.add('processing-entry');
        break;
      }
    }
  }

  clearProcessingHighlight() {
    const entries = this.historyContainer.querySelectorAll('.processing-entry');
    entries.forEach(e => e.classList.remove('processing-entry'));
  }

  toggle() {
    this.isVisible = !this.isVisible;
    if (this.isVisible) {
      this.panel.classList.add('visible');
      this.startPolling();
    } else {
      this.panel.classList.remove('visible');
      this.stopPolling();
    }
  }

  startPolling() {
    this.updateMetrics();
    this.updateTimer = setInterval(() => this.updateMetrics(), 10000);
  }

  stopPolling() {
    if (this.updateTimer) {
      clearInterval(this.updateTimer);
      this.updateTimer = null;
    }
  }

  destroy() {
    if (this.updateTimer) {
      clearInterval(this.updateTimer);
      this.updateTimer = null;
    }
  }

  async updateMetrics() {
    if (!this.isVisible || (this.panel && this.panel.style.display === 'none')) return;
    if (window.macBridge && window.macBridge.isElectron) {
      try {
        const metrics = await window.macBridge.getLiveMetrics();
        if (metrics && this.cpuEl) this.cpuEl.textContent = metrics.cpu;

        const sysInfo = await window.macBridge.getSystemInfo();
        if (sysInfo && sysInfo.wifi && this.signalEl) {
          this.signalEl.textContent = `${sysInfo.wifi.rssi} dBm`;
        }
      } catch (e) {
        console.warn("DiagnosticsPanel: Telemetry link failure.", e);
      }
    }
  }
}
