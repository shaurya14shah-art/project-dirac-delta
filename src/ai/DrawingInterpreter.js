/**
 * DrawingInterpreter - Records 2D hand path to extrude custom 3D shapes
 */
import * as THREE from 'three';
import { eventBus } from '../utils/EventBus.js';
import { smoothPath } from '../utils/MathUtils.js';

export class DrawingInterpreter {
  constructor(sceneManager) {
    this.sceneManager = sceneManager;
    this.points = [];
    this.isDrawing = false;
    this.canvas = document.getElementById('hand-tracking-canvas');
    this.isDrawing = false;
    this.drawTimeout = null;

    // Listen to drawing events from gesture recognizer
    eventBus.on('gesture:draw_start', (data) => this.onDrawStart(data));
    eventBus.on('gesture:draw_point', (data) => this.onDrawPoint(data));
    eventBus.on('gesture:draw_end', (data) => this.onDrawEnd(data));
    eventBus.on('tracker:render_extras', (ctx) => this.renderTrace(ctx));
  }

  onDrawStart(data) {
    if (this.drawTimeout) {
      clearTimeout(this.drawTimeout);
      this.drawTimeout = null;
    }
    
    console.log("DrawingInterpreter: Trace starting at", data);
    this.isDrawing = true;
    this.points = [];
    this.points.push(new THREE.Vector3(data.x, data.y, data.z));
    // Removed redundant verbal initiation
  }



  onDrawPoint(data) {
    if(!this.isDrawing) return;

    if (this.drawTimeout) {
      clearTimeout(this.drawTimeout);
      this.drawTimeout = null;
    }
    
    // Only add if moved enough distance to avoid too many points
    const last = this.points[this.points.length - 1];
    
    // 0.7 EMA filter for near-instant tracking (snappier response)
    const smoothedX = last.x + (data.x - last.x) * 0.7;
    const smoothedY = last.y + (data.y - last.y) * 0.7;
    const smoothedZ = (last.z || 0) + (data.z - (last.z || 0)) * 0.7;

    // MICRO-THROTTLING: Only add if moved a tiny amount to prevent point-clogging lag
    const dx = smoothedX - last.x;
    const dy = smoothedY - last.y;
    const dz = smoothedZ - (last.z || 0);
    
    // Lowered threshold for NDC coordinates (-1 to 1)
    if (dx*dx + dy*dy + dz*dz > 1e-8) {
      this.points.push(new THREE.Vector3(smoothedX, smoothedY, smoothedZ));
    }

  }

  onDrawEnd(data) {
    if (!this.isDrawing) return;
    
    this.isDrawing = false;
    if (this.points.length >= 4) {
      // 1. Immediate Materialization: Create the 3D path extrusion
      const result = this.processPathTo3D();
      const proxy = result ? result.mesh : null;
      const curve = result ? result.curve : null;
      const shape = result ? result.shape : null;
      
      // 2. Data calculation for AI analysis
      const bounds = this.calculateBounds();
      const center = this.calculateCenter();
      const rotation = this.calculateOrientation();
      
      // 3. Emit for Agent Epsilon to stabilize into a High-Fidelity component
      // FIXED: mesh: proxy ensures Agent Epsilon can find and replace the trace.
      eventBus.emit('vision:sketch_completed', {
        points: this.points,
        bounds: bounds,
        center: center,
        rotation: rotation,
        curve: curve, 
        shape: shape,
        mesh: proxy,  
        proxyId: proxy ? proxy.uuid : null
      });



    } else if (this.points.length > 0) {
      eventBus.emit('epsilon:speak', "Trace too short. Canceled.");
    }
    
    // IMMEDIATE CLEAR: No delay for disappearing image
    this.points = [];
  }


  calculateBounds() {
    let minX = 1, maxX = -1, minY = 1, maxY = -1, minZ = 1, maxZ = -1;
    this.points.forEach(p => {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
      minZ = Math.min(minZ, p.z || 0);
      maxZ = Math.max(maxZ, p.z || 0);
    });
    return {
      width: (maxX - minX) * 1000,
      height: (maxY - minY) * 1000,
      depth: (maxZ - minZ) * 1000
    };
  }


