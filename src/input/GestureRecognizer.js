/**
 * GestureRecognizer - Maps 3D hand landmarks directly to contextual, mode-less actions
 */
import * as THREE from 'three';
import { eventBus } from '../utils/EventBus.js';

export class GestureRecognizer {
  constructor(camera, renderer) {
    this.camera = camera;
    this.canvas = renderer.domElement;
    
    // Pre-allocated vector pool to avoid GC pressure
    this._v2Pool = Array.from({ length: 20 }, () => new THREE.Vector2());
    this._v2Index = 0;

    // State Tracking
    // Open-palm orbit anchor. This is deliberately separate from object dragging so
    // navigation can never begin by selecting or rotating an individual component.
    this.lastOrbitPos = null;
    this.lastAperture = null;
    
    // Multi-hand states
    this.lastTwoHandDist = null;
    this.isLocked = false;
    this.lastHandRotation = 0;
    
    // Stability Management
    this.gestureState = 'idle'; 
    this.gestureEngaged = false; // NEW: Gesture engagement lock
    this.lastStateChange = 0;
    this.debounceMs = 100; // Faster response
    this.activeMode = 'translate';
    
    // Pan State (NEW: For context-aware pinching)
    this.panActive = false;
    eventBus.on('selection:miss', () => {
      if (this.isDragging) {
        this.panActive = true;
      }
    });

    // Hand Selection State (NEW: For persistence)
    this.primaryHandSide = null;
    this.lastHandLostTime = 0;


    // Stability filters

    this.velocityFilter = new THREE.Vector2(0, 0);

    eventBus.on('tracker:hands_updated', (data) => this.processHands(data));
    eventBus.on('transform:modeChanged', (data) => {
      this.activeMode = data.mode;
      if (data.mode !== 'draw') {
        this.releaseAll(); 
      }
    });
  }

  _getVec2(x, y) {
    const v = this._v2Pool[this._v2Index % this._v2Pool.length];
    this._v2Index++;
    return v.set(x, y);
  }

  processHands(data) {
    this._v2Index = 0;
    const hands = data.smoothed;
    const handednesses = data.handedness; // [{score, index, label}]

    if (!hands || hands.length === 0) {
      this.releaseAll();
      this.lastHandLostTime = Date.now();
      return;
    }

    // Determine hands with metadata
    const activeHands = hands.map((h, i) => {
      let side = 'Primary';
      if (handednesses && handednesses[i] && handednesses[i][0]) {
        side = handednesses[i][0].label || 'Primary';
      }
      return { landmarks: h, side };
    });


    // Selection Logic: Stick to Primary Hand
    let mainHandObj = null;

    if (!this.primaryHandSide) {
      this.primaryHandSide = activeHands[0].side;
      mainHandObj = activeHands[0];
      // SILENT assignment
    } else {

      // Find the primary hand
      mainHandObj = activeHands.find(h => h.side === this.primaryHandSide);
      
      // Check for Switch Gesture on the OTHER hand
      const secondaryHandObj = activeHands.find(h => h.side !== this.primaryHandSide);
      if (secondaryHandObj && this.isPinkyPinch(secondaryHandObj.landmarks)) {
        this.primaryHandSide = secondaryHandObj.side;
        mainHandObj = secondaryHandObj;
        eventBus.emit('epsilon:speak', `Control transferred to ${this.primaryHandSide} hand.`);
      }

      // Auto-switch: If primary hand is gone, IMMEDIATELY pick the best available hand
      if (!mainHandObj && activeHands.length > 0) {
        mainHandObj = activeHands[0];
        this.primaryHandSide = mainHandObj.side;
        // Proceed immediately to allow drawing to start without a 500ms stall
      }
      
      // Safety: If somehow still no mainHand, then return
      if (!mainHandObj) return;

    }

    this.lastHandLostTime = Date.now();
    const mainHand = mainHandObj.landmarks;

    // Command Lock (Second hand stretched)
    if (activeHands.length > 1) {
      const secondaryHandObj = activeHands.find(h => h !== mainHandObj);
      const secondHand = secondaryHandObj.landmarks;
      const stretched = this.isHandStretched(secondHand);
      if (stretched && !this.isLocked) {
        this.isLocked = true;
        eventBus.emit('epsilon:speak', "Command locked.");
      } else if (!stretched && this.isLocked) {
        this.isLocked = false;
        eventBus.emit('epsilon:speak', "Command unlocked.");
      }
    } else {
      this.isLocked = false;
    }

    if (this.isLocked) {
      const midPoint = this.getHandMidpointScreen(mainHand);
      const midX = (midPoint.x / this.canvas.width) * 2 - 1;
      const midY = -(midPoint.y / this.canvas.height) * 2 + 1;
      this.emitMouseEvent('mousemove', midX, midY, false);
      return;
    }

    // TWO-HAND GESTURES (Global Navigation)
    if (activeHands.length > 1) {
      const secondaryHandObj = activeHands.find(h => h !== mainHandObj);
      const h1 = mainHand;
      const h2 = secondaryHandObj.landmarks;
      
      const h1Pinch = this.isPinching(h1);
      const h2Pinch = this.isPinching(h2);
      const h1Open = this.isHandOpen(h1);
      const h2Open = this.isHandOpen(h2);

      // 1. Two-Hand Scaling (Object Focus)
      if (h1Pinch && h2Pinch) {
        this.processTwoHandScale(h1, h2);
        return; 
      }
      
      // 2. Two-Hand Pan (Move Workspace)
      if (h1Open && h2Open) {
        this.processTwoHandPan(h1, h2);
        return;
      }
    }
    this.lastTwoHandDist = null;
    this.lastTwoHandPos = null;

    this.processSingleHand(mainHand);
  }


