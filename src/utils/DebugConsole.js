/**
 * DebugConsole - Visual logging overlay for AR diagnostics
 */
export class DebugConsole {
  constructor() {
    this.container = document.createElement('div');
    this.setupUI();
  }

  setupUI() {
    this.container.id = 'debug-console';
    this.container.style.cssText = `
      position: absolute;
      bottom: 80px;
      right: 20px;
      width: 300px;
      max-height: 200px;
      background: rgba(0, 20, 40, 0.8);
      border: 1px solid rgba(0, 212, 255, 0.4);
      color: #00d4ff;
      font-family: 'Courier New', monospace;
      font-size: 10px;
      padding: 10px;
      overflow-y: auto;
      pointer-events: none;
      z-index: 9999;
      border-radius: 4px;
      backdrop-filter: blur(5px);
      box-shadow: 0 0 15px rgba(0, 212, 255, 0.2);
      display: flex;
      flex-direction: column-reverse;
    `;
    document.body.appendChild(this.container);
  }


  addEntry(text, color) {
    const entry = document.createElement('div');
    entry.style.marginBottom = '4px';
    entry.style.color = color;
    entry.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
    this.container.appendChild(entry);
    
    // Keep max entries
    if (this.container.childNodes.length > 50) {
      this.container.removeChild(this.container.firstChild);
    }
  }
}

