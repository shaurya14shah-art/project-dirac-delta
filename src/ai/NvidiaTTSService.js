export class NvidiaTTSService {
  constructor() {
    this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    this.isSpeaking = false;
    this.holographicHum = null;
    
    console.log("NvidiaTTS: Native Mac Vocal Bridge Active.");
  }

  async reboot() {
    console.warn("NvidiaTTS: Hard resetting vocal link...");
    if (!this.audioContext || this.audioContext.state === 'closed') {
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    await this.audioContext.resume();
    this.isSpeaking = false;
    this.ping();
  }

  warmup() {
    if (this.audioContext.state === 'suspended') {
      this.audioContext.resume();
    }
    console.log("NvidiaTTS: Native bridge primed.");
    this.ping();
  }

  /**
   * Native Mac Vocalization with Digital Uplink Texture
   * Triggers the system 'say' command via the local dev server bridge
   */
  async speak(text) {
    if (!text) return;

    // Ensure audio context is active
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    this.isSpeaking = true;
    
    // v21.0: Disabling oscillators to eliminate speech cracking artifacts
    // this._startHolographicPresence();
    // this._startDigitalUplink();

    try {
      if (window.macBridge && window.macBridge.isElectron) {
        await window.macBridge.say(text);
      } else {
        await fetch(`/native-say?text=${encodeURIComponent(text)}`);
      }
    } catch (e) {
      console.error("NvidiaTTS: Native vocalization failed:", e);
    }

    // this._stopDigitalUplink();
    // this._stopHolographicPresence();
    this.isSpeaking = false;
  }


  async ping() {
    try {
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }
      const osc = this.audioContext.createOscillator();
      const gain = this.audioContext.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1200, this.audioContext.currentTime);
      gain.gain.setValueAtTime(0.05, this.audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.audioContext.currentTime + 0.1);
      osc.connect(gain);
      gain.connect(this.audioContext.destination);
      osc.start();
      osc.stop(this.audioContext.currentTime + 0.1);
    } catch(e) {}
  }
}
