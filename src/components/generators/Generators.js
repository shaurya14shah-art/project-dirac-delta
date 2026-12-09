/**
 * Generators - Procedural generation for basic spacecraft components
 */
import * as THREE from 'three';
import { applyMaterial, Materials } from '../SpacecraftMaterials.js';

export function createFuselage(length = 6, radius = 1, isHolo = false) {
  const group = new THREE.Group();
  group.name = 'Fuselage';
  group.userData = { type: 'fuselage', isHolo };

  // Main body
  const bodyGeom = new THREE.CylinderGeometry(radius, radius, length, 32);
  bodyGeom.translate(0, length/2, 0);
  const body = new THREE.Mesh(bodyGeom);
  applyMaterial(body, 'fuselage', isHolo);
  group.add(body);

  // Nose cone
  const noseGeom = new THREE.ConeGeometry(radius, radius*2, 32);
  noseGeom.translate(0, length + radius, 0);
  const nose = new THREE.Mesh(noseGeom);
  applyMaterial(nose, 'fuselage', isHolo);
  group.add(nose);

  // Align to Z axis (forward)
  group.rotation.x = Math.PI / 2;
  return group;
}

export function createEngine(radius = 0.8, length = 2, isHolo = false) {
  const group = new THREE.Group();
  group.name = 'Engine';
  group.userData = { type: 'engine', isHolo };

  // Engine Body
  const bodyGeom = new THREE.CylinderGeometry(radius, radius*0.8, length*0.6, 16);
  bodyGeom.translate(0, length*0.3, 0);
  const body = new THREE.Mesh(bodyGeom);
  applyMaterial(body, 'engine_body', isHolo);
  group.add(body);

  // Nozzle (bell shape approximated with LatheGeometry or simple cylinder points)
  const points = [];
  for(let i=0; i<=10; i++) {
    const t = i/10;
    const r = radius*0.8 + Math.pow(t, 2) * radius * 0.5;
    points.push(new THREE.Vector2(r, -t * length * 0.4));
  }
  const nozzleGeom = new THREE.LatheGeometry(points, 32);
  const nozzle = new THREE.Mesh(nozzleGeom);
  applyMaterial(nozzle, 'engine_nozzle', isHolo);
  group.add(nozzle);

  // Inner glow (static)
  if(!isHolo) {
    const glowGeom = new THREE.CircleGeometry(radius*0.6, 16);
    glowGeom.rotateX(Math.PI/2);
    glowGeom.translate(0, -length*0.3, 0);
    const glow = new THREE.Mesh(glowGeom, Materials.NeonAccent);
    group.add(glow);
  }

  // Align
  group.rotation.x = Math.PI/2;
  return group;
}

export function createWing(span = 5, chord = 2, sweep = 1.5, isHolo = false) {
  const group = new THREE.Group();
  group.name = 'Wing';
  group.userData = { type: 'wing', isHolo };

  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(span, -sweep);
  shape.lineTo(span, -sweep - chord*0.5);
  shape.lineTo(0, -chord);
  shape.lineTo(0, 0);

  const extrudeSettings = { depth: 0.1, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: 0.05, bevelThickness: 0.05 };
  const geom = new THREE.ExtrudeGeometry(shape, extrudeSettings);
  geom.center();
  
  const mesh = new THREE.Mesh(geom);
  applyMaterial(mesh, 'wing', isHolo);
  group.add(mesh);

  return group;
}

export function createCockpit(radius = 1.0, isHolo = false) {
  const group = new THREE.Group();
  group.name = 'Cockpit';
  group.userData = { type: 'cockpit', isHolo };

  const geom = new THREE.SphereGeometry(radius, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2);
  // Flatten it slightly
  geom.scale(1, 0.6, 1.2);
  const mesh = new THREE.Mesh(geom);
  applyMaterial(mesh, 'cockpit', isHolo);
  group.add(mesh);

  return group;
}

export function createBooster(radius = 0.5, length = 6, isHolo = false) {
  const group = new THREE.Group();
  group.name = 'Booster';
  group.userData = { type: 'fuselage', isHolo }; // use fuselage styling mostly

  const bodyGeom = new THREE.CylinderGeometry(radius, radius, length, 16);
  bodyGeom.translate(0, length / 2, 0);
  const body = new THREE.Mesh(bodyGeom);
  applyMaterial(body, 'fuselage', isHolo);
  group.add(body);

  const coneGeom = new THREE.ConeGeometry(radius, radius * 1.5, 16);
  coneGeom.translate(0, length + (radius * 0.75), 0);
  const cone = new THREE.Mesh(coneGeom);
  applyMaterial(cone, 'engine_body', isHolo); // darker tip
  group.add(cone);

  group.rotation.x = Math.PI / 2;
  return group;
}
