/**
 * SelectionManager — Object picking, selection glow, and transform handles
 * Project Dirac-Delta
 */
import * as THREE from 'three';
import { eventBus } from '../utils/EventBus.js';

export class SelectionManager {
  constructor(scene, camera, renderer) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    this.selected = null;
    this.hovered = null;
    this.transformMode = 'translate'; // translate | rotate | scale
    this.isDragging = false;
    this.dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.dragOffset = new THREE.Vector3();
    this.axisLock = null; // null | 'x' | 'y' | 'z'
    this.lastMouse = new THREE.Vector2();
    this._selectableCache = null;
    this._selectableCacheTime = 0;
    this._dragVec3 = new THREE.Vector3();
    
    // Scale handling from gesture recognizer
    eventBus.on('scene:scale_selected', (data) => {
      if (this.selected) {
        this.selected.scale.multiplyScalar(Math.max(0.5, Math.min(1.5, data.factor)));
      }
    });

    eventBus.on('scene:rotate_selected', (data) => {
      if (this.selected) {
        if (data.axis === 'y') this.selected.rotation.y += data.delta;
        if (data.axis === 'x') this.selected.rotation.x += data.delta;
        if (data.axis === 'z') this.selected.rotation.z += data.delta;
        this.updateHandlePosition();
      }
    });

    // Listen for HUD mode changes
    eventBus.on('transform:modeChanged', (data) => {
      this.transformMode = data.mode;
      this.axisLock = null; // Clear locks on mode change
    });

    eventBus.on('gesture:stop', () => {
      if (this.isDragging) {
        this.isDragging = false;
        eventBus.emit('epsilon:speak', "Movement halted.");
      }
    });

    eventBus.on('gesture:detected', (data) => {
      if (data.action === 'DELETE') {
        if (this.selected) {
          this.deleteSelected();
          eventBus.emit('epsilon:speak', "Object deleted.");
        } else if (this.hovered) {
          this.select(this.hovered);
          this.deleteSelected();
          eventBus.emit('epsilon:speak', "Object deleted.");
        }
      }
    });


    // Glow materials
    this.highlightColor = new THREE.Color(0x00ffcc);
    this.hoverColor = new THREE.Color(0x00aaff);

    // Transform handle group
    this.handleGroup = new THREE.Group();
    this.handleGroup.name = '__transform_handles__';
    this.handleGroup.visible = false;
    this.scene.add(this.handleGroup);
    this.createTransformHandles();

