/**
 * VisionProcessor — turns what the user drew or photographed into real geometry.
 *
 * v45 sent the image to a vision API and pattern-matched component names out of
 * the prose that came back. Now the image goes to the agent, which looks at it
 * and builds the assembly directly with the workspace tools. The reconstruction
 * happens because the agent acts, not because we parse its description.
 */
import { eventBus } from '../utils/EventBus.js';
import { EpsilonBrain } from './EpsilonBrain.js';

const COMPONENTS = [
  'fuselage', 'noseCone', 'payloadFairing', 'engineCluster', 'rcsArray',
  'finSet', 'wings', 'landingLegs', 'solarArrays', 'antennaArray', 'dockingPort',
];

export class VisionProcessor {
  constructor(sceneManager) {
    this.sceneManager = sceneManager;
    this.brain = new EpsilonBrain('vision');
    this.booted = this.brain.boot({ model: 'opus', effort: 'high' });
  }

  /**
   * Hand a captured frame to the agent and let it build.
   * @param {HTMLCanvasElement} captureCanvas
   */
  async processCapture(captureCanvas) {
    await this.booted;
    eventBus.emit('epsilon:speak', 'Scanning the workspace.');

    // WebP is compact but not universally accepted as an image input; PNG is.
    const dataUrl = captureCanvas.toDataURL('image/png');
    const data = dataUrl.split(';base64,')[1];
    if (!data) {
      eventBus.emit('epsilon:speak', "I couldn't read that capture.");
      return null;
    }

    return this.brain.send(
      [
        'This is a capture of the 3D workspace the user is looking at.',
        'Identify the aerospace structure in it and rebuild it as a proper assembly',
        'using the scene_add tool — one call per component, with sensible positions',
        'and scales so the parts stack into a coherent vehicle.',
        `Available components: ${COMPONENTS.join(', ')}.`,
        'When the assembly is placed, tell the user in one sentence what you built.',
      ].join(' '),
      { images: [{ mediaType: 'image/png', data }] },
    );
  }

  /** Analyze an uploaded reference image (blueprint, photo) without building. */
  async describe(dataUrl) {
    await this.booted;
    const [meta, data] = String(dataUrl).split(';base64,');
    if (!data) return null;
    return this.brain.send(
      'Analyze this reference image. Describe the component stack and the '
      + 'proportions relative to total length, then ask whether to build it.',
      { images: [{ mediaType: (meta || '').replace('data:', '') || 'image/png', data }] },
    );
  }

  dispose() {
    this.brain.dispose();
  }
}