  calculateCenter() {
    const camera = this.sceneManager.camera;
    const avg = new THREE.Vector3(0,0,0);
    this.points.forEach(p => {
      avg.x += p.x;
      avg.y += p.y;
      avg.z += (p.z || 0);
    });
    avg.divideScalar(this.points.length);
    
    const worldPoint = new THREE.Vector3(avg.x, avg.y, (avg.z + 1) / 2);
    worldPoint.unproject(camera);
    const rayDir = worldPoint.clone().sub(camera.position).normalize();
    return camera.position.clone().add(rayDir.multiplyScalar(15));
  }

  calculateOrientation() {
    if (this.points.length < 2) return 0;
    
    // Use first and last points as primary direction
    const first = this.points[0];
    const last = this.points[this.points.length - 1];
    
    // Screen-space angle
    let angle = Math.atan2(last.y - first.y, last.x - first.x);
    
    // Normalize: Many components (boosters, struts) are vertical by default.
    // If we draw horizontally, we want a 90deg offset.
    return -angle; // Negative due to screen coordinate Y inversion
  }

  beautifyPathToShape(vec3Points) {
    if (vec3Points.length < 3) return null;
    
    // 1. Flatten to 2D local working space for shape generation
    const shapePts = [];
    let minX = 9999, maxX = -9999, minY = 9999, maxY = -9999;
    
    vec3Points.forEach(p => {
      shapePts.push(new THREE.Vector2(p.x, p.y));
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    });

    const w = maxX - minX;
    const h = maxY - minY;

    // Reject uni-directional strokes (like straight pipes). 
    // We only want to extrude explicit 2D contours (circles/triangles/ovals).
    if (w < 1.5 || h < 1.5) {
      return null;
    }

    // 2. Downsample and smooth out natural hand-jitter
    let smoothed = [];
    const step = Math.max(1, Math.floor(shapePts.length / 12)); // Max 12 anchor points for pristine topology
    for (let i = 0; i < shapePts.length; i += step) {
      smoothed.push(shapePts[i]);
    }
    
    // 3. SEAM WELDING: Crucial step. If the user drew an unclosed or broken circle,
    // we MUST mathematically lock the path shut. An open shape causes ExtrudeGeometry 
    // to output a hollow ribbon/outline instead of a solid physical block!
    smoothed.push(smoothed[0]); // Hard lock the seal
    
    // 4. Translate the smoothed vector points into a procedural Spline Shape
    const shape = new THREE.Shape();
    if (smoothed.length > 2) {
      shape.moveTo(smoothed[0].x, smoothed[0].y);
      shape.splineThru(smoothed.slice(1));
    }
    
    return shape;
  }

