import * as THREE from 'three';

/**
 * ComponentLibrary - Dirac-Delta Spacecraft Builder Functions
 */

// --- 1. Body Components ---

export function buildFuselage(params, materials, customShape = null) {
  const {
    radiusTop = 0.5,
    radiusBottom = 0.5,
    height = 3.0,
    radialSegments = 32,
    heightSegments = 4,
    stageName = 'main',
  } = params;

  let geo;
  if (customShape) {
    try {
      geo = new THREE.ExtrudeGeometry(customShape, {
        depth: height,
        bevelEnabled: true,
        bevelSegments: 4,
        steps: 4,
        bevelSize: 0.1,
        bevelThickness: 0.1
      });
      geo.center();
      geo.rotateX(-Math.PI / 2); // Rotate Z depth onto the global Y axis matching cylinders
    } catch(e) {
      console.warn("ComponentLibrary: Extrusion topology crash (likely self-intersecting stroke). Dropping to Parametric Hull.");
      geo = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments, heightSegments);
    }
  } else {
    geo = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments, heightSegments);
  }
  const mesh = new THREE.Mesh(geo, materials.hull);
  mesh.name = `fuselage_${stageName}`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData = {
    componentType: 'fuselage',
    componentName: `${stageName} Fuselage`,
    editable: true,
    material: 'hull',
    params,
  };

  const group = new THREE.Group();
  group.name = `fuselageGroup_${stageName}`;
  group.add(mesh);
  return group;
}

/**
 * Adaptive Hull - Extrudes a fuselage-like hull along a 3D path (spline)
 */
export function buildAdaptiveHull(path, params, materials) {
  const {
    radiusTop = 0.5,
    radiusBottom = 0.5,
    radialSegments = 64, // Sharper geometry for industrial feel
    tubularSegments = 128,
  } = params;


  // Custom Tube Geometry that supports tapering (radius interpolation)
  // We'll use a trick: Scale the path vertices or use a custom TubeGeometry-like Lathe
  // For simplicity and compatibility, we'll use a Tube with a constant average radius
  // OR implement a simple custom extrusion if needed.
  // Standard TubeGeometry is a good start for "smooth shapes"
  const avgRadius = (radiusTop + radiusBottom) / 2;
  const geo = new THREE.TubeGeometry(path, tubularSegments, avgRadius, radialSegments, false);
  
  const mesh = new THREE.Mesh(geo, materials.hull);
  mesh.name = 'adaptiveHull';
  mesh.castShadow = true;
  mesh.userData = {
    componentType: 'adaptiveHull',
    componentName: 'Adaptive Structural Hull',
    params
  };

  const group = new THREE.Group();
  group.add(mesh);

  // ADD INDUSTRIAL RIBS (Mechanical Lock Rings)
  const ribCount = 4;
  for (let i = 1; i <= ribCount; i++) {
    const t = i / (ribCount + 1);
    const pos = path.getPointAt(t);
    const tangent = path.getTangentAt(t);
    
    const ribGeo = new THREE.TorusGeometry(avgRadius * 1.05, 0.06, 8, 48);
    const ribMesh = new THREE.Mesh(ribGeo, materials.detail || materials.hull);


    ribMesh.position.copy(pos);
    ribMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), tangent);
    group.add(ribMesh);
  }

  return group;
}



export function buildNoseCone(params, materials, customShape = null) {
  const {
    radius = 0.5,
    height = 1.2,
    radialSegments = 32,
    style = 'cone',
  } = params;

  let geo;
  if (customShape) {
    try {
      geo = new THREE.ExtrudeGeometry(customShape, { depth: height, bevelEnabled: false, steps: 16 });
      geo.center();
      
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
          const zRatio = pos.getZ(i) / height; 
          const scale = 1.0 - zRatio;
          pos.setX(i, pos.getX(i) * scale);
          pos.setY(i, pos.getY(i) * scale);
      }
      geo.computeVertexNormals();
      geo.rotateX(-Math.PI / 2);
    } catch (e) {
      console.warn("ComponentLibrary: Pinch triangulation failed, reverting to generic Nose Cone.");
      geo = new THREE.ConeGeometry(radius, height, radialSegments);
    }
  } else if (style === 'ogive') {
    const pts = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const r = radius * Math.sqrt(1 - (t - 1) ** 2);
      pts.push(new THREE.Vector2(r * (1 - t * 0.05), t * height));
    }
    geo = new THREE.LatheGeometry(pts, radialSegments);
  } else if (style === 'blunt') {
    geo = new THREE.SphereGeometry(radius, radialSegments, 16, 0, Math.PI * 2, 0, Math.PI / 2);
  } else {
    geo = new THREE.ConeGeometry(radius, height, radialSegments);
  }

  const mesh = new THREE.Mesh(geo, materials.hull);
  mesh.name = 'noseCone';
  mesh.castShadow = true;
  mesh.userData = {
    componentType: 'noseCone',
    componentName: `Nose Cone (${style})`,
    editable: true,
    material: 'hull',
    params,
  };

  const group = new THREE.Group();
  group.name = 'noseConeGroup';
  group.add(mesh);
  return group;
}