  processTwoHandScale(handA, handB) {
    const pA = this.getHandMidpointScreen(handA);
    const pB = this.getHandMidpointScreen(handB);
    const dist = pA.distanceTo(pB);

    if (this.lastTwoHandDist !== null) {
      const delta = (dist - this.lastTwoHandDist) / 100;
      if (Math.abs(delta) > 0.01) {
        eventBus.emit('scene:scale_selected', { factor: 1 + delta });
      }
    }
    this.lastTwoHandDist = dist;
    
    if (this.isDragging) {
      this.emitMouseEvent('mouseup', 0, 0);
      this.isDragging = false;
    }
  }

  processSingleHand(hand) {
    const midPoint = this.getHandMidpointScreen(hand);
    const midX = (midPoint.x / this.canvas.width) * 2 - 1;
    const midY = -(midPoint.y / this.canvas.height) * 2 + 1;

    // Calculate states
    const pinch = this.isPinching(hand);
    const point = this.isPointing(hand);
    const open = this.isHandOpen(hand);
    const aperture = this.calculateAperture(hand);

    // Zoom Calculation (Dampened Accumulator)
    if (this.lastAperture === null) this.lastAperture = aperture;
    
    // Calculate the raw frame delta
    const rawDelta = aperture - this.lastAperture;
    
    // Apply a stability-weighted update
    // If movement is tiny, we still update slowly to avoid blocking slow intentional expansion
    const mixFactor = Math.abs(rawDelta) > 1.0 ? 0.3 : 0.05;
    this.lastAperture += rawDelta * mixFactor;
    
    // Zoom delta for emission
    const deltaAperture = aperture - this.lastAperture;

    const fist = this.isFist(hand);

    // Default: clear action if no gesture stands out
    let newAction = null;

    if (fist) {
      newAction = 'delete';
    } else if (point) {
      newAction = 'draw';
    } else if (pinch) {
      // Pinch-and-drag is reserved for moving the component under the hand.
      newAction = 'translate';
    } else if (open) {
      // An open hand always controls the whole workspace view, never a component.
      newAction = 'orbit';
    } else if (Math.abs(deltaAperture) > 0.05) {
      newAction = 'zoom';
    }

    // "Zero" gesture (Stop Command) - Thumb + Index touch while others are open
    const zero = this.isZeroGesture(hand);
    if (zero && !pinch) { // Only stop if it's distinctly not a pinch drag
      newAction = 'stop';
    }

    // GESTURE STABILITY LOCK: Prevent flickering between states
    const now = Date.now();
    if (this.gestureState !== 'idle' && this.gestureState !== newAction) {
      if (now - this.lastStateChange < this.debounceMs) {
        newAction = this.gestureState; // Sustain current action
      }
    }

    if (newAction !== this.gestureState) {
      this.gestureState = newAction || 'idle';
      this.lastStateChange = now;
      
      // Notify systems of the new active gesture
      eventBus.emit('gesture:detected', { 
        action: this.gestureState.toUpperCase(),
        engaged: this.gestureEngaged 
      });

      if (this.gestureState === 'stop') {
        eventBus.emit('gesture:stop');
      }
    }

    // 1. Process DRAW with Mode-Aware Safety
    const isPointingNow = point; 
    
    if (this.isDrawing) {
      // RELEASE: Pinch, Fist, stop gesture, or no longer pointing
      if (!point || pinch || fist || zero) {
        eventBus.emit('gesture:drawing_active', false);
        const endPt = this.getHandMidpointScreen(hand);
        eventBus.emit('gesture:draw_end', { 
          x: (endPt.x / this.canvas.width) * 2 - 1, 
          y: -(endPt.y / this.canvas.height) * 2 + 1 
        });
        this.isDrawing = false;
      } else {
        // Continuous Draw
        const indexTip = hand[8];
        const drawX = (1 - indexTip.x) * 2 - 1;
        const drawY = -(indexTip.y * 2) + 1;
        const drawZ = indexTip.z; 
        eventBus.emit('gesture:draw_point', { x: drawX, y: drawY, z: drawZ });
      }
    } else if (isPointingNow) {
      // START CONDITION: Requires Pointing + Draw Mode
      const indexTip = hand[8];
      const drawX = (1 - indexTip.x) * 2 - 1;
      const drawY = -(indexTip.y * 2) + 1;
      const drawZ = indexTip.z;

      this.isDrawing = true;
      eventBus.emit('transform:modeChanged', { mode: 'draw' });
      eventBus.emit('gesture:drawing_active', true);
      eventBus.emit('gesture:draw_start', { x: drawX, y: drawY, z: drawZ });
    }

    // 2. Pinch-and-drag moves an individual selected component.
    if (newAction === 'translate') {
      if (!this.isDragging || this.dragMode !== newAction) {
        if (this.isDragging) {
          this.emitMouseEvent('mouseup', midX, midY); // Release old mode
        }
        this.isDragging = true;
        this.dragMode = newAction;
        eventBus.emit('transform:modeChanged', { mode: newAction });
        this.emitMouseEvent('mousedown', midX, midY);
        this.panActive = false; // Reset pan state on new grab
      } else {
        if (this.panActive && newAction === 'translate') {
          // CONTEXT-AWARE: Pinch hit the ground, so we PAN the workspace
          const deltaX = midX - ((this.lastMidX !== undefined) ? this.lastMidX : midX);
          const deltaY = midY - ((this.lastMidY !== undefined) ? this.lastMidY : midY);
          
          if (Math.abs(deltaX) > 0.001 || Math.abs(deltaY) > 0.001) {
            eventBus.emit('camera:pan', { deltaX, deltaY });
          }
        } else {
          // Normal component drag
          this.emitMouseEvent('mousemove', midX, midY);
        }
      }
      this.lastMidX = midX;
      this.lastMidY = midY;
    } else {
      if (this.isDragging) {
        this.emitMouseEvent('mouseup', midX, midY);
        this.isDragging = false;
        this.panActive = false;
        this.dragMode = null;
      }
      this.emitMouseEvent('mousemove', midX, midY, false);
      this.lastMidX = undefined;
      this.lastMidY = undefined;
    }

    // 3. Open-palm spherical navigation. It emits hand-motion deltas directly to
    // the camera orbit controller instead of synthesizing a mouse drag, which
    // ensures selected components are not transformed while navigating.
    if (newAction === 'orbit') {
      this.processHandOrbit(midX, midY);
    } else {
      this.lastOrbitPos = null;
    }

    // 4. Process ZOOM (Fist to Palm)
    if (newAction === 'zoom' && !pinch && !point && !fist) {
      eventBus.emit('camera:zoom', { delta: deltaAperture });
    }
  }

