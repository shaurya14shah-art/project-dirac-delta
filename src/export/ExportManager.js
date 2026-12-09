/**
 * ExportManager - Handles GLTF Export of the current scene design
 */
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { eventBus } from '../utils/EventBus.js';

export class ExportManager {
  constructor(scene) {
    this.scene = scene;
    this.exporter = new GLTFExporter();
    
    eventBus.on('export:trigger', () => this.exportGLTF());
  }

  exportGLTF() {
    eventBus.emit('epsilon:speak', "Consolidating geometry and preparing export.");
    
    // Gather exportable objects (ignore grid, particles, transform helpers)
    const exportMeshes = [];
    this.scene.traverse((child) => {
      if (child.userData.selectable) {
        exportMeshes.push(child);
      }
    });

    if (exportMeshes.length === 0) {
      eventBus.emit('epsilon:speak', "Workspace is empty. Nothing to export.");
      return;
    }

    this.exporter.parse(
      exportMeshes,
      (gltf) => {
        const output = JSON.stringify(gltf, null, 2);
        const blob = new Blob([output], { type: 'text/plain' });
        this.downloadFile(blob, 'dirac-delta-design.gltf');
        eventBus.emit('epsilon:speak', "Export complete. File downloaded to your terminal.");
      },
      (error) => {
        console.error('An error happened during parsing', error);
        eventBus.emit('epsilon:speak', "Export failed due to a geometric error.");
      },
      { trs: true } // Export transforms (position, rotation, scale)
    );
  }

  downloadFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.style.display = 'none';
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}