export function buildPayloadFairing(params, materials) {
  const { radius = 0.55, height = 1.8, radialSegments = 32 } = params;
  const halfGeo = new THREE.CylinderGeometry(radius, radius, height, radialSegments, 1, true, 0, Math.PI);
  const noseTip = new THREE.ConeGeometry(radius, height * 0.5, radialSegments, 1, false, 0, Math.PI);

  const group = new THREE.Group();
  group.name = 'payloadFairing';

  ['portShell', 'stbdShell'].forEach((name, i) => {
    const shell = new THREE.Mesh(halfGeo, materials.hull);
    shell.name = name;
    shell.rotation.y = i * Math.PI;
    shell.userData = { componentType: 'fairing', componentName: name, editable: true, material: 'hull', params };
    group.add(shell);

    const tip = new THREE.Mesh(noseTip, materials.hull);
    tip.name = `${name}_tip`;
    tip.position.y = height / 2 + height * 0.25;
    tip.rotation.y = i * Math.PI;
    group.add(tip);
  });

  return group;
}

// --- 2. Propulsion Components ---

export function buildEngineCluster(params, materials, customShape = null) {
  const {
    count = 1,
    bellRadiusThroat = 0.06,
    bellRadiusExit = 0.15,
    bellHeight = 0.35,
    clusterRadius = 0.0,
    gimbalEnabled = false,
  } = params;

  const group = new THREE.Group();
  group.name = 'engineCluster';
  
  if (customShape) {
    try {
      const plateDepth = 0.15;
      const plateGeo = new THREE.ExtrudeGeometry(customShape, { depth: plateDepth, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02 });
      plateGeo.center();
      plateGeo.rotateX(-Math.PI / 2);
      const plate = new THREE.Mesh(plateGeo, materials.detail || materials.hull);
      plate.position.y = plateDepth / 2;
      group.add(plate);
    } catch(e) {
      console.warn("ComponentLibrary: Enginer cluster plate extrusion failed.");
    }
  }
  
  const bellGeo = new THREE.CylinderGeometry(bellRadiusThroat, bellRadiusExit, bellHeight, 24);

  if (count >= 5) {
    const instanced = new THREE.InstancedMesh(bellGeo, materials.engine, count);
    instanced.name = 'engineBells_instanced';
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      dummy.position.set(Math.cos(angle) * clusterRadius, 0, Math.sin(angle) * clusterRadius);
      dummy.rotation.x = Math.PI;
      dummy.updateMatrix();
      instanced.setMatrixAt(i, dummy.matrix);
    }
    instanced.instanceMatrix.needsUpdate = true;
    group.add(instanced);
  } else {
    for (let i = 0; i < count; i++) {
      const angle = count === 1 ? 0 : (i / count) * Math.PI * 2;
      const bell = new THREE.Mesh(bellGeo, materials.engine);
      bell.name = `engineBell_${i}`;
      bell.position.set(Math.cos(angle) * clusterRadius, 0, Math.sin(angle) * clusterRadius);
      bell.rotation.x = Math.PI;
      bell.userData = {
        componentType: 'engineBell',
        componentName: `Engine Bell ${i + 1}`,
        editable: gimbalEnabled,
        material: 'engine',
        params,
      };
      group.add(bell);
    }
  }

  group.userData.update = function() {
    group.traverse(obj => {
      if (obj.isMesh && obj.material?.emissiveIntensity !== undefined) {
        obj.material.emissiveIntensity = 0.35 + Math.sin(Date.now() * 0.008) * 0.15;
      }
    });
  };

  return group;
}

export function buildRCSArray(params, materials) {
  const { positions = [], thrusterRadius = 0.03, thrusterDepth = 0.06 } = params;
  const group = new THREE.Group();
  group.name = 'rcsArray';
  const geo = new THREE.CylinderGeometry(thrusterRadius * 0.5, thrusterRadius, thrusterDepth, 12);

  positions.forEach((pos, i) => {
    const thruster = new THREE.Mesh(geo, materials.engine);
    thruster.name = `rcs_${i}`;
    thruster.position.set(pos.x, pos.y, pos.z);
    if (pos.rx !== undefined) thruster.rotation.set(pos.rx, pos.ry, pos.rz);
    thruster.userData = {
      componentType: 'rcs',
      componentName: `RCS Thruster ${i + 1}`,
      editable: false,
      material: 'engine',
      params,
    };
    group.add(thruster);
  });

  return group;
}

// --- 3. Aerodynamic Structures ---

