/**
 * SceneManager — Core Three.js scene, renderer, camera, lighting, ambient particles
 * Project Dirac-Delta
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HolographicGrid } from './HolographicGrid.js';
import { SelectionManager } from './SelectionManager.js';
import { PostProcessing } from './PostProcessing.js';
import { eventBus } from '../utils/EventBus.js';
import { forge, disposeForged, tickForge } from './holo/Forge.js';

export class SceneManager {
  constructor(container) {
    this.container = container;
    this.lastTime = 0;
    this.particles = null;

    this.initRenderer();
    this.initScene();
    this.initCamera();
    this.initLighting();
    this.initControls();
    this.initGrid();
    this.initParticles();
    this.initSelection();
    this.initPostProcessing();

    // Hand Aura implementation (DISABLED for clean engineering)
    this.handParticles = null;

    this.onResize();

    this.isZenMode = false;
    eventBus.on('gesture:drawing_active', (active) => {
      this.isZenMode = active;
    });
  }

  initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(1); // v44.21: Hardcoded to 1 for massive performance boost
    this.renderer.setClearColor(0x000000, 0); // Fully transparent for AR
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.5; // v44.3: Brightness boost
    this.container.appendChild(this.renderer.domElement);
  }

  initScene() {
    this.scene = new THREE.Scene();
  }

  initCamera() {
    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.1,
      1000
    );
    this.camera.position.set(15, 12, 25);
    this.camera.lookAt(0, 1, 0);
  }

  initLighting() {
    // Ambient - v44.3: Doubled intensity for better visibility
    const ambient = new THREE.AmbientLight(0x4a6a8a, 1.2);
    this.scene.add(ambient);

    // Main directional light
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
    dirLight.position.set(10, 20, 10);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(2048, 2048);
    this.scene.add(dirLight);

    // Rim light (cyan accent)
    const rimLight = new THREE.DirectionalLight(0x00d4ff, 0.6);
    rimLight.position.set(-10, 5, -10);
    this.scene.add(rimLight);

    // Hemisphere light - v44.3: Added for soft fill
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x081020, 0.8);
    this.scene.add(hemiLight);
  }

  initControls() {
    this.orbitControls = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbitControls.enableDamping = true;
    this.orbitControls.dampingFactor = 0.08;
    this.orbitControls.maxPolarAngle = Math.PI * 0.85;
    this.orbitControls.minDistance = 2;
    this.orbitControls.maxDistance = 50;
    this.orbitControls.target.set(0, 1, 0);

    // Open-Hand camera orbital control
    eventBus.on('camera:orbit', (data) => {
      // Sensitivity multiplier for NDC to radians - Increased for better responsiveness
      const speed = 3.5; 
      
      // Update azimuthal (left/right) and polar (up/down) angles using the built-in OrbitControls methods
      const newAzimuth = this.orbitControls.getAzimuthalAngle() - data.deltaX * speed;
      let newPolar = this.orbitControls.getPolarAngle() + data.deltaY * speed;
      
      // Clamp polar angle
      newPolar = Math.max(0.1, Math.min(newPolar, this.orbitControls.maxPolarAngle));
      
      // We can directly change the camera spherical coordinates that OrbitControls uses, 
      // but the cleanest way is often rotating the camera position around target, or let OrbitControls do it.
      // Wait, OrbitControls gets angles from camera position. If we manually update camera position it takes over.
      
      // OrbitControls does not have a simple setAzimuthalAngle API doing the rotation directly, 
      // but we can rotate camera around target manually, and OrbitControls will pick it up on its next update().
      const offset = new THREE.Vector3().subVectors(this.camera.position, this.orbitControls.target);
      const spherical = new THREE.Spherical().setFromVector3(offset);
      
      spherical.theta -= data.deltaX * speed;
      spherical.phi += data.deltaY * speed;
      spherical.phi = Math.max(this.orbitControls.minPolarAngle || 0, Math.min(spherical.phi, this.orbitControls.maxPolarAngle || Math.PI));
      
      offset.setFromSpherical(spherical);
      this.camera.position.copy(this.orbitControls.target).add(offset);
      this.camera.lookAt(this.orbitControls.target);
    });

    // Zoom Camera (Fist to Palm)
    eventBus.on('camera:zoom', (data) => {
      // Zoom sensitivity - Increased for snappier focal adjustment
      const zoomSpeed = 0.8;
      const zoomDelta = data.delta * zoomSpeed;
      
      // Moving camera closer or further from the target
      const offset = new THREE.Vector3().subVectors(this.camera.position, this.orbitControls.target);
      const dist = offset.length();
      
      // INVERTED: Aperture Up (opening hand) = dist increase = Zoom Out
      // Aperture Down (closing hand) = dist decrease = Zoom In
      let newDist = dist + zoomDelta; 
      newDist = Math.max(this.orbitControls.minDistance, Math.min(newDist, this.orbitControls.maxDistance));
      
      offset.setLength(newDist);
      this.camera.position.copy(this.orbitControls.target).add(offset);
      this.camera.lookAt(this.orbitControls.target);
    });
    // Pan Camera (Move Workspace)
    eventBus.on('camera:pan', (data) => {
      // Pan sensitivity - Increased to match rotation responsiveness
      const panSpeed = 25.0;
      
      const offset = new THREE.Vector3();
      const element = this.renderer.domElement;
      
      // Get camera axes for relative movement
      const vLeft = new THREE.Vector3(-1, 0, 0).applyQuaternion(this.camera.quaternion);
      const vUp = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
      
      vLeft.multiplyScalar(data.deltaX * panSpeed);
      vUp.multiplyScalar(data.deltaY * panSpeed);
      
      offset.add(vLeft).add(vUp);
      
      this.camera.position.add(offset);
      this.orbitControls.target.add(offset);
      this.orbitControls.update();
    });
  }

  initGrid() {
    this.grid = new HolographicGrid(this.scene);
  }

  initParticles() {
    const count = 300;
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(count * 3);
    const alphas = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 40;
      positions[i * 3 + 1] = Math.random() * 15;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 40;
      alphas[i] = Math.random();
    }

    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('alpha', new THREE.BufferAttribute(alphas, 1));

    const material = new THREE.PointsMaterial({
      color: 0x00d4ff,
      size: 0.05,
      transparent: true,
      opacity: 0.0, // Hidden for AR
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    this.particles = new THREE.Points(geometry, material);
    this.particles.name = '__ambient_particles__';
    this.scene.add(this.particles);
  }

  initSelection() {
    this.selectionManager = new SelectionManager(this.scene, this.camera, this.renderer);
  }

  initPostProcessing() {
    this.postProcessing = new PostProcessing(this.renderer, this.scene, this.camera);
  }

  onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (this.postProcessing) this.postProcessing.resize();
  }

  addObject(obj) {
    obj.userData.selectable = true;
    
    // v45.0: STARK HOLOGRAPHIC CONVERSION
    // Convert all incoming meshes to glowing wireframes + point clouds
    const starkMaterial = new THREE.MeshStandardMaterial({
      color: 0x00d4ff,
      emissive: 0x00d4ff,
      emissiveIntensity: 0.2,
      transparent: true,
      opacity: 0.15,
      wireframe: false,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    
    const wireframeMaterial = new THREE.LineBasicMaterial({
      color: 0x00d4ff,
      transparent: true,
      opacity: 0.2,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    
    const pointMaterial = new THREE.PointsMaterial({
      color: 0x00ffff,
      size: 0.05,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    obj.traverse((child) => {
      if (child.isMesh && !child.userData.isHoloProcessed) {
        child.userData.isHoloProcessed = true;
        
        // 1. Add Holographic Shell Overlay (Keep original realistic material!)
        const shell = new THREE.Mesh(child.geometry, starkMaterial);
        shell.userData.isHoloProcessed = true;
        child.add(shell);
        
        // 2. Add Wireframe Overlay
        const edges = new THREE.EdgesGeometry(child.geometry);
        const line = new THREE.LineSegments(edges, wireframeMaterial);
        child.add(line);
        
        // 3. Add Point Cloud Overlay (Vertices)
        const points = new THREE.Points(child.geometry, pointMaterial);
        child.add(points);
      }
    });

    this.scene.add(obj);
    eventBus.emit('scene:objectAdded', { object: obj });
  }

  /**
   * Build a parametric part and place it in the workspace.
   *
   * Deliberately NOT routed through `addObject`, which wraps meshes in the
   * HUD's own holographic shell/wireframe/point overlays. Forged parts arrive
   * already carrying their own hologram materials from AGENT FORGE, and
   * layering the two produced a muddy double image.
   *
   * @param {string} formId  e.g. 'ring', 'shell', 'dome', 'truss', 'impeller'
   * @param {object} params  dimensions; anything missing takes the form default
   */
  forgePart(formId, params = {}, placement = {}) {
    const { group, dims, measure, label } = forge(formId, params);

    const p = placement.position || {};
    group.position.set(Number(p.x) || 0, Number(p.y) || 0, Number(p.z) || 0);
    if (placement.scale) group.scale.setScalar(Number(placement.scale) || 1);
    group.userData.isForged = true;
    group.userData.form = formId;
    group.userData.dims = dims;

    this.scene.add(group);
    this.forged = this.forged || [];
    this.forged.push(group);
    eventBus.emit('scene:objectAdded', { object: group });
    return { label, dims, measure, id: group.uuid };
  }

  /**
   * Build a part as a LIVE PREVIEW, replacing whatever was previewed before.
   *
   * The editor rebuilds on every slider movement, so this has to dispose the
   * old geometry each time — a parametric editor that leaks a mesh per frame
   * of dragging will bring the GPU down inside a minute.
   */
  forgePreview(formId, params = {}) {
    const { group, dims, measure, label } = forge(formId, params);
    if (this.preview) {
      this.scene.remove(this.preview);
      disposeForged(this.preview);
    }
    // Keep the placement of the part being edited, so tuning a dimension does
    // not make it jump back to the origin.
    if (this.preview) group.position.copy(this.preview.position);
    group.userData.isForged = true;
    group.userData.isPreview = true;
    group.userData.form = formId;
    group.userData.dims = dims;
    this.preview = group;
    this.scene.add(group);
    return { label, dims, measure };
  }

  /** Keep the previewed part: it stops being provisional and stays put. */
  commitPreview() {
    if (!this.preview) return null;
    const g = this.preview;
    g.userData.isPreview = false;
    this.forged = this.forged || [];
    this.forged.push(g);
    this.preview = null;
    eventBus.emit('scene:objectAdded', { object: g });
    return g;
  }

  /** Drop the part being edited without keeping it. */
  discardPreview() {
    if (!this.preview) return;
    this.scene.remove(this.preview);
    disposeForged(this.preview);
    this.preview = null;
  }

  /** Remove forged parts, freeing their buffers. */
  clearForged() {
    this.discardPreview();
    for (const g of this.forged || []) {
      this.scene.remove(g);
      disposeForged(g);
    }
    const n = (this.forged || []).length;
    this.forged = [];
    return n;
  }

  // v45.0: Tony Stark Exploded View Functionality
  explodeModel(obj, expand = true) {
    const explosionFactor = 2.5;
    obj.traverse((child) => {
      if (child.isMesh && !child.userData.isBaseModel) {
        if (!child.userData.originalPosition) {
          child.userData.originalPosition = child.position.clone();
        }
        
        const targetPos = expand 
          ? child.userData.originalPosition.clone().multiplyScalar(explosionFactor)
          : child.userData.originalPosition.clone();
          
        // Simple animation (could be lerped in update loop, but we just set it for now)
        child.position.copy(targetPos);
      }
    });
  }

  removeObject(obj) {
    this.scene.remove(obj);
    eventBus.emit('scene:objectRemoved', { object: obj });
  }

  getSceneObjects() {
    const objects = [];
    this.scene.traverse((obj) => {
      if (obj.userData && (obj.userData.selectable || obj.userData.editable || obj.userData.componentType)) {
        objects.push(obj);
      }
    });
    return objects;
  }

  update() {
    const time = performance.now();
    const now = Date.now();
    const dt = (time - (this.lastTime || time)) / 1000;
    this.lastTime = time;

    // Forged parts are drawn by their own shaders (Fresnel surface + additive
    // blueprint wireframe), which need a clock or they sit there dead.
    tickForge(time / 1000);

    // Update orbit controls
    this.orbitControls.update();

    // Update grid
    if(this.grid && this.grid.mesh) {
      this.grid.update(dt);
    }

    // Animate particles (PAUSED IN ZEN MODE)
    if (this.particles && !this.isZenMode) {
      const positions = this.particles.geometry.attributes.position.array;
      for (let i = 0; i < positions.length; i += 3) {
        positions[i + 1] += Math.sin(now * 0.001 + i) * 0.002;
      }
      this.particles.geometry.attributes.position.needsUpdate = true;
      this.particles.rotation.y += dt * 0.02;
    }

    // Update selection
    this.selectionManager.update();

    // Update post processing
    this.postProcessing.update(dt);

    if (this.handParticles) {
      this.handParticles.update(dt);
    }

    // Render
    this.renderer.render(this.scene, this.camera);
  }

  // Enable/disable orbit controls (disabled during hand tracking manipulation)
  setOrbitEnabled(enabled) {
    this.orbitControls.enabled = enabled;
  }
}
