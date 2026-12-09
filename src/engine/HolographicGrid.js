/**
 * HolographicGrid — Custom animated grid floor with scan wave effects
 * Project Dirac-Delta
 */
import * as THREE from 'three';
import { eventBus } from '../utils/EventBus.js';

const gridVertexShader = `
  varying vec3 vWorldPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const gridFragmentShader = `
  uniform float uTime;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec3 vWorldPos;
  varying vec2 vUv;

  float gridLine(float coord, float width) {
    float d = abs(fract(coord - 0.5) - 0.5);
    return smoothstep(width, width + 0.02, d);
  }

  void main() {
    // Grid lines
    float gx = 1.0 - gridLine(vWorldPos.x, 0.02);
    float gz = 1.0 - gridLine(vWorldPos.z, 0.02);
    float grid = max(gx, gz);

    // Sub-grid (finer)
    float sgx = 1.0 - gridLine(vWorldPos.x * 5.0, 0.03);
    float sgz = 1.0 - gridLine(vWorldPos.z * 5.0, 0.03);
    float subgrid = max(sgx, sgz) * 0.3;

    float totalGrid = max(grid, subgrid);

    // Radial fade
    float dist = length(vWorldPos.xz);
    float radialFade = 1.0 - smoothstep(8.0, 25.0, dist);

    // Scan wave pulse
    float scanWave = smoothstep(0.0, 1.0, 1.0 - abs(dist - mod(uTime * 3.0, 30.0)));
    scanWave *= 0.5;

    // Final color
    float alpha = totalGrid * radialFade * uOpacity + scanWave * radialFade * 0.3;
    vec3 color = uColor + scanWave * vec3(0.2, 0.5, 1.0);

    gl_FragColor = vec4(color, alpha);
  }
`;

export class HolographicGrid {
  constructor(scene) {
    this.scene = scene;
    this.time = 0;
    this.mesh = null;
    this.isPaused = false;
    eventBus.on('gesture:drawing_active', active => this.isPaused = active);
    eventBus.on('tracker:webcam_status', active => {
      if (this.mesh) {
        this.mesh.visible = !active;
      }
      const origin = this.scene.getObjectByName('__origin_marker__');
      if (origin) {
        origin.visible = !active;
      }
    });
    this.create();
  }

  create() {
    const geometry = new THREE.PlaneGeometry(60, 60, 1, 1);
    geometry.rotateX(-Math.PI / 2);

    this.material = new THREE.ShaderMaterial({
      vertexShader: gridVertexShader,
      fragmentShader: gridFragmentShader,
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(0x00d4ff) },
        uOpacity: { value: 0.4 }
      },
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.position.y = -0.01;
    this.mesh.name = '__holographic_grid__';
    this.scene.add(this.mesh);

    // Origin marker
    this.createOriginMarker();
  }

  createOriginMarker() {
    const ringGeom = new THREE.RingGeometry(0.15, 0.2, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x00ffcc,
      transparent: true,
      opacity: 0.6,
      side: THREE.DoubleSide
    });
    const ring = new THREE.Mesh(ringGeom, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    ring.name = '__origin_marker__';
    this.scene.add(ring);
  }

  update(dt) {
    if (this.isPaused) return;
    this.time += dt;
    if (this.material) {
      this.material.uniforms.uTime.value = this.time;
    }
  }
}