    this.setupEvents();
  }

  createTransformHandles() {
    const arrowLength = 1.2;
    const arrowThickness = 0.04;

    // X axis (red)
    const xGeom = new THREE.CylinderGeometry(arrowThickness, arrowThickness, arrowLength, 8);
    xGeom.rotateZ(-Math.PI / 2);
    xGeom.translate(arrowLength / 2, 0, 0);
    const xMat = new THREE.MeshBasicMaterial({ color: 0xff3366, transparent: true, opacity: 0.8 });
    const xArrow = new THREE.Mesh(xGeom, xMat);
    xArrow.userData.axis = 'x';
    
    const xCone = new THREE.Mesh(
      new THREE.ConeGeometry(0.1, 0.25, 8),
      xMat
    );
    xCone.rotation.z = -Math.PI / 2;
    xCone.position.x = arrowLength;
    xCone.userData.axis = 'x';
    
    // Y axis (green)
    const yGeom = new THREE.CylinderGeometry(arrowThickness, arrowThickness, arrowLength, 8);
    yGeom.translate(0, arrowLength / 2, 0);
    const yMat = new THREE.MeshBasicMaterial({ color: 0x33ff66, transparent: true, opacity: 0.8 });
    const yArrow = new THREE.Mesh(yGeom, yMat);
    yArrow.userData.axis = 'y';
    
    const yCone = new THREE.Mesh(
      new THREE.ConeGeometry(0.1, 0.25, 8),
      yMat
    );
    yCone.position.y = arrowLength;
    yCone.userData.axis = 'y';

    // Z axis (blue)
    const zGeom = new THREE.CylinderGeometry(arrowThickness, arrowThickness, arrowLength, 8);
    zGeom.rotateX(Math.PI / 2);
    zGeom.translate(0, 0, arrowLength / 2);
    const zMat = new THREE.MeshBasicMaterial({ color: 0x3366ff, transparent: true, opacity: 0.8 });
    const zArrow = new THREE.Mesh(zGeom, zMat);
    zArrow.userData.axis = 'z';
    
    const zCone = new THREE.Mesh(
      new THREE.ConeGeometry(0.1, 0.25, 8),
      zMat
    );
    zCone.rotation.x = Math.PI / 2;
    zCone.position.z = arrowLength;
    zCone.userData.axis = 'z';

    // Center sphere
    const centerGeom = new THREE.SphereGeometry(0.1, 16, 16);
    const centerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 });
    const center = new THREE.Mesh(centerGeom, centerMat);

    this.handleGroup.add(xArrow, xCone, yArrow, yCone, zArrow, zCone, center);
  }

  setupEvents() {
    const canvas = this.renderer.domElement;

    canvas.addEventListener('mousemove', (e) => {
      this.lastMouse.copy(this.mouse);
      const rect = canvas.getBoundingClientRect();
      this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      
      if (this.isDragging && this.selected) {
        this.handleDrag(e);
      } else {
        this.handleHover();
      }
    });

    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0) {
        const hit = this.handleClick();
        if (!hit) {
          eventBus.emit('selection:miss', { x: this.mouse.x, y: this.mouse.y });
        }
      }
    });


    canvas.addEventListener('mouseup', () => {
      this.isDragging = false;
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      switch (e.key.toLowerCase()) {
        case 'g': this.setMode('translate'); break;
        case 'r': this.setMode('rotate'); break;
        case 's':
          if (!e.ctrlKey && !e.metaKey) {
            this.setMode('scale');
          }
          break;
        case 'x': this.axisLock = this.axisLock === 'x' ? null : 'x'; break;
        case 'y': this.axisLock = this.axisLock === 'y' ? null : 'y'; break;
        case 'z': this.axisLock = this.axisLock === 'z' ? null : 'z'; break;
        case 'delete':
        case 'backspace':
          if (this.selected) {
            this.deleteSelected();
          }
          break;
        case 'escape':
          this.deselect();
          break;
      }
    });
  }

  invalidateSelectableCache() {
    this._selectableCache = null;
  }

  getSelectableObjects() {
    const now = performance.now();
    if (this._selectableCache && (now - this._selectableCacheTime) < 500) {
      return this._selectableCache;
    }
    const objects = [];
    this.scene.traverse((obj) => {
      if ((obj.userData.selectable || obj.userData.editable) && obj.visible) {
        objects.push(obj);
      }
    });
    this._selectableCache = objects;
    this._selectableCacheTime = now;
    return objects;
  }

  handleHover() {
    const now = performance.now();
    if (now - (this._lastHoverTime || 0) < 100) return;
    this._lastHoverTime = now;
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const intersects = this.raycaster.intersectObjects(this.getSelectableObjects(), true);
    
    if (intersects.length > 0) {
      let target = intersects[0].object;
      while (target.parent && !target.userData.selectable && !target.userData.editable) {
        target = target.parent;
      }
      if (target !== this.hovered) {
        if (this.hovered && this.hovered !== this.selected) {
          this.removeHighlight(this.hovered);
        }
        this.hovered = target;
        if (this.hovered !== this.selected) {
          this.applyHoverHighlight(this.hovered);
        }
      }
      document.body.style.cursor = 'pointer';
    } else {
      if (this.hovered && this.hovered !== this.selected) {
        this.removeHighlight(this.hovered);
      }
      this.hovered = null;
      document.body.style.cursor = 'default';
    }
  }

  handleClick() {
    this.raycaster.setFromCamera(this.mouse, this.camera);

    // Check transform handles first
    if (this.selected && this.handleGroup.visible) {
      const handleIntersects = this.raycaster.intersectObjects(this.handleGroup.children, true);
      if (handleIntersects.length > 0) {
        const axis = handleIntersects[0].object.userData.axis;
        if (axis) {
          this.axisLock = axis;
          this.isDragging = true;
          this.setupDragPlane(axis);
          return true; // Hit
        }
      }
    }

    const intersects = this.raycaster.intersectObjects(this.getSelectableObjects(), true);
    if (intersects.length > 0) {
      let target = intersects[0].object;
      while (target.parent && !target.userData.selectable && !target.userData.editable) {
        target = target.parent;
      }
      this.select(target);
      this.isDragging = true;

      // Calculate drag offset
      const point = intersects[0].point;
      this.dragOffset.copy(point).sub(this.selected.position);
      this.setupDragPlane(null);
      return true; // Hit
    } else {
      this.deselect();
      return false; // Miss
    }
  }


  setupDragPlane(axis) {
    if (!this.selected) return;
    const normal = new THREE.Vector3(0, 1, 0);
    if (axis === 'x' || axis === 'z') {
      normal.set(0, 1, 0);
    } else if (axis === 'y') {
      const camDir = new THREE.Vector3();
      this.camera.getWorldDirection(camDir);
      normal.set(camDir.x, 0, camDir.z).normalize();
    }
    this.dragPlane.setFromNormalAndCoplanarPoint(normal, this.selected.position);
  }

  handleDrag(event) {
    if (!this.selected || !this.isDragging) return;
    
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const intersectPoint = this._dragVec3;
    this.raycaster.ray.intersectPlane(this.dragPlane, intersectPoint);
    
    if (!intersectPoint) return;

    if (this.transformMode === 'translate') {
      const newPos = intersectPoint.sub(this.dragOffset);
      
      // JUMP PROTECTION: Prevent "teleportation" if coordinates spike (e.g. hand leaving frame)
      const dist = newPos.distanceTo(this.selected.position);
      if (dist > 12) {
        console.warn("SelectionManager: Ignoring massive position jump (stability safety).");
        return; 
      }

      // SCREEN BORDER CLAMPING: Keep objects within the visible workspace
      const borderSize = 25;
      newPos.x = Math.max(-borderSize, Math.min(borderSize, newPos.x));
      newPos.y = Math.max(0, Math.min(15, newPos.y));
      newPos.z = Math.max(-borderSize, Math.min(borderSize, newPos.z));

      if (this.axisLock === 'x') {
        this.selected.position.x = newPos.x;
      } else if (this.axisLock === 'y') {
        this.selected.position.y = newPos.y;
      } else if (this.axisLock === 'z') {
        this.selected.position.z = newPos.z;
      } else {
        this.selected.position.copy(newPos);
      }
    } else if (this.transformMode === 'rotate') {

      const deltaX = this.mouse.x - this.lastMouse.x;
      const deltaY = this.mouse.y - this.lastMouse.y;
      
      // Use Y axis (left-right movement) and X axis (up-down)
      if (this.axisLock === 'x') {
        this.selected.rotation.x += deltaY * Math.PI;
      } else if (this.axisLock === 'y') {
        this.selected.rotation.y += deltaX * Math.PI;
      } else if (this.axisLock === 'z') {
        this.selected.rotation.z += deltaX * Math.PI;
      } else {
        this.selected.rotation.y += deltaX * Math.PI * 1.5;
        this.selected.rotation.x -= deltaY * Math.PI * 1.5;
      }
    }

    this.updateHandlePosition();
    eventBus.emit('object:transformed', { object: this.selected, mode: this.transformMode });
  }

  select(obj) {
    if (this.selected === obj) return;
    this.deselect();
    this.selected = obj;
    this.applySelectHighlight(obj);
    this.handleGroup.visible = true;
    this.updateHandlePosition();
    eventBus.emit('object:selected', { object: obj });
  }

  deselect() {
    if (this.selected) {
      this.removeHighlight(this.selected);
      eventBus.emit('object:deselected', { object: this.selected });
    }
    this.selected = null;
    this.handleGroup.visible = false;
    this.axisLock = null;
  }

  deleteSelected() {
    if (!this.selected) return;
    const obj = this.selected;
    this.deselect();
    this.scene.remove(obj);
    eventBus.emit('object:deleted', { object: obj });
  }

  updateHandlePosition() {
    if (this.selected) {
      this.handleGroup.position.copy(this.selected.position);
    }
  }

  applyHoverHighlight(obj) {
    obj.traverse((child) => {
      if (child.isMesh) {
        child.userData._origEmissive = child.material.emissive ? child.material.emissive.clone() : null;
        if (child.material.emissive) {
          child.material.emissive.set(0x003344);
        }
      }
    });
  }

  applySelectHighlight(obj) {
    obj.traverse((child) => {
      if (child.isMesh) {
        child.userData._origEmissive = child.material.emissive ? child.material.emissive.clone() : null;
        if (child.material.emissive) {
          child.material.emissive.set(0x005544);
        }
      }
    });
  }

  removeHighlight(obj) {
    obj.traverse((child) => {
      if (child.isMesh && child.userData._origEmissive !== undefined) {
        if (child.material.emissive && child.userData._origEmissive) {
          child.material.emissive.copy(child.userData._origEmissive);
        }
        delete child.userData._origEmissive;
      }
    });
  }

  setMode(mode) {
    this.transformMode = mode;
    eventBus.emit('transform:modeChanged', { mode });
  }

  update() {
    // Animate transform handles
    if (this.handleGroup.visible) {
      const scale = this.camera.position.distanceTo(this.handleGroup.position) * 0.15;
      this.handleGroup.scale.setScalar(Math.max(0.5, Math.min(2, scale)));
    }
  }
}