  processHandOrbit(x, y) {
    if (!this.lastOrbitPos) {
      this.lastOrbitPos = new THREE.Vector2(x, y);
      return;
    }

    const deltaX = x - this.lastOrbitPos.x;
    const deltaY = y - this.lastOrbitPos.y;

    // Ignore tracker noise while preserving slow, intentional hand movement.
    if (Math.abs(deltaX) > 0.0005 || Math.abs(deltaY) > 0.0005) {
      eventBus.emit('camera:orbit', { deltaX, deltaY });
    }

    this.lastOrbitPos.set(x, y);
  }

  processTwoHandPan(handA, handB) {
    const pA = this.getHandMidpointScreen(handA);
    const pB = this.getHandMidpointScreen(handB);
    const midPoint = this._getVec2().addVectors(pA, pB).multiplyScalar(0.5);
    
    const ndcX = (midPoint.x / this.canvas.width) * 2 - 1;
    const ndcY = -(midPoint.y / this.canvas.height) * 2 + 1;

    if (this.lastTwoHandPos) {
       const deltaX = ndcX - this.lastTwoHandPos.x;
       const deltaY = ndcY - this.lastTwoHandPos.y;
       
       if (Math.abs(deltaX) > 0.005 || Math.abs(deltaY) > 0.005) {
          eventBus.emit('camera:pan', { deltaX, deltaY });
       }
    }
    
    // v45.0: Tony Stark Explode Gesture
    const dist = pA.distanceTo(pB);
    if (this.lastTwoHandDist !== null) {
      const distDelta = dist - this.lastTwoHandDist;
      if (distDelta > 0.05) {
        // Hands moving apart quickly -> Explode Open
        eventBus.emit('scene:trigger_explode', { expand: true });
      } else if (distDelta < -0.05) {
        // Hands coming together quickly -> Collapse
        eventBus.emit('scene:trigger_explode', { expand: false });
      }
    }
    this.lastTwoHandDist = dist;
    
    this.lastTwoHandPos = this._getVec2(ndcX, ndcY);
  }

