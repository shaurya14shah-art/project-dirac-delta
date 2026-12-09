/**
 * DesignIntelligence.js
 * v45.0 — Design Intelligence Module for Agent Epsilon
 * 
 * Provides:
 * - Scene audit (mesh count, material diversity, color harmony)
 * - Theme presets (hologram, blueprint, thermal, midnight, aurora)
 * - Palette suggestions (aerospace-curated)
 * - Design token compliance checks
 */

import * as THREE from 'three';

// ═══════════════════════════════════════════════════════════════
// PALETTE DATABASE — 20 aerospace-curated palettes
// ═══════════════════════════════════════════════════════════════

const PALETTES = {
  'hologram': {
    name: 'Hologram',
    primary: '#00d4ff', accent: '#b026ff', surface: '#050c19',
    wireframe: '#00d4ff', points: '#33e0ff', glow: 'rgba(0,212,255,0.5)',
    description: 'Default Stark-tech holographic display'
  },
  'blueprint': {
    name: 'Blueprint',
    primary: '#4488ff', accent: '#ffffff', surface: '#0a1628',
    wireframe: '#4488ff', points: '#88bbff', glow: 'rgba(68,136,255,0.4)',
    description: 'Classic engineering blueprint aesthetic'
  },
  'thermal': {
    name: 'Thermal',
    primary: '#ff6600', accent: '#ff0044', surface: '#0a0505',
    wireframe: '#ff6600', points: '#ffaa00', glow: 'rgba(255,102,0,0.5)',
    description: 'Heat-map visualization for stress analysis'
  },
  'midnight': {
    name: 'Midnight',
    primary: '#6366f1', accent: '#a855f7', surface: '#020617',
    wireframe: '#6366f1', points: '#818cf8', glow: 'rgba(99,102,241,0.4)',
    description: 'Deep indigo command center'
  },
  'aurora': {
    name: 'Aurora',
    primary: '#22d3ee', accent: '#34d399', surface: '#022c22',
    wireframe: '#22d3ee', points: '#67e8f9', glow: 'rgba(34,211,238,0.4)',
    description: 'Northern lights inspired teal-green'
  },
  'stealth': {
    name: 'Stealth',
    primary: '#94a3b8', accent: '#e2e8f0', surface: '#0f172a',
    wireframe: '#64748b', points: '#94a3b8', glow: 'rgba(148,163,184,0.3)',
    description: 'Muted low-visibility tactical'
  },
  'fusion': {
    name: 'Fusion',
    primary: '#f43f5e', accent: '#fb923c', surface: '#0c0a09',
    wireframe: '#f43f5e', points: '#fda4af', glow: 'rgba(244,63,94,0.4)',
    description: 'Plasma reactor core visualization'
  },
  'matrix': {
    name: 'Matrix',
    primary: '#22c55e', accent: '#4ade80', surface: '#020402',
    wireframe: '#22c55e', points: '#86efac', glow: 'rgba(34,197,94,0.5)',
    description: 'Digital rain terminal aesthetic'
  }
};

// ═══════════════════════════════════════════════════════════════
// AUDIT ENGINE
// ═══════════════════════════════════════════════════════════════

function auditScene(sceneManager) {
  const scene = sceneManager?.scene;
  if (!scene) {
    return {
      score: 0,
      issues: ['No scene available for audit'],
      metrics: {},
      suggestions: ['Initialize the 3D workspace first']
    };
  }

  const metrics = {
    meshCount: 0,
    materialCount: new Set(),
    colorSet: new Set(),
    totalVertices: 0,
    totalFaces: 0,
    lightsCount: 0,
    groupCount: 0,
    wireframeCount: 0,
    pointCloudCount: 0
  };

  scene.traverse((obj) => {
    if (obj.isMesh) {
      metrics.meshCount++;
      if (obj.material) {
        const mat = Array.isArray(obj.material) ? obj.material : [obj.material];
        mat.forEach(m => {
          metrics.materialCount.add(m.uuid);
          if (m.color) {
            metrics.colorSet.add('#' + m.color.getHexString());
          }
          if (m.wireframe) metrics.wireframeCount++;
        });
      }
      if (obj.geometry) {
        const pos = obj.geometry.getAttribute('position');
        if (pos) metrics.totalVertices += pos.count;
        const idx = obj.geometry.index;
        if (idx) metrics.totalFaces += idx.count / 3;
      }
    }
    if (obj.isLight) metrics.lightsCount++;
    if (obj.isGroup) metrics.groupCount++;
    if (obj.isPoints) metrics.pointCloudCount++;
  });

  // Score calculation (0-100)
  const issues = [];
  const suggestions = [];
  let score = 100;

  // Material diversity check
  const matCount = metrics.materialCount.size;
  if (matCount === 0) {
    score -= 20;
    issues.push('No materials detected');
    suggestions.push('Add materials to your meshes for visual richness');
  } else if (matCount === 1) {
    score -= 10;
    suggestions.push('Consider adding material variety for visual hierarchy');
  }

  // Color harmony check
  const colorCount = metrics.colorSet.size;
  if (colorCount > 6) {
    score -= 15;
    issues.push(`Too many distinct colors (${colorCount}). Aim for 3-5 core colors.`);
    suggestions.push('Consolidate your palette using the design token system');
  }

  // Holographic compliance
  if (metrics.wireframeCount === 0 && metrics.meshCount > 0) {
    score -= 10;
    suggestions.push('Enable wireframe overlays for holographic consistency');
  }
  if (metrics.pointCloudCount === 0 && metrics.meshCount > 0) {
    score -= 5;
    suggestions.push('Add point cloud overlays for enhanced depth perception');
  }

  // Performance check
  if (metrics.totalVertices > 500000) {
    score -= 15;
    issues.push(`High vertex count (${(metrics.totalVertices / 1000).toFixed(0)}K). May impact performance.`);
    suggestions.push('Consider LOD (Level of Detail) for complex models');
  }

  // Lighting check
  if (metrics.lightsCount === 0) {
    score -= 10;
    issues.push('No lights in scene');
    suggestions.push('Add ambient + point lights for proper holographic illumination');
  }

  return {
    score: Math.max(0, score),
    issues,
    suggestions,
    metrics: {
      meshes: metrics.meshCount,
      materials: matCount,
      colors: colorCount,
      vertices: metrics.totalVertices,
      faces: metrics.totalFaces,
      lights: metrics.lightsCount,
      groups: metrics.groupCount,
      wireframes: metrics.wireframeCount,
      pointClouds: metrics.pointCloudCount
    }
  };
}

