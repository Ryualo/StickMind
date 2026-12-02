import type { Item, Material } from '../types';

export type Destruction = 'splinter' | 'ash' | 'shatter' | 'crumble' | 'melt' | 'dent' | 'pop' | 'eaten';

export interface MaterialDef {
  label: string;
  /** hit points per 1000 px² of object area (bigger objects are tougher) */
  durability: number;
  density: number;
  /** 0 = never burns, 1 = catches instantly */
  flammability: number;
  /** temperature (0..1+) needed to ignite */
  ignition: number;
  /** fraction of max durability lost per second while burning */
  burnRate: number;
  /** 0..1: how much heat is shrugged off (stone ≈ 1) */
  heatResistance: number;
  /** impact damage multiplier (glass ≫ rubber) */
  brittleness: number;
  /** minimum impact speed (px/step) before impacts damage it at all */
  impactThreshold: number;
  friction: number;
  restitution: number;
  destruction: Destruction;
  /** debris tint */
  debris: string;
}

export const MATERIALS: Record<Material, MaterialDef> = {
  wood: { label: 'Wood', durability: 9, density: 0.0018, flammability: 0.75, ignition: 0.55, burnRate: 0.09, heatResistance: 0.2, brittleness: 0.7, impactThreshold: 10, friction: 0.6, restitution: 0.1, destruction: 'splinter', debris: '#7c4a1e' },
  paper: { label: 'Paper', durability: 2.5, density: 0.0006, flammability: 1, ignition: 0.25, burnRate: 0.35, heatResistance: 0, brittleness: 0.4, impactThreshold: 12, friction: 0.7, restitution: 0.05, destruction: 'ash', debris: '#a8a29e' },
  metal: { label: 'Metal', durability: 40, density: 0.0045, flammability: 0, ignition: 9, burnRate: 0, heatResistance: 0.55, brittleness: 0.12, impactThreshold: 14, friction: 0.35, restitution: 0.15, destruction: 'dent', debris: '#64748b' },
  stone: { label: 'Stone', durability: 30, density: 0.004, flammability: 0, ignition: 9, burnRate: 0, heatResistance: 0.95, brittleness: 0.35, impactThreshold: 11, friction: 0.85, restitution: 0.05, destruction: 'crumble', debris: '#78716c' },
  glass: { label: 'Glass', durability: 3, density: 0.0025, flammability: 0, ignition: 9, burnRate: 0, heatResistance: 0.6, brittleness: 3, impactThreshold: 4, friction: 0.3, restitution: 0.2, destruction: 'shatter', debris: '#67e8f9' },
  ice: { label: 'Ice', durability: 5, density: 0.0016, flammability: 0, ignition: 9, burnRate: 0, heatResistance: 0, brittleness: 2.2, impactThreshold: 5, friction: 0.02, restitution: 0.05, destruction: 'melt', debris: '#bae6fd' },
  rubber: { label: 'Rubber', durability: 14, density: 0.0012, flammability: 0.3, ignition: 0.85, burnRate: 0.06, heatResistance: 0.3, brittleness: 0.05, impactThreshold: 20, friction: 0.9, restitution: 0.82, destruction: 'pop', debris: '#f472b6' },
  food: { label: 'Food', durability: 6, density: 0.001, flammability: 0.4, ignition: 0.7, burnRate: 0.2, heatResistance: 0.1, brittleness: 0.3, impactThreshold: 30, friction: 0.7, restitution: 0.2, destruction: 'eaten', debris: '#84cc16' },
  unknown: { label: 'Doodle', durability: 6, density: 0.0012, flammability: 0.5, ignition: 0.5, burnRate: 0.15, heatResistance: 0.2, brittleness: 0.7, impactThreshold: 9, friction: 0.5, restitution: 0.1, destruction: 'splinter', debris: '#57534e' },
};

export const MATERIAL_LIST: Material[] = ['wood', 'paper', 'metal', 'stone', 'glass', 'ice', 'rubber'];

export const MATERIAL_SWATCH: Record<Material, string> = {
  wood: '#a16207',
  paper: '#e7e5e4',
  metal: '#94a3b8',
  stone: '#78716c',
  glass: '#67e8f9',
  ice: '#bae6fd',
  rubber: '#f472b6',
  food: '#84cc16',
  unknown: '#a1a1aa',
};

function hexToHsl(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255,
    g = ((n >> 8) & 255) / 255,
    b = (n & 255) / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return [h, s, l];
}

/**
 * Decide the material of a drawn object. An explicit choice always wins;
 * otherwise the object's role/shape and its ink colour give a sensible guess.
 */
export function inferMaterial(items: Item[], kind: string): Material {
  const explicit = items.find((i) => i.material)?.material;
  if (explicit) return explicit;
  const hsl = items.length ? hexToHsl(items[0].color) : null;
  if (hsl) {
    const [h, s, l] = hsl;
    if (s > 0.35 && h >= 18 && h <= 45 && l < 0.6) return 'wood'; // browns / ambers
    if (s > 0.4 && h >= 180 && h <= 200) return 'glass'; // cyan
    if (s > 0.3 && h > 200 && h <= 215 && l > 0.7) return 'ice';
    if (s < 0.12 && l > 0.35 && l < 0.75) return 'metal'; // greys
    if (s > 0.4 && (h >= 300 || h < 10)) return kind === 'ball' ? 'rubber' : 'unknown';
    if (s > 0.35 && h >= 75 && h <= 140) return kind === 'treat' ? 'food' : 'unknown';
  }
  switch (kind) {
    case 'box':
      return 'wood';
    case 'ball':
      return 'rubber';
    case 'platform':
    case 'wall':
      return 'stone';
    case 'obstacle':
      return 'metal';
    case 'treat':
      return 'food';
    case 'doodle':
      return 'paper';
    default:
      return 'unknown';
  }
}
