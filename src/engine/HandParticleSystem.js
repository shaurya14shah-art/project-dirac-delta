/**
 * HandParticleSystem - Particle Playground for holographic hand tracking
 */
import * as THREE from 'three';
import { eventBus } from '../utils/EventBus.js';

export class HandParticleSystem {
  constructor(scene, camera, renderer) {
    this.scene = scene;
    this.camera = camera;
    this.canvas = renderer.domElement;
    
    // Severely optimized counts to prevent single-thread JS lag
    this.maxParticles = 1200; 
    this.particleIndex = 0;
    
    // Arrays for tracking particle state
    this.positions = new Float32Array(this.maxParticles * 3);
    this.colors = new Float32Array(this.maxParticles * 3);
    this.lifetimes = new Float32Array(this.maxParticles); // 0.0 to 1.0 (dead)
    this.velocities = new Float32Array(this.maxParticles * 3); // Flattened for performance

    // Object Pooling to eliminate GC pressure
    this._raycaster = new THREE.Raycaster();
    this._plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -4);
    this._vec3 = new THREE.Vector3();
    this._ndc = new THREE.Vector2();
    this._colorBase = new THREE.Color(0x00d4ff);
    this._colorTip = new THREE.Color(0xff00ff);

    this.initGeometry();
    this.activeHands = [];

    eventBus.on('tracker:hands_updated', (data) => {
        this.activeHands = data.smoothed;
    });

    this.isDrawing = false;
    eventBus.on('gesture:drawing_active', (active) => {
        this.isDrawing = active;
    });
  }

  initGeometry() {
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    
    // Create a circular simple texture programmatically
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 32;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0,0,32,32);
    const texture = new THREE.CanvasTexture(canvas);

    this.material = new THREE.PointsMaterial({
      size: 0.12,
      map: texture,
      vertexColors: true,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    this.particles = new THREE.Points(this.geometry, this.material);
    this.particles.name = '__hand_particle_system__';
    this.scene.add(this.particles);
  }

  spawnParticles(hand) {
    if (!hand) return;

    // Convert ALL 21 joints for a full hand aura, unless drawing
    const spawnRate = 1; 
    
    for (let j = 0; j < 21; j++) {
      // If drawing, only spawn from pointer tip (Joint 8)
      if (this.isDrawing && j !== 8) continue;

      const isTip = [4, 8, 12, 16, 20].includes(j);
      const isBase = [0, 1, 5, 9, 13, 17].includes(j);
      const radSpread = isTip ? 0.01 : (isBase ? 0.1 : 0.05); 
      const color = isTip ? this._colorTip : this._colorBase;

      // Convert Screen NDC to 3D world space
      this._ndc.set((hand[j].x * -2) + 1, -(hand[j].y * 2) + 1);
      this._raycaster.setFromCamera(this._ndc, this.camera);
      this._raycaster.ray.intersectPlane(this._plane, this._vec3);

      for (let k = 0; k < spawnRate; k++) {
        const pIdx = this.particleIndex;
        const offset = pIdx * 3;
        
        // Jitter origin
        this.positions[offset] = this._vec3.x + (Math.random()-0.5) * radSpread;
        this.positions[offset + 1] = this._vec3.y + (Math.random()-0.5) * radSpread;
        this.positions[offset + 2] = this._vec3.z + (Math.random()-0.5) * radSpread;
        
        this.colors[offset] = color.r;
        this.colors[offset + 1] = color.g;
        this.colors[offset + 2] = color.b;

        this.lifetimes[pIdx] = 1.0;
        
        this.velocities[offset] = (Math.random()-0.5) * 0.05;
        this.velocities[offset + 1] = Math.random() * 0.2;
        this.velocities[offset + 2] = (Math.random()-0.5) * 0.05;

        this.particleIndex = (this.particleIndex + 1) % this.maxParticles;
      }
    }
  }

  update(dt) {
    // HARD ZEN MODE: Completely stop particle processing during drawing to kill lag
    if (this.isDrawing) {
      if (this.particles.visible) this.particles.visible = false;
      return;
    }
    
    if (!this.particles.visible) this.particles.visible = true;

    if (this.activeHands) {
      for (const hand of this.activeHands) {
        this.spawnParticles(hand);
      }
    }

    const pos = this.positions;
    const col = this.colors;
    const vel = this.velocities;
    const life = this.lifetimes;

    for (let i = 0; i < this.maxParticles; i++) {
      if (life[i] > 0) {
        life[i] -= dt * 2.0; // Slightly slower decay

        if (life[i] > 0) {
          const offset = i * 3;
          pos[offset] += vel[offset] * dt;
          pos[offset + 1] += vel[offset + 1] * dt;
          pos[offset + 2] += vel[offset + 2] * dt;
          
          const fade = 0.96;
          col[offset] *= fade;
          col[offset + 1] *= fade;
          col[offset + 2] *= fade;
        } else {
          const offset = i * 3;
          pos[offset] = pos[offset + 1] = pos[offset + 2] = 999999;
        }
      }
    }

    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
  }
}
