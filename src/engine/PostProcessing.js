/**
 * PostProcessing — Bloom, scan lines, chromatic aberration for holographic feel
 * Uses Three.js built-in post-processing
 * Project Dirac-Delta
 */
import * as THREE from 'three';

// Simple bloom-like glow via additive blending overlay
// We avoid heavy EffectComposer dependency and do a lightweight custom approach
export class PostProcessing {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.enabled = true;

    // Create scan-line overlay
    this.scanLineCanvas = null;
    this.createScanLineOverlay();
  }

  createScanLineOverlay() {
    const canvas = document.createElement('canvas');
    canvas.id = 'scanline-overlay';
    canvas.style.cssText = `
      position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
      pointer-events: none; z-index: 5; opacity: 0.1; /* v44.21 Removed mix-blend-mode for performance */
    `;
    document.body.appendChild(canvas);
    this.scanLineCanvas = canvas;
    this.drawScanLines();
  }

  drawScanLines() {
    const canvas = this.scanLineCanvas;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    // Horizontal scan lines
    ctx.fillStyle = 'rgba(0, 212, 255, 0.5)';
    for (let y = 0; y < canvas.height; y += 3) {
      ctx.fillRect(0, y, canvas.width, 1);
    }
  }

  resize() {
    if (this.scanLineCanvas) {
      this.drawScanLines();
    }
  }

  update(dt) {
    // Could animate scan line scroll here if desired
  }

  dispose() {
    if (this.scanLineCanvas) {
      this.scanLineCanvas.remove();
    }
  }
}
