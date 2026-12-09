/**
 * AnimationTimeline - Keyframe-based animation system for scene objects
 */
import * as THREE from 'three';
import { eventBus } from '../utils/EventBus.js';

export class AnimationTimeline {
  constructor(sceneManager) {
    this.sceneManager = sceneManager;
    this.isPlaying = false;
    this.currentTime = 0;
    this.duration = 10; // Total timeline duration in seconds
    this.keyframes = new Map(); // ObjectId -> { times: [], positions: [], rotations: [], scales: [] }
    this.objectCache = new Map();
    
    // UI Elements
    this.progressBar = document.getElementById('timeline-progress');
    if (this.progressBar) this.progressBar.style.transformOrigin = 'left';
    this.timeDisplay = document.getElementById('time-display');
    this.playBtn = document.getElementById('btn-play-anim');
    
    this.setupEvents();
  }

  setupEvents() {
    if (this.playBtn) {
      this.playBtn.addEventListener('click', () => this.togglePlayback());
    }
    
    eventBus.on('timeline:add_keyframe', () => this.recordKeyframe());
  }

  togglePlayback() {
    this.isPlaying = !this.isPlaying;
    if (this.playBtn) {
      this.playBtn.textContent = this.isPlaying ? '⏸ Pause' : '▶ Play';
      if (this.isPlaying) this.playBtn.classList.add('active');
      else this.playBtn.classList.remove('active');
    }
    
    // If reached end, loop back
    if (this.isPlaying && this.currentTime >= this.duration) {
      this.currentTime = 0;
    }
  }

  recordKeyframe() {
    // Record current state of selected object, or all objects if none selected
    const objectsToRecord = this.sceneManager.selectionManager.selected 
      ? [this.sceneManager.selectionManager.selected] 
      : this.sceneManager.getSceneObjects();
      
    if (objectsToRecord.length === 0) return;

    objectsToRecord.forEach(obj => {
      // Ensure object has ID
      if (!obj.uuid) return;
      
      if (!this.keyframes.has(obj.uuid)) {
        this.keyframes.set(obj.uuid, {
          times: [],
          positions: [],
          rotations: [],
          scales: []
        });
      }
      
      const track = this.keyframes.get(obj.uuid);
      
      // Look for existing keyframe at this time (within small epsilon)
      const existingIdx = track.times.findIndex(t => Math.abs(t - this.currentTime) < 0.1);
      
      if (existingIdx !== -1) {
        // Overwrite
        track.positions[existingIdx] = obj.position.clone();
        track.rotations[existingIdx] = obj.quaternion.clone();
        track.scales[existingIdx] = obj.scale.clone();
      } else {
        // Add new and sort
        track.times.push(this.currentTime);
        track.positions.push(obj.position.clone());
        track.rotations.push(obj.quaternion.clone());
        track.scales.push(obj.scale.clone());
        
        // Simple bubble sort to keep arrays aligned by time
        for(let i=track.times.length-1; i>0; i--) {
          if(track.times[i] < track.times[i-1]) {
            // Swap time
            let tmpT = track.times[i]; track.times[i] = track.times[i-1]; track.times[i-1] = tmpT;
            // Swap pos
            let tmpP = track.positions[i]; track.positions[i] = track.positions[i-1]; track.positions[i-1] = tmpP;
            // Swap rot
            let tmpR = track.rotations[i]; track.rotations[i] = track.rotations[i-1]; track.rotations[i-1] = tmpR;
            // Swap scale
            let tmpS = track.scales[i]; track.scales[i] = track.scales[i-1]; track.scales[i-1] = tmpS;
          } else {
            break;
          }
        }
      }
    });

    this.updateTimelineUI();
    eventBus.emit('epsilon:speak', "Animation frame recorded.");
  }

  update(dt) {
    if (!this.isPlaying) return;

    this.currentTime += dt;
    
    // Stop at end
    if (this.currentTime >= this.duration) {
      this.currentTime = this.duration;
      this.togglePlayback();
    }

    this.applyInterpolation();
    this.updateTimelineUI();
  }

  invalidateCache() {
    this.objectCache.clear();
  }

  applyInterpolation() {
    this.keyframes.forEach((track, uuid) => {
      // Find object
      let obj = this.objectCache.get(uuid);
      if (!obj) {
        this.sceneManager.scene.traverse(child => {
          if (child.uuid === uuid) obj = child;
        });
        if (obj) this.objectCache.set(uuid, obj);
      }
      if (!obj) return;
      
      // Need at least 2 keyframes to interpolate
      if (track.times.length < 2) {
        // If only 1, just snap to it
        if(track.times.length === 1) {
          obj.position.copy(track.positions[0]);
          obj.quaternion.copy(track.rotations[0]);
          obj.scale.copy(track.scales[0]);
        }
        return;
      }

      // Find surrounding keyframes
      let t1Idx = 0;
      while (t1Idx < track.times.length - 1 && track.times[t1Idx + 1] <= this.currentTime) {
        t1Idx++;
      }
      
      // If we are past the last keyframe, hold last pose
      if (t1Idx >= track.times.length - 1 && this.currentTime >= track.times[track.times.length-1]) {
        const last = track.times.length - 1;
        obj.position.copy(track.positions[last]);
        obj.quaternion.copy(track.rotations[last]);
        obj.scale.copy(track.scales[last]);
        return;
      }

      const t2Idx = t1Idx + 1;
      const t1 = track.times[t1Idx];
      const t2 = track.times[t2Idx];
      
      // Calculate normalized progress between the two keyframes
      let progress = 0;
      if (this.currentTime < t1) progress = 0; // hold first
      else progress = (this.currentTime - t1) / (t2 - t1);
      
      // Apply smoothstep or cubic easing
      progress = progress * progress * (3 - 2 * progress); // smoothstep

      // Interpolate Position
      obj.position.lerpVectors(track.positions[t1Idx], track.positions[t2Idx], progress);
      
      // Interpolate Rotation (Slerp)
      obj.quaternion.slerpQuaternions(track.rotations[t1Idx], track.rotations[t2Idx], progress);
      
      // Interpolate Scale
      obj.scale.lerpVectors(track.scales[t1Idx], track.scales[t2Idx], progress);
    });
  }

  updateTimelineUI() {
    if (this.progressBar) {
      this.progressBar.style.transform = `scaleX(${this.currentTime / this.duration})`;
    }
    if (this.timeDisplay) {
      const minutes = Math.floor(this.currentTime / 60);
      const seconds = Math.floor(this.currentTime % 60);
      const ms = Math.floor((this.currentTime % 1) * 100);
      this.timeDisplay.textContent = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
    }
  }
}
