import { NeuralConfig } from './NeuralConfig.js';

/**
 * NvidiaSTTService - Industrial-Grade Sensory Input Bridge
 * Replaces flaky Web Speech API with NVIDIA NIM Cloud Transcription
 */
export class NvidiaSTTService {
  constructor() {
    // The ASR credential is resolved in the main process from the KeyVault.
    this.model = NeuralConfig.ASR_MODEL;
    // v32.1: Always use Vite proxy — direct URL gets CORS-blocked even in Electron
    this.endpoint = '/nvidia-api/v1/audio/transcriptions';
    
    this.mediaRecorder = null;
    this.audioChunks = [];
    this.isRecording = false;
    this.onResultCallback = null;
    this.onInterimCallback = null;
  }

  /**
   * @param {MediaStream} [existingStream]
   * @param {{forceCloud?: boolean}} [opts] forceCloud skips the WebKit
   *   recognizer. Electron ships without Google's speech endpoint credentials,
   *   so `webkitSpeechRecognition` there usually fails with a `network` error
   *   and simply never returns a transcript — silently, which reads as "the
   *   microphone is broken".
   */
  async start(existingStream = null, opts = {}) {
    if (this.isRecording) return;

    // v44.20: Emergency Native macOS Dictation Fallback (Zero-Cloud)
    const SpeechRecognition = opts.forceCloud ? null : (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (SpeechRecognition) {
      try {
        console.log("NvidiaSTT: Activating Native WebKit Speech Fallback...");
        this.recognition = new SpeechRecognition();
        this.recognition.continuous = false;
        this.recognition.interimResults = false;
        this.recognition.lang = 'en-US';
        this.isSharedStream = !!existingStream;
        
        this.recognition.onresult = (event) => {
          const text = event.results[event.results.length - 1][0].transcript;
          console.log("Native STT captured:", text);
          this.isRecording = false; // Reset state
          if (this.onResultCallback) this.onResultCallback(text);
        };
        
        this.recognition.onerror = (event) => {
          console.error("Native STT Error:", event.error);
          this.isRecording = false;
        };

        this.recognition.onend = () => {
           this.isRecording = false;
        };

        this.stream = existingStream || await navigator.mediaDevices.getUserMedia({ audio: true });
        this.recognition.start();
        this.isRecording = true;
        return; // Bypass original VAD + NVIDIA Cloud entirely
      } catch (e) {
        console.warn("Native fallback failed running original VAD pipeline...", e);
      }
    }
    
    try {
      // v35.0: Use existing stream if provided (hardware conflict fix)
      this.isSharedStream = !!existingStream;
      this.stream = existingStream || await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mediaRecorder = new MediaRecorder(this.stream, { mimeType: 'audio/webm' });
      
      // v27.0: Voice Activity Detection (VAD)
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      
      // v35.0: AudioContext Resume (fix for browser/electron suspension)
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      const source = this.audioContext.createMediaStreamSource(this.stream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 256;
      source.connect(this.analyser);
      
      const bufferLength = this.analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);
      
      let silenceStart = Date.now();
      const silenceThreshold = 15;
      const silenceDuration = 1200; // v40.2: Fast trigger
      const maxRecordDuration = 12000;
      const initialGracePeriod = 5000; // v37.0: 5s to start speaking
      const startTime = Date.now();
      let hasDetectedVoice = false; // v37.0: Voice Engagement Lock
      
      const checkSilence = () => {
        if (!this.isRecording) return;
        
        const now = Date.now();
        const elapsed = now - startTime;

        // Failsafe 1: Max duration cutoff
        if (elapsed > maxRecordDuration) {
          console.warn("NvidiaSTT: Max duration reached. Auto-stopping...");
          this.stop();
          return;
        }

        this.analyser.getByteFrequencyData(dataArray);
        
        let peak = 0;
        for (let i = 0; i < bufferLength; i++) {
          if (dataArray[i] > peak) peak = dataArray[i];
        }
        
        if (peak > silenceThreshold) {
          if (!hasDetectedVoice) {
            console.log("NvidiaSTT: Voice Engagement Lock active. Capturing...");
            hasDetectedVoice = true;
          }
          silenceStart = now; // Reset silence clock if voice detected
        } else {
          // If we haven't heard voice yet, give the user some grace
          if (!hasDetectedVoice) {
             if (elapsed > initialGracePeriod) {
                console.log("NvidiaSTT: No voice detected within grace period. Stopping.");
                this.stop();
                return;
             }
          } else {
            // Only trigger silence detection AFTER first voice is heard
            const delta = now - silenceStart;
            if (delta > silenceDuration) {
              console.log("NvidiaSTT: Silence detected post-engagement. Transcribing...");
              this.stop();
              return;
            }
          }
        }
      };
      this.silenceInterval = setInterval(checkSilence, 100);

      this.mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          this.audioChunks.push(event.data);
        }
      };

      this.mediaRecorder.onstop = async () => {
        const audioBlob = new Blob(this.audioChunks, { type: 'audio/webm' });
        this.audioChunks = []; // Clear for next round
        
        // v37.0: Lowered threshold to 500 bytes to catch short commands like "Stop"
        if (audioBlob.size > 500 && hasDetectedVoice) { 
           const text = await this.transcribe(audioBlob);
           if (this.onResultCallback) this.onResultCallback(text);
        } else {
           console.log(`NvidiaSTT: Discarding fragment (Size: ${audioBlob.size}, VoiceEngaged: ${hasDetectedVoice})`);
        }
      };

      this.isRecording = true;
      // v35.0: Timeslice to ensure consistent chunk delivery
      this.mediaRecorder.start(100); 
      console.log("NvidiaSTT: Sensory bridge stabilized with Peak VAD.");
    } catch (e) {
      console.error("NvidiaSTT: Media access failed:", e);
    }
  }

  stop() {
    if (this.recognition && this.isRecording) {
        this.recognition.stop();
        this.isRecording = false;
        return;
    }
    
    if (this.mediaRecorder && this.isRecording) {
      this.mediaRecorder.stop();
      this.isRecording = false;
      if (!this.isSharedStream && this.mediaRecorder.stream) {
        this.mediaRecorder.stream.getTracks().forEach(track => track.stop());
      }
    }

    if (this.silenceInterval) {
      clearInterval(this.silenceInterval);
      this.silenceInterval = null;
    }

    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }

  /**
   * NIM Cloud Protocol: POST multipart/form-data
   */
  /**
   * v36.0: Native Sensory Bridge
   * Offloads transcription to main process to bypass production proxy limits
   */
  async transcribe(blob) {
    console.log("NvidiaSTT: Routing sensory data through Native Bridge...");
    
    try {
      // 1. Convert Blob to ArrayBuffer for IPC transfer
      const arrayBuffer = await blob.arrayBuffer();
      const uint8Array = new Uint8Array(arrayBuffer);

      // 2. Call Native Bridge (Production-Proof)
      if (window.macBridge && window.macBridge.transcribe) {
        const text = await window.macBridge.transcribe(uint8Array, null, this.model);
        console.log("NvidiaSTT: Transcription finalized via Bridge:", text);
        return text || "";
      } else {
        throw new Error("Native Bridge Unavailable");
      }
    } catch (e) {
      console.error("NvidiaSTT: Bridge transcription failed:", e);
      return "";
    }
  }

  onResult(callback) {
    this.onResultCallback = callback;
  }

  onInterim(callback) {
    this.onInterimCallback = callback;
  }
}