export function buildFinSet(params, materials) {
  const {
    count = 4,
    rootChord = 0.5,
    tipChord = 0.2,
    semiSpan = 0.4,
    sweep = 0.15,
    thickness = 0.015,
    attachRadius = 0.5,
  } = params;

  const group = new THREE.Group();
  group.name = 'finSet';
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(rootChord, 0);
  shape.lineTo(rootChord - sweep - (rootChord - tipChord), semiSpan);
  shape.lineTo(rootChord - sweep - (rootChord - tipChord) - tipChord, semiSpan);
  shape.lineTo(0, 0);

  const finGeo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  finGeo.translate(-rootChord / 2, 0, -thickness / 2);

  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const fin = new THREE.Mesh(finGeo, materials.hull);
    fin.name = `fin_${i}`;
    fin.rotation.y = angle;
    fin.position.x = Math.cos(angle) * attachRadius;
    fin.position.z = Math.sin(angle) * attachRadius;
    fin.userData = { componentType: 'fin', componentName: `Fin ${i + 1}`, editable: true, material: 'hull', params };
    group.add(fin);
  }
  return group;
}

export function buildWings(params, materials) {
  const { span = 2.0, rootChord = 1.5, tipChord = 0.4, thickness = 0.08, sweep = 0.8, dihedral = 0.05 } = params;
  const group = new THREE.Group();
  group.name = 'wings';

  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(rootChord, 0);
  shape.lineTo(rootChord - sweep, span / 2);
  shape.lineTo(rootChord - sweep - tipChord, span / 2);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geo.translate(-rootChord * 0.5, 0, -thickness / 2);

  ['port', 'starboard'].forEach((side, i) => {
    const wing = new THREE.Mesh(geo, materials.hull);
    wing.name = `wing_${side}`;
    wing.scale.z = i === 0 ? 1 : -1;
    wing.rotation.x = i === 0 ? -dihedral : dihedral;
    wing.userData = { 
      componentType: 'wing', 
      componentName: `${side.charAt(0).toUpperCase() + side.slice(1)} Wing`, 
      editable: true, 
      material: 'hull', 
      params 
    };
    group.add(wing);
  });
  return group;
}

// --- 4. Landing & Systems ---

export function buildLandingLegs(params, materials) {
  const { count = 4, legLength = 1.2, legRadius = 0.025, footpadRadius = 0.12, attachRadius = 0.5, attachY = -1.0, deployAngle = Math.PI / 4 } = params;
  const group = new THREE.Group();
  group.name = 'landingLegs';
  const legGeo = new THREE.CylinderGeometry(legRadius, legRadius, legLength, 8);
  const padGeo = new THREE.CylinderGeometry(footpadRadius, footpadRadius * 1.2, 0.05, 16);

  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const legGroup = new THREE.Group();
    legGroup.name = `legGroup_${i}`;
    legGroup.position.set(Math.cos(angle) * attachRadius, attachY, Math.sin(angle) * attachRadius);
    legGroup.rotation.z = deployAngle * Math.cos(angle);
    legGroup.rotation.x = deployAngle * Math.sin(angle);

    const leg = new THREE.Mesh(legGeo, materials.hull);
    leg.position.y = -legLength / 2;
    leg.userData = { componentType: 'landingLeg', componentName: `Leg ${i+1}`, material: 'hull', params };
    
    const pad = new THREE.Mesh(padGeo, materials.accent);
    pad.position.y = -legLength;
    pad.userData = { componentType: 'landingLeg', componentName: `Pad ${i+1}`, material: 'accent', params };
    
    legGroup.add(leg, pad);
    group.add(legGroup);
  }
  return group;
}

export function buildSolarArrays(params, materials) {
  const { panelWidth = 2.0, panelHeight = 0.7, panelCount = 2, gapBetween = 0.05, attachY = 0.0, attachSide = 'both' } = params;
  const group = new THREE.Group();
  group.name = 'solarArrays';
  const panelGeo = new THREE.PlaneGeometry(panelWidth, panelHeight, 4, 2);
  const sides = attachSide === 'both' ? ['port', 'stbd'] : [attachSide];

  sides.forEach((side) => {
    const sideGroup = new THREE.Group();
    const xDir = side === 'port' ? -1 : 1;
    for (let p = 0; p < panelCount; p++) {
      const panel = new THREE.Mesh(panelGeo, materials.solar);
      panel.position.set(xDir * (panelWidth / 2 + p * (panelWidth + gapBetween)), attachY, 0);
      panel.userData = { componentType: 'solarArray', componentName: `Solar ${side} ${p+1}`, material: 'solar', params };
      sideGroup.add(panel);
    }
    group.add(sideGroup);
  });

  group.userData.update = function() { group.rotation.y += 0.0001; };
  return group;
}