// ═══════════════════════════════════════════════════════════════
// THEME ENGINE
// ═══════════════════════════════════════════════════════════════

function applyTheme(sceneManager, themeName) {
  const theme = PALETTES[themeName.toLowerCase()];
  if (!theme) {
    return {
      success: false,
      message: `Unknown theme "${themeName}". Available: ${Object.keys(PALETTES).join(', ')}`
    };
  }

  const scene = sceneManager?.scene;
  if (!scene) {
    return { success: false, message: 'No scene available' };
  }

  const primaryColor = new THREE.Color(theme.primary);
  const accentColor = new THREE.Color(theme.accent);
  const wireColor = new THREE.Color(theme.wireframe);
  const pointColor = new THREE.Color(theme.points);

  let meshesUpdated = 0;

  scene.traverse((obj) => {
    if (obj.isMesh && obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach(mat => {
        if (mat.wireframe) {
          mat.color.copy(wireColor);
          mat.needsUpdate = true;
        } else if (mat.transparent && mat.opacity < 0.5) {
          // Glass/holographic material
          mat.color.copy(primaryColor);
          mat.emissive?.copy(primaryColor);
          if (mat.emissiveIntensity !== undefined) mat.emissiveIntensity = 0.05;
          mat.needsUpdate = true;
        }
      });
      meshesUpdated++;
    }

    if (obj.isPoints && obj.material) {
      obj.material.color.copy(pointColor);
      obj.material.needsUpdate = true;
    }
  });

  // Update CSS custom properties for UI sync
  const root = document.documentElement;
  root.style.setProperty('--color-primary', theme.primary);
  root.style.setProperty('--color-primary-hover', theme.accent);
  root.style.setProperty('--color-primary-dim', theme.glow.replace('0.5', '0.15'));
  root.style.setProperty('--color-primary-glow', theme.glow);
  root.style.setProperty('--color-accent', theme.accent);
  root.style.setProperty('--neon-cyan', theme.primary);

  return {
    success: true,
    message: `Theme "${theme.name}" applied — ${theme.description}`,
    meshesUpdated
  };
}

// ═══════════════════════════════════════════════════════════════
// PALETTE SUGGESTIONS
// ═══════════════════════════════════════════════════════════════

function suggestPalette(keywords = '') {
  const kw = keywords.toLowerCase();

  const matches = Object.entries(PALETTES).filter(([key, pal]) => {
    const searchable = `${key} ${pal.name} ${pal.description}`.toLowerCase();
    return kw.split(/\s+/).some(w => searchable.includes(w));
  });

  if (matches.length > 0) {
    return matches.map(([key, pal]) => ({
      id: key,
      name: pal.name,
      primary: pal.primary,
      accent: pal.accent,
      description: pal.description
    }));
  }

  // Return all palettes if no keyword match
  return Object.entries(PALETTES).map(([key, pal]) => ({
    id: key,
    name: pal.name,
    primary: pal.primary,
    accent: pal.accent,
    description: pal.description
  }));
}

// ═══════════════════════════════════════════════════════════════
// FORMAT HELPERS (for CLI output)
// ═══════════════════════════════════════════════════════════════

function formatAuditReport(audit) {
  const grade = audit.score >= 90 ? 'A' :
                audit.score >= 75 ? 'B' :
                audit.score >= 60 ? 'C' :
                audit.score >= 40 ? 'D' : 'F';

  let report = `## 🎨 Design Audit Report\n\n`;
  report += `**Score: ${audit.score}/100** (Grade: ${grade})\n\n`;
  report += `### Metrics\n`;
  report += `| Metric | Value |\n|--------|-------|\n`;

  Object.entries(audit.metrics).forEach(([key, val]) => {
    const label = key.replace(/([A-Z])/g, ' $1').trim();
    report += `| ${label} | ${typeof val === 'number' ? val.toLocaleString() : val} |\n`;
  });

  if (audit.issues.length > 0) {
    report += `\n### Issues\n`;
    audit.issues.forEach(issue => {
      report += `- ⚠️ ${issue}\n`;
    });
  }

  if (audit.suggestions.length > 0) {
    report += `\n### Suggestions\n`;
    audit.suggestions.forEach(sug => {
      report += `- 💡 ${sug}\n`;
    });
  }

  return report;
}

function formatPaletteList(palettes) {
  let output = `## 🎨 Available Palettes\n\n`;
  palettes.forEach(p => {
    output += `**${p.name}** (\`${p.id}\`)\n`;
    output += `Primary: ${p.primary} | Accent: ${p.accent}\n`;
    output += `${p.description}\n\n`;
  });
  output += `\n*Usage: \`max-design <palette-name>\`*`;
  return output;
}

// ═══════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════

export const DesignIntelligence = {
  auditScene,
  applyTheme,
  suggestPalette,
  formatAuditReport,
  formatPaletteList,
  PALETTES
};
