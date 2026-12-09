/**
 * HandTracker - MediaPipe Hands Web JS Integration
 * Handles webcam input and emits normalized landmarks, plus handles UI overlay
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { eventBus } from '../utils/EventBus.js';

export class HandTracker {
  constructor() {
    this.video = document.getElementById('webcam-video');
    this.canvas = document.getElementById('hand-tracking-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.warningEl = document.getElementById('gesture-warning');
    
    this.handLandmarker = null;
    this.webcamRunning = false;
    this.lastVideoTime = -1;
    this.results = null;
    this._hasNewResults = false;
    
    // Smooth out tracking data
    this.smoothedLandmarks = [];
    this.smoothingFactor = 0.8; // Increased to 0.8 for ultra-fast response
    this.jitterThreshold = 0.0015; // Stability Gate

    this.isFocusMode = false;
    this.frameCount = 0;
    this.detectionThrottle = 1; // Unthrottled for buttery smooth 60fps tracking
    this.lastEmitTime = 0;
    this.emitThrottleMs = 32; // v44.3: 30Hz limit for sustainable performance

    
    eventBus.on('gesture:drawing_active', (active) => {
      this.isFocusMode = active;
    });

    this.resizeCanvas();
    let resizeTimeout;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimeout);
      resizeTimeout = setTimeout(() => this.resizeCanvas(), 150);
    });
  }

  resizeCanvas() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  async initialize() {
    try {
      console.log("Loading MediaPipe Vision Tasks...");
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.x/wasm"
      );
      this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`,
          delegate: "GPU"
        },
        runningMode: "VIDEO",
        numHands: 2, // Enable two hands for persistence & switching
        minHandDetectionConfidence: 0.5, 
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5
      });

      console.log("MediaPipe HandLandmarker loaded.");
      eventBus.emit('tracker:initialized', true);
      return true;
    } catch (e) {
      console.error("FATAL: MediaPipe HandLandmarker Model Failed:", e);
      eventBus.emit('epsilon:speak', "Vision model loading error. Check connectivity.");
      return false;
    }
  }

  async terminateCamera() {
    console.log("HandTracker: Terminating hardware camera link...");
    if (this.video && this.video.srcObject) {
      this.video.srcObject.getTracks().forEach(track => track.stop());
      this.video.srcObject = null;
    }
    this.webcamRunning = false;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    eventBus.emit('tracker:webcam_status', false);
  }

  async enableWebcam() {
    if (!this.handLandmarker) {
      console.warn("MediaPipe not ready. Retrying HandLandmarker init...");
      await this.initialize();
      if (!this.handLandmarker) return;
    }

    if (this.webcamRunning === true) {
      this.webcamRunning = false;
      if (this.video && this.video.srcObject) {
        this.video.srcObject.getTracks().forEach(track => track.stop());
        this.video.srcObject = null;
      }
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      eventBus.emit('tracker:webcam_status', false);
      return;
    }

    try {
      const constraints = { video: { facingMode: 'user', width: 320, height: 240 } };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      this.video.srcObject = stream;
      
      this.video.onloadeddata = () => {
        this.video.play();
        this.webcamRunning = true;
        eventBus.emit('tracker:webcam_status', true);
        this.renderLoop();
      };
    } catch (e) {
      console.error("Webcam access denied or unavailable", e);
      alert("Unable to access webcam. Please allow camera permissions to use hand tracking.");
    }
  }

  renderLoop() {
    if (!this.webcamRunning) return;

    // Process video frame with optimized throttling
    this.frameCount++;
    const now = performance.now();
    
    // readyState 2+ ensures video has data to process
    if (this.video.readyState >= 2 && this.lastVideoTime !== this.video.currentTime) {
      if (this.frameCount % this.detectionThrottle === 0) {
        this.lastVideoTime = this.video.currentTime;
        this.results = this.handLandmarker.detectForVideo(this.video, now);
        this._hasNewResults = true;
      }
      
      if (this._hasNewResults) {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

        if (this.results && this.results.landmarks && this.results.landmarks.length > 0) {
          if (this.warningEl.classList.contains('visible')) {
            this.warningEl.classList.remove('visible');
          }
          this.processAndDrawLandmarks(this.results.landmarks, this.results.handednesses);
        } else {
          this.smoothedLandmarks = [];
          if (!this.warningEl.classList.contains('visible')) {
            this.warningEl.classList.add('visible');
          }
        }
        this._hasNewResults = false;
      }
    }

    window.requestAnimationFrame(() => this.renderLoop());
  }

  processAndDrawLandmarks(landmarksArray, handednessesArray) {
    if (this.smoothedLandmarks.length !== landmarksArray.length) {
      // Initialize smoothed landmarks with actual object literals instead of heavy JSON ops
      this.smoothedLandmarks = landmarksArray.map(hand => 
        hand.map(p => ({ x: p.x, y: p.y, z: p.z }))
      );
    } else {
      const f = 0.6; // Buttery smooth EMA without deadzones (60% new signal per frame)

      for (let i = 0; i < landmarksArray.length; i++) {
        const hand = landmarksArray[i];
        const smoothedHand = this.smoothedLandmarks[i];
        for (let j = 0; j < 21; j++) {
          const lp = hand[j];
          const sp = smoothedHand[j];
          sp.x += (lp.x - sp.x) * f;
          sp.y += (lp.y - sp.y) * f;
          sp.z += (lp.z - sp.z) * f;
        }
      }
    }

    this.ctx.save();
    this.ctx.strokeStyle = "rgba(0, 212, 255, 0.6)";
    this.ctx.lineWidth = 2;
    this.ctx.fillStyle = "rgba(0, 212, 255, 0.8)";
    
    // Define ALL skeleton connections
    const HAND_CONNECTIONS = [
      [0,1],[1,2],[2,3],[3,4], // Thumb
      [0,5],[5,6],[6,7],[8,7], // Index
      [9,10],[10,11],[11,12],  // Middle
      [13,14],[14,15],[15,16], // Ring
      [17,18],[18,19],[19,20], // Pinky
      [5,9],[9,13],[13,17],[0,17] // Palm
    ];
    
    const w = this.canvas.width;
    const h = this.canvas.height;
    for (let i = 0; i < this.smoothedLandmarks.length; i++) {
        const landmarks = this.smoothedLandmarks[i];
        if (!landmarks || !landmarks[8]) continue;

        // Minimal Engagement Logic (Visual confirmation of tracker status)
        const indexTip = landmarks[8];
        const x = (1 - indexTip.x) * w;
        const y = indexTip.y * h;
        
        this.ctx.save();
        this.ctx.fillStyle = 'rgba(0, 212, 255, 0.6)';
        this.ctx.lineWidth = 4;
        
        this.ctx.beginPath();
        this.ctx.arc(x, y, 4, 0, 2 * Math.PI);
        this.ctx.fill();
        
        // Outer ring for calibration feel (only when NOT drawing)
        if (!this.isFocusMode) {
          this.ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
          this.ctx.lineWidth = 1;
          this.ctx.beginPath();
          this.ctx.arc(x, y, 8, 0, 2 * Math.PI);
          this.ctx.stroke();
        }
        this.ctx.restore();

        // Batch connection drawing (REMOVED for clean workspace)
        /*
        if (!this.isFocusMode) {
          this.ctx.beginPath();
          for(const [start, end] of HAND_CONNECTIONS) {
            this.ctx.moveTo((1 - landmarks[start].x) * w, landmarks[start].y * h);
            this.ctx.lineTo((1 - landmarks[end].x) * w, landmarks[end].y * h);
          }
          this.ctx.stroke();
        }
        */

        // Batch joint drawing (REMOVED for clean workspace)
        /*
        if (!this.isFocusMode) {
          for (let j = 0; j < 21; j++) {
            const x = (1 - landmarks[j].x) * w;
            const y = landmarks[j].y * h;
            
            const isTip = [4,8,12,16,20].includes(j);
            if (isTip) {
              this.ctx.beginPath();
              this.ctx.arc(x, y, 4, 0, 2 * Math.PI);
              this.ctx.fill();
            } else {
              this.ctx.fillRect(x - 1, y - 1, 2, 2);
            }
          }
        }
        */
    }
    
    this.ctx.restore();

    // Throttle event emission to avoid overloading system
    const now = performance.now();
    if (now - this.lastEmitTime > this.emitThrottleMs) {
      this.lastEmitTime = now;
      eventBus.emit('tracker:hands_updated', {
        raw: landmarksArray,
        smoothed: this.smoothedLandmarks,
        handedness: handednessesArray
      });
    }

    eventBus.emit('tracker:render_extras', this.ctx);
  }
}
