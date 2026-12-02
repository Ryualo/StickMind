// Core shared types for StickMind.

export interface Vec {
  x: number;
  y: number;
}

export interface StrokePoint extends Vec {
  p: number; // pressure 0..1
}

export type ToolId = 'brush' | 'pencil' | 'eraser' | 'shape' | 'text' | 'select' | 'move';
export type ShapeType = 'rect' | 'ellipse' | 'line' | 'triangle';
export type PropRole = 'box' | 'ball' | 'platform' | 'wall' | 'obstacle' | 'treat';
export type Material = 'wood' | 'paper' | 'metal' | 'stone' | 'glass' | 'ice' | 'rubber' | 'food' | 'unknown';

interface ItemBase {
  id: string;
  color: string;
  opacity: number;
  /** physical material when it becomes part of the world (auto-detected if absent) */
  material?: Material;
}

export interface StrokeItem extends ItemBase {
  kind: 'stroke';
  tool: 'brush' | 'pencil';
  size: number;
  points: StrokePoint[];
}

export interface ShapeItem extends ItemBase {
  kind: 'shape';
  shape: ShapeType;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  size: number;
  fill: boolean;
  role?: PropRole; // explicit physics role (objects added from the Play dock)
}

export interface TextItem extends ItemBase {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  size: number;
}

export type Item = StrokeItem | ShapeItem | TextItem;

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  items: Item[];
}

export interface DocState {
  layers: Layer[];
  activeLayerId: string;
}

export type Background = 'white' | 'paper' | 'slate' | 'blueprint';

// ---------- Skeleton ----------
export type JointId =
  | 'head'
  | 'neck'
  | 'hip'
  | 'shoulderL'
  | 'elbowL'
  | 'handL'
  | 'shoulderR'
  | 'elbowR'
  | 'handR'
  | 'hipL'
  | 'kneeL'
  | 'footL'
  | 'hipR'
  | 'kneeR'
  | 'footR';

export type Joints = Record<JointId, Vec>;

export interface Skeleton {
  joints: Joints;
  headRadius: number;
  /** Which limbs actually exist in the drawing (others are virtual). */
  has: { armL: boolean; armR: boolean; legL: boolean; legR: boolean };
  confidence: number; // 0..1 recognition confidence
}

// ---------- Personality ----------
export type TraitId =
  | 'curious'
  | 'playful'
  | 'chaotic'
  | 'calm'
  | 'brave'
  | 'shy'
  | 'energetic'
  | 'mischievous';

export type Traits = Record<TraitId, number>;

export type AbilityId =
  | 'flight'
  | 'teleport'
  | 'energyBlast'
  | 'superSpeed'
  | 'superStrength'
  | 'shield'
  | 'fire'
  | 'ice'
  | 'gravity'
  | 'invisibility';

export interface AbilityState {
  id: AbilityId;
  /** 0..1 how strongly the character is attuned. >= 0.5 means usable. */
  affinity: number;
  discovered: boolean;
  uses: number;
  /** 0..1 skill from practice; scales power and reliability */
  proficiency?: number;
}

export type EmotionId = 'happiness' | 'anger' | 'fear' | 'sadness' | 'curiosity' | 'frustration' | 'excitement';
export type Emotions = Record<EmotionId, number>;

export interface Relationship {
  trust: number;
  affection: number;
  familiarity: number;
  annoyance: number;
  fearOfUser: number;
}

export interface BodySnapshot {
  health: number;
  fatigue: number;
}

export type NeedId = 'rest' | 'fun' | 'social' | 'novelty' | 'safety' | 'mastery' | 'hunger';
export type Needs = Record<NeedId, number>;

export interface CharacterProfile {
  id: string;
  name: string;
  createdAt: number;
  lastSeen: number;
  traits: Traits;
  abilities: AbilityState[];
  /** Stroke copies used for the living character (rest pose, world coords). */
  strokes: Item[];
  /** Ids of source items in the document (hidden while alive). */
  sourceItemIds: string[];
  skeleton: Skeleton;
  headItemId: string | null;
  stats: { awakenings: number; distance: number; jumps: number; praise: number };
  /** schema 2+: dynamic inner state, saved so the character picks up where it left off */
  schemaVersion?: number;
  emotions?: Emotions;
  relationship?: Relationship;
  body?: BodySnapshot;
  needs?: Needs;
}

/** A structured episodic memory: what happened, to what, how it felt. */
export interface Experience {
  id: string;
  characterId: string;
  t: number;
  /** event type, e.g. "user.poked", "object.destroyed", "character.hurt" */
  what: string;
  /** stable object key (first doc item id) if an object was involved */
  obj?: string;
  objKind?: string;
  material?: string;
  byUser: boolean;
  /** dominant feeling at the time */
  feeling: string;
  valence: number; // -1..1
  outcome: 'positive' | 'negative' | 'neutral';
  /** what the character did next */
  followUp?: string;
  importance: number; // 0..1
}

// ---------- Memory ----------
export interface Memory {
  id: string;
  characterId: string;
  /** event key, e.g. "pushed", "praised", "player_drew" */
  event: string;
  /** context, e.g. "box", "cursor", "jump" */
  context: string;
  timestamp: number;
  firstSeen: number;
  /** behaviour key this memory biases, e.g. "approach:box" */
  learnedBehaviour: string;
  /** -1 (aversion) .. 1 (preference) */
  preference: number;
  /** 0..1 how sure the character is about it */
  confidence: number;
  count: number;
}

export interface Moment {
  id: string;
  characterId: string;
  text: string;
  timestamp: number;
  icon: string;
}