export function buildAntennaArray(params, materials) {
  const { type = 'dish', dishRadius = 0.4, mastHeight = 0.8, mastRadius = 0.015 } = params;
  const group = new THREE.Group();
  if (type === 'dish') {
    const pts = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      pts.push(new THREE.Vector2(t * dishRadius, t * t * dishRadius * 0.4));
    }
    const dish = new THREE.Mesh(new THREE.LatheGeometry(pts, 32), materials.hull);
    dish.rotation.x = Math.PI;
    dish.userData = { componentType: 'antenna', componentName: 'Dish', material: 'hull', params };
    group.add(dish);
  } else {
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(mastRadius, mastRadius, mastHeight, 6), materials.hull);
    mast.userData = { componentType: 'antenna', componentName: 'Mast', material: 'hull', params };
    group.add(mast);
  }
  return group;
}

export function buildDockingPort(params, materials) {
  const { outerRadius = 0.55, innerRadius = 0.45, collarDepth = 0.2 } = params;
  const group = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry((outerRadius + innerRadius) / 2, (outerRadius - innerRadius) / 2, 8, 32), materials.accent);
  ring.rotation.x = Math.PI / 2;
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(innerRadius, innerRadius, collarDepth, 32, 1, true), materials.hull);
  collar.position.y = -collarDepth / 2;
  group.add(ring, collar);
  return group;
}

// --- 5. Utilities ---

export function createDefaultMaterials() {
  return {
    hull: new THREE.MeshStandardMaterial({ 
      color: 0x0a0a0b, // Deep Stealth Black
      emissive: 0x001133, 
      emissiveIntensity: 0.1,
      metalness: 1.0, 
      roughness: 0.18,
      envMapIntensity: 1.5
    }),
    detail: new THREE.MeshStandardMaterial({
      color: 0x111111,
      metalness: 1.0,
      roughness: 0.1
    }),



    engine: new THREE.MeshStandardMaterial({ 
      color: 0x111111, 
      emissive: 0xff4400, 
      emissiveIntensity: 0.1, 
      metalness: 0.95, 
      roughness: 0.25 
    }),
    solar: new THREE.MeshStandardMaterial({ 
      color: 0x001133, 
      emissive: 0x0066ff, 
      emissiveIntensity: 0.15, 
      metalness: 0.1, 
      roughness: 0.6, 
      side: THREE.DoubleSide 
    }),
    accent: new THREE.MeshStandardMaterial({ 
      color: 0x00d4ff, 
      emissive: 0x00d4ff, 
      emissiveIntensity: 0.3, 
      metalness: 0.7, 
      roughness: 0.2 
    }),
    glass: new THREE.MeshStandardMaterial({ 
      color: 0xccdcff, 
      emissive: 0x224466, 
      emissiveIntensity: 0.1, 
      metalness: 0.1, 
      roughness: 0.1, 
      transparent: true, 
      opacity: 0.3 
    })
  };

  return materials;
}



export function buildAdaptiveWing(path, params, materials, customShape = null) {
  const {
    chord = 0.8,
    thickness = 0.1,
  } = params;

  let geo;
  let useFallback = false;
  if (customShape) {
    try {
      geo = new THREE.ExtrudeGeometry(customShape, {
        extrudePath: path,
        steps: 64,
        bevelEnabled: true,
        bevelThickness: 0.02,
        bevelSize: 0.02
      });
    } catch(e) {
      console.warn("ComponentLibrary: Wing Lofting Triangulation failed, reversing to structural tube.");
      useFallback = true;
    }
  }
  
  if (!customShape || useFallback) {
    geo = new THREE.TubeGeometry(path, 64, chord / 2, 8, false);
  }

  const mesh = new THREE.Mesh(geo, materials.hull);
  if (!customShape || useFallback) {
    mesh.scale.set(1.0, thickness / chord, 1.0); // Flatten Tube fallback
  }

  
  mesh.name = 'adaptiveWing';
  mesh.castShadow = true;
  mesh.userData = { componentType: 'wings' };

  const group = new THREE.Group();
  group.add(mesh);

  // Add panel lines
  const ribCount = 3;
  for (let i = 1; i <= ribCount; i++) {
    const t = i / (ribCount + 1);
    const pos = path.getPointAt(t);
    const tangent = path.getTangentAt(t);
    const boxGeo = new THREE.BoxGeometry(chord * 1.15, thickness * 1.8, 0.08);

    const boxMesh = new THREE.Mesh(boxGeo, materials.detail || materials.hull);
    boxMesh.position.copy(pos);
    boxMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), tangent);
    group.add(boxMesh);
  }

  return group;
}
export function positionRelativeToFuselage(group, fuselageHeight, yFraction, offsetX = 0, offsetZ = 0) {


  group.position.set(offsetX, (yFraction - 0.5) * fuselageHeight, offsetZ);
  return group;
}