  processPathTo3D() {
    // SILENT construction for industrial workflow
    
    // Convert 2D points + Depth to 3D World curve
    const vec3Points = [];
    const camera = this.sceneManager.camera;
    
    this.points.forEach(p => {
      // Unproject the point from screen space to world space
      // NDC: x[-1,1], y[-1,1], z[0,1]
      const safeZ = (p.z !== undefined && !isNaN(p.z)) ? p.z : 0;
      const worldPoint = new THREE.Vector3(p.x, p.y, (safeZ + 1) / 2); // Map MediaPipe Z to NDC Z
      worldPoint.unproject(camera);
      
      // Variable Depth Mapping: Convert hand proximity to world distance
      const targetDistance = 15 + (safeZ * 40); 
      
      const rayDir = worldPoint.clone().sub(camera.position).normalize();
      const actualPos = camera.position.clone().add(rayDir.multiplyScalar(targetDistance));
      
      vec3Points.push(actualPos);
    });

    try {
      // 1. Generate 3D Axis Spline
      const curve = new THREE.CatmullRomCurve3(vec3Points, false, 'catmullrom', 1.0);
      
      // 2. Extrapolate Regularized 2D Base Shape
      const shape = this.beautifyPathToShape(vec3Points);
      
      let geometry;
      let isPart = false;
      if (shape) {
        // Draw to part rendering
        try {
          geometry = new THREE.ExtrudeGeometry(shape, { 
            depth: 1.0, 
            bevelEnabled: true, 
            bevelSegments: 3, 
            steps: 1, 
            bevelSize: 0.1, 
            bevelThickness: 0.1 
          });
          isPart = true;
        } catch (extrudeErr) {
          console.warn("ExtrudeGeometry failed (likely self-intersecting hand trace), falling back to TubeGeometry", extrudeErr);
          geometry = new THREE.TubeGeometry(curve, Math.max(64, vec3Points.length * 4), 0.05, 8, false);
          isPart = false;
        }
      } else {
        // Fallback to Tube Geometry for unclosed traces
        geometry = new THREE.TubeGeometry(curve, Math.max(64, vec3Points.length * 4), 0.05, 8, false);
      }

      // Center the geometry so its origin is at its volumetric center (fixes transform handles)
      geometry.computeBoundingBox();
      const centerVec = new THREE.Vector3();
      geometry.boundingBox.getCenter(centerVec);
      geometry.center();

      const colorInput = document.getElementById('trace-color');
      const hexColor = colorInput ? parseInt(colorInput.value.replace('#', '0x'), 16) : 0x00d4ff;

      // Use MeshStandardMaterial so it has an 'emissive' property, allowing SelectionManager to highlight it,
      // which fixes "other gestures don't work for whatever have been drawn" by providing visual feedback.
      const material = new THREE.MeshStandardMaterial({
        color: hexColor,
        emissive: 0x001133,
        emissiveIntensity: 0.2,
        metalness: 0.6,
        roughness: 0.2,
        transparent: true,
        opacity: 0.95
      });

      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(centerVec); // Move the mesh back to where it was drawn
      
      // If we flattened Z in shape generation, let's at least place it at the average Z depth
      if (isPart) {
         let avgZ = 0;
         vec3Points.forEach(p => avgZ += p.z);
         mesh.position.z = avgZ / vec3Points.length;
      }

      mesh.name = 'Structural_Trace_' + Date.now();
      mesh.userData = { 
        type: isPart ? 'structural_part' : 'structural_trace',
        isProxy: false,
        editable: true,
        isHoloProcessed: true, // v45.1: Prevent SceneManager from overriding trace color
        createdAt: Date.now()
      };

      this.sceneManager.addObject(mesh);
      
      // RETURN both curve (for length/orientation) and shape (for true geometry extrusion downstream)
      return { mesh, curve, shape };
    } catch (e) {
      console.error("Trace compilation failed:", e);
      eventBus.emit('epsilon:speak', "Trace compilation failed.");
      return null;
    }
  }






  renderTrace(ctx) {
    if (this.points.length < 2) return; 

    ctx.save();
    ctx.strokeStyle = '#ff00ff';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Removed shadowBlur/shadowColor for extreme performance gains on canvas

    ctx.beginPath();
    const p0 = this.points[0];
    const startX = (p0.x + 1) * this.canvas.width / 2;
    const startY = (-p0.y + 1) * this.canvas.height / 2;
    ctx.moveTo(startX, startY);

    if (this.points.length < 4) {
      // Immediate feedback: Simple line for short paths
      for (let i = 1; i < this.points.length; i++) {
        const p = this.points[i];
        ctx.lineTo((p.x + 1) * this.canvas.width / 2, (-p.y + 1) * this.canvas.height / 2);
      }
    } else {
      // Quadratic curve smoothing loop for longer paths
      for (var i = 1; i < this.points.length - 2; i++) {
          const p_cur = this.points[i];
          const p_next = this.points[i+1];
          
          const xc = ((p_cur.x + 1) * this.canvas.width / 2 + (p_next.x + 1) * this.canvas.width / 2) / 2;
          const yc = ((-p_cur.y + 1) * this.canvas.height / 2 + (-p_next.y + 1) * this.canvas.height / 2) / 2;
          
          ctx.quadraticCurveTo((p_cur.x + 1) * this.canvas.width / 2, (-p_cur.y + 1) * this.canvas.height / 2, xc, yc);
      }
      
      const p_last1 = this.points[this.points.length - 2];
      const p_last2 = this.points[this.points.length - 1];
      ctx.quadraticCurveTo(
          (p_last1.x + 1) * this.canvas.width / 2, 
          (-p_last1.y + 1) * this.canvas.height / 2, 
          (p_last2.x + 1) * this.canvas.width / 2, 
          (-p_last2.y + 1) * this.canvas.height / 2
      );
    }

    ctx.stroke();
    ctx.restore();
  }
}
