import * as THREE from 'three';
import * as ComponentLibrary from '../engine/ComponentLibrary.js';

const materials = ComponentLibrary.createDefaultMaterials();

export const SpacecraftLibrary = [
  {
    id: 'fuselage',
    name: 'Main Fuselage',
    category: 'Structural',
    icon: 'cylinder',
    create: (params = {}) => ComponentLibrary.buildFuselage(params, materials)
  },
  {
    id: 'noseCone',
    name: 'Nose Cone',
    category: 'Structural',
    icon: 'triangle',
    create: (params = {}) => ComponentLibrary.buildNoseCone(params, materials)
  },
  {
    id: 'engineCluster',
    name: 'Engine Cluster',
    category: 'Propulsion',
    icon: 'nozzle',
    create: (params = {}) => ComponentLibrary.buildEngineCluster(params, materials)
  },
  {
    id: 'rcsArray',
    name: 'RCS Thrusters',
    category: 'Propulsion',
    icon: 'cube',
    create: (params = {}) => ComponentLibrary.buildRCSArray(params, materials)
  },
  {
    id: 'finSet',
    name: 'Stabilizer Fins',
    category: 'Aerodynamic',
    icon: 'triangle-up',
    create: (params = {}) => ComponentLibrary.buildFinSet(params, materials)
  },
  {
    id: 'wings',
    name: 'Delta Wings',
    category: 'Aerodynamic',
    icon: 'triangle',
    create: (params = {}) => ComponentLibrary.buildWings(params, materials)
  },
  {
    id: 'solarArrays',
    name: 'Solar Array',
    category: 'Systems',
    icon: 'box',
    create: (params = {}) => ComponentLibrary.buildSolarArrays(params, materials)
  },
  {
    id: 'antennaArray',
    name: 'Antenna Array',
    category: 'Systems',
    icon: 'dome',
    create: (params = {}) => ComponentLibrary.buildAntennaArray(params, materials)
  },
  {
    id: 'landingLegs',
    name: 'Landing Legs',
    category: 'Landing',
    icon: 'cylinder-tall',
    create: (params = {}) => ComponentLibrary.buildLandingLegs(params, materials)
  },
  {
    id: 'dockingPort',
    name: 'Docking Port',
    category: 'Interface',
    icon: 'circle',
    create: (params = {}) => ComponentLibrary.buildDockingPort(params, materials)
  },
  {
    id: 'adaptiveHull',
    name: 'Adaptive Hull',
    category: 'Structural',
    icon: 'activity',
    create: (params = {}, curve = null) => {
      if (curve) return ComponentLibrary.buildAdaptiveHull(curve, params, materials);
      return ComponentLibrary.buildFuselage(params, materials);
    }
  }
];


export function getCategories() {
  const cats = new Set();
  SpacecraftLibrary.forEach(item => cats.add(item.category));
  return Array.from(cats);
}

export function getComponentsByCategory(category) {
  return SpacecraftLibrary.filter(item => item.category === category);
}

export function createComponent(id, params = {}, curve = null) {
  const template = SpacecraftLibrary.find(item => item.id === id);
  if (!template) return null;
  
  // If we have a curve and it's a structural element, use adaptive building
  if (curve && (id === 'fuselage' || id === 'adaptiveHull')) {
     return ComponentLibrary.buildAdaptiveHull(curve, params, materials);
  }
  
  return template.create(params);
}