  calculateAperture(hand) {
    const wrist = this._getVec2(hand[0].x, hand[0].y);
    const fingertips = [8, 12, 16, 20]; // Index, Middle, Ring, Pinky tips
    let totalDist = 0;
    
    for (const tip of fingertips) {
      const tipPt = this._getVec2(hand[tip].x, hand[tip].y);
      totalDist += tipPt.distanceTo(wrist);
    }
    
    return totalDist / fingertips.length; // Average normalized distance [0, 1]
  }


  isPinching(hand) {
    const thumb = this._getVec2(hand[4].x, hand[4].y);
    const index = this._getVec2(hand[8].x, hand[8].y);
    
    // Scale threshold based on hand aperture size in normalized space
    const scale = this.calculateAperture(hand) / 0.15;
    // Increased threshold for easier pinching
    return thumb.distanceTo(index) < (0.08 * scale);
  }

  isFist(hand) {
    const wrist = this._getVec2(hand[0].x, hand[0].y);
    const indexDist = this._getVec2(hand[8].x, hand[8].y).distanceTo(wrist);
    const midDist = this._getVec2(hand[12].x, hand[12].y).distanceTo(wrist);
    const ringDist = this._getVec2(hand[16].x, hand[16].y).distanceTo(wrist);
    const pinkyDist = this._getVec2(hand[20].x, hand[20].y).distanceTo(wrist);
    
    // A closed fist will have all fingertips pulled close to the wrist.
    // We use an absolute distance threshold because a closed fist breaks scale logic.
    const maxCurl = 0.28;
    return indexDist < maxCurl && midDist < maxCurl && ringDist < maxCurl && pinkyDist < maxCurl;
  }


