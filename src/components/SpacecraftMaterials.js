/**
 * Spacecraft Materials - Material definitions for components
 */
import * as THREE from 'three';

export const Materials = {
  // Holographic blue wireframe
  HoloWireframe: new THREE.MeshBasicMaterial({
    color: 0x00d4ff,
    wireframe: true,
    transparent: true,
    opacity: 0.6,
    side: THREE.DoubleSide
  }),

  // Blue glass/forcefield
  HoloGlass: new THREE.MeshPhysicalMaterial({
    color: 0x00aaff,
    metalness: 0.1,
    roughness: 0.1,
    transmission: 0.9,
    transparent: true,
    opacity: 1,
    side: THREE.DoubleSide,
    emissive: 0x002244,
    emissiveIntensity: 0.5,
  }),

  // Solid dark metal (fuselage/structure base)
  TitaniumPlate: new THREE.MeshStandardMaterial({
    color: 0x8899aa,
    metalness: 0.8,
    roughness: 0.4,
  }),

  // Dark armor plating
  CarbonFiber: new THREE.MeshStandardMaterial({
    color: 0x222222,
    metalness: 0.6,
    roughness: 0.7,
  }),

  // Glowing accents (engines, engines)
  NeonAccent: new THREE.MeshBasicMaterial({
    color: 0xff00ff,
  }),

  // Heat resistant tiles
  CeramicTile: new THREE.MeshStandardMaterial({
    color: 0xddeeff,
    metalness: 0.1,
    roughness: 0.9,
  }),

  // Cockpit glass
  CanopyGlass: new THREE.MeshPhysicalMaterial({
    color: 0x000000,
    metalness: 0.9,
    roughness: 0.05,
    transmission: 0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.1,
  }),
};

// Helper to apply materials based on geometry type
export function applyMaterial(mesh, type, isHolographic = false) {
  if (isHolographic) {
    mesh.material = Materials.HoloWireframe;
    return;
  }

  switch(type) {
    case 'fuselage': mesh.material = Materials.TitaniumPlate; break;
    case 'engine_body': mesh.material = Materials.CarbonFiber; break;
    case 'engine_nozzle': mesh.material = Materials.CeramicTile; break;
    case 'wing': mesh.material = Materials.TitaniumPlate; break;
    case 'cockpit': mesh.material = Materials.CanopyGlass; break;
    default: mesh.material = Materials.TitaniumPlate;
  }
}
