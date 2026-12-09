import * as THREE from 'three';
import { eventBus } from '../utils/EventBus.js';

/**
 * LatticeCore - The visual "brain" of Agent Epsilon
 * A Three.js based circular lattice structure that reacts to thinking states.
 */
export class LatticeCore {
  constructor(container) {
    this.container = container;
    this.isThinking = false;
    this.pulseFactor = 1.0;
    this.rotationSpeed = 0.005;
    this.running = true;
    
    this.initScene();
    this.createLattice();
    this.bindEvents();
    this.animate();
  }

  initScene() {
    this.width = this.container.clientWidth || 900;
    this.height = this.container.clientHeight || 900;
    
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, this.width / this.height, 0.1, 1000);
    this.camera.position.z = 12; /* MINIATURE CORE DEPTH */
    
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false }); // v44.21: Disabled antialias for speed
    this.renderer.setSize(300, 300);
    this.renderer.setPixelRatio(1); // v44.21: Hardcoded to 1 for massive performance boost
    this.container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = 'block';
    
    // Initial resize trigger for massive scaling
    setTimeout(() => this.handleResize(), 500);
    
    // FORCE INITIAL RENDER
    this.renderer.render(this.scene, this.camera);
  }

  createLattice() {
    this.group = new THREE.Group();
    
    // 1. NEURAL TORUS CORE (v17.0 - Simplified Ring)
    const ringGeo = new THREE.TorusGeometry(2.5, 0.4, 24, 60); 
    const ringMat = new THREE.MeshPhongMaterial({
      color: 0xffffff,
      wireframe: true,
      transparent: true,
      opacity: 0.8,
      emissive: 0xffffff,
      emissiveIntensity: 0.8,
      blending: THREE.AdditiveBlending
    });
    this.ring = new THREE.Mesh(ringGeo, ringMat);
    this.group.add(this.ring);

    // 2. OUTER LATTICE SHELL (v17.0 - Proportional)
    const shellGeo = new THREE.IcosahedronGeometry(4.5, 1);
    const shellMat = new THREE.MeshPhongMaterial({
      color: 0xffffff,
      wireframe: true,
      transparent: true,
      opacity: 0.2,
      emissive: 0xffffff,
      emissiveIntensity: 0.2,
      blending: THREE.AdditiveBlending
    });
    this.shell = new THREE.Mesh(shellGeo, shellMat);
    this.group.add(this.shell);

    // 2. NEURAL NEBULA (v15.0 - Volumetric 'Cloudy' Effect)
    const nebulaGeo = new THREE.BufferGeometry();
    const nebulaCount = 3500;
    const nebulaPos = new Float32Array(nebulaCount * 3);
    for (let i = 0; i < nebulaCount * 3; i++) {
      nebulaPos[i] = (Math.random() - 0.5) * 8.0; // Reduced radius 4.0
    }
    nebulaGeo.setAttribute('position', new THREE.BufferAttribute(nebulaPos, 3));
    
    const nebulaMat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.04,
      transparent: true,
      opacity: 0.2,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.nebula = new THREE.Points(nebulaGeo, nebulaMat);
    this.group.add(this.nebula);
    
    this.scene.add(this.group);
    
    // 3. Simple Light Sync
    const light = new THREE.PointLight(0xffffff, 15, 40);
    light.position.set(5, 5, 10);
    this.scene.add(light);
    
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
    this.scene.add(ambientLight);
  }

  bindEvents() {
    eventBus.on('epsilon:thinking_start', () => {
      this.isThinking = true;
      this.rotationSpeed = 0.02;
    });
    
    eventBus.on('epsilon:thinking_stop', () => {
      this.isThinking = false;
      this.rotationSpeed = 0.005;
    });
    
    eventBus.on('epsilon:command', (text) => {
      // Point Flux: Subtle expansion on command
      this.triggerExpansionPulse(1.5);
    });
    
    eventBus.on('epsilon:deploy_dirac', () => {
      this.triggerExpansionPulse();
    });

    eventBus.on('mode:switch_dirac', () => this.pause());
    eventBus.on('mode:switch_epsilon', () => this.resume());

    let resizeTimeout;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimeout);
      resizeTimeout = setTimeout(() => this.handleResize(), 150);
    });
  }

  pause() {
    this.running = false;
  }

  resume() {
    if (!this.running) {
      this.running = true;
      this.animate(performance.now());
    }
  }

  triggerExpansionPulse() {
    // Large expansion pulse when project deploys
    const tl = { value: this.group.scale.x };
    const targetScale = 2.5;
    
    // Simple manual lerp for pulse
    let start = performance.now();
    const duration = 1000;
    
    const pulseAnimate = (time) => {
      const elapsed = time - start;
      const progress = Math.min(elapsed / duration, 1);
      const ease = 1 - Math.pow(1 - progress, 3); // ease out cubic
      
      const s = 1 + (targetScale - 1) * Math.sin(progress * Math.PI);
      this.group.scale.set(s, s, s);
      
      if (progress < 1) requestAnimationFrame(pulseAnimate);
      else this.group.scale.set(1, 1, 1);
    };
    requestAnimationFrame(pulseAnimate);
  }

  morphKnot(p, q) {
    // Deprecated in favor of Point Sphere
  }

  handleResize() {
    this.width = this.container.clientWidth;
    this.height = this.container.clientHeight;
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height);
  }

  animate(timestamp = performance.now()) {
    if (!this.running) return;
    requestAnimationFrame((ts) => this.animate(ts));
    
    if (this.group) {
      this.group.rotation.y += this.rotationSpeed * 0.3; // Slower, calm rotation
      this.group.rotation.z += this.rotationSpeed * 0.1;
    }
    
    // CONSTANT NEURAL MOVEMENT (Nebula Drift & Lattice Flux)
    const now = timestamp;
    const basePulse = 1.0 + Math.sin(now * 0.0008) * 0.02; // Ultra-slow breathing
    
    if (this.ring) {
      this.ring.rotation.x += 0.002;
      this.ring.rotation.y += 0.001;
    }
    
    if (this.shell) {
      this.shell.rotation.y -= 0.0006;
      this.shell.rotation.z += 0.0015;
    }
    
    if (this.nebula) {
      this.nebula.rotation.y -= 0.0004;
    }

    // Thinking State (Calm breathing)
    if (this.isThinking) {
      this.pulseFactor = basePulse + Math.sin(now * 0.003) * 0.06;
      if (this.group) this.group.scale.set(this.pulseFactor, this.pulseFactor, this.pulseFactor);
      if (this.ring) this.ring.material.emissiveIntensity = 1.0 + Math.sin(now * 0.004) * 0.4;
    } else {
      if (this.group) this.group.scale.set(basePulse, basePulse, basePulse);
      if (this.ring) this.ring.material.emissiveIntensity = 0.8;
    }
    
    this.renderer.render(this.scene, this.camera);
  }
}