  isZeroGesture(hand) {
    const pinch = this.isPinching(hand);
    if (!pinch) return false;

    const wrist = this._getVec2((1-hand[0].x)*this.canvas.width, hand[0].y*this.canvas.height);
    const scale = this.calculateAperture(hand) / 100;
    
    // Check if other fingers are extended (unlike a fist-pinch)
    const middleTip = this._getVec2((1-hand[12].x)*this.canvas.width, hand[12].y*this.canvas.height);
    const ringTip = this._getVec2((1-hand[16].x)*this.canvas.width, hand[16].y*this.canvas.height);
    const pinkyTip = this._getVec2((1-hand[20].x)*this.canvas.width, hand[20].y*this.canvas.height);

    const minExtDist = 120 * scale;
    return middleTip.distanceTo(wrist) > minExtDist && 
           ringTip.distanceTo(wrist) > minExtDist && 
           pinkyTip.distanceTo(wrist) > minExtDist;
  }

  isPinkyPinch(hand) {
    const thumb = this._getVec2(hand[4].x, hand[4].y);
    const pinky = this._getVec2(hand[20].x, hand[20].y);
    const scale = this.calculateAperture(hand) / 0.15;
    return thumb.distanceTo(pinky) < (0.05 * scale);
  }




  isPointing(hand) {
    const wrist = this._getVec2(hand[0].x, hand[0].y);
    const aperture = this.calculateAperture(hand);
    const scale = aperture / 0.15;
    
    const indexTip = this._getVec2(hand[8].x, hand[8].y);
    const middleTip = this._getVec2(hand[12].x, hand[12].y);
    const ringTip = this._getVec2(hand[16].x, hand[16].y);
    const pinkyTip = this._getVec2(hand[20].x, hand[20].y);
    
    const indexDist = indexTip.distanceTo(wrist);
    const midDist = middleTip.distanceTo(wrist);
    const ringDist = ringTip.distanceTo(wrist);
    const pinkyDist = pinkyTip.distanceTo(wrist);
    
    // Normalized pointing thresholds
    const minPointLen = 0.15 * scale;
    const maxCurlLen = 0.18 * scale;
    
    return indexDist > minPointLen && 
           midDist < maxCurlLen && 
           ringDist < maxCurlLen && 
           pinkyDist < maxCurlLen && 
           indexDist > midDist + (0.04 * scale);
  }


  isHandStretched(hand) {
    const wrist = this._getVec2(hand[0].x, hand[0].y);
    const fingers = [8, 12, 16, 20];
    let extended = true;
    for (const f of fingers) {
      if (this._getVec2(hand[f].x, hand[f].y).distanceTo(wrist) < 0.15) extended = false;
    }
    return extended && this.isHandOpen(hand);
  }


  getHandAngle(hand) {
    return Math.atan2(hand[5].y - hand[0].y, hand[5].x - hand[0].x);
  }

  isHandOpen(hand) {
    const aperture = this.calculateAperture(hand);
    return aperture > 0.20; 
  }


  getHandMidpointScreen(hand) {
    // Anchor Point: Index Finger Tip (matches the visual cursor in HandTracker)
    // Using palm center caused raycasting misses because the user aims with the visual dot
    const p8 = hand[8];
    const x = (1 - p8.x) * this.canvas.width;
    const y = p8.y * this.canvas.height;
    return this._getVec2(x, y);
  }


  releaseAll() {
    if (this.isDrawing) {
      eventBus.emit('gesture:draw_end', { x: 0, y: 0 });
      this.isDrawing = false;
    }
    if (this.isDragging) {
      this.emitMouseEvent('mouseup', 0, 0);
      this.isDragging = false;
    }
    this.lastOrbitPos = null;
    this.lastAperture = null;
    this.isLocked = false;
  }

  emitMouseEvent(type, ndcX, ndcY, isDragging = true) {
    const rect = this.canvas.getBoundingClientRect();
    const clientX = (ndcX + 1) / 2 * rect.width + rect.left;
    const clientY = -(ndcY - 1) / 2 * rect.height + rect.top;

    const eventInit = {
      clientX: clientX,
      clientY: clientY,
      button: 0,
      bubbles: true,
      cancelable: true,
    };

    const mouseEvent = new MouseEvent(type, eventInit);
    this.canvas.dispatchEvent(mouseEvent);
  }
}
