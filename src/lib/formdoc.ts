// The editable state of a form: the stored JSON documents parsed, filled with defaults and normalized.
import type { StoredForm } from './api';
import {
  defaultProfile,
  defaultRibSettings,
  normalizeProfile,
  withHandles,
  type Glaze,
  type Profile,
  type RibSettings,
} from './geometry';

export function defaultGlaze(): Glaze {
  return { version: 1, finish: 'satin', color: GLAZE_COLORS[0].value, inside: true };
}

/** A small, deliberately limited palette. */
export const GLAZE_COLORS = [
  { key: 'white', value: '#f1ede4' },
  { key: 'cream', value: '#e3d3b3' },
  { key: 'celadon', value: '#a9c2a6' },
  { key: 'blue', value: '#3f6589' },
  { key: 'tenmoku', value: '#4a2c1d' },
  { key: 'black', value: '#262422' },
  { key: 'rust', value: '#a5532b' },
  { key: 'clay', value: '#c9a27e' },
] as const;

function parse<T>(json: string, fallback: () => T): T {
  try {
    const v = JSON.parse(json);
    if (v && typeof v === 'object' && v.version === 1) return { ...fallback(), ...v };
  } catch {
    // fall through
  }
  return fallback();
}

export function parseProfile(json: string): Profile {
  const p = parse(json, defaultProfile);
  // every point gets its Bézier handles (taken from the smooth curve if the document has none)
  return withHandles(normalizeProfile({ ...p, foot: { ...defaultProfile().foot, ...p.foot } }));
}

export function parseRib(json: string): RibSettings {
  const r = parse(json, defaultRibSettings);
  // only the known fields (older documents may carry fields that no longer exist)
  return {
    version: 1,
    thickness: r.thickness,
    bevel: r.bevel,
    batLocator: { ...defaultRibSettings().batLocator, ...r.batLocator },
    // forms from before the hanging hole get it too
    hole: r.hole ?? true,
    exports: Array.isArray(r.exports) ? r.exports : [],
    handleExports: {
      former: Array.isArray(r.handleExports?.former) ? r.handleExports.former : [],
      die: Array.isArray(r.handleExports?.die) ? r.handleExports.die : [],
    },
  };
}

export function parseGlaze(json: string): Glaze {
  return parse(json, defaultGlaze);
}

export interface FormDoc {
  profile: Profile;
  rib: RibSettings;
  glaze: Glaze;
}

export function docFromStored(f: StoredForm): FormDoc {
  return { profile: parseProfile(f.profile), rib: parseRib(f.rib), glaze: parseGlaze(f.glaze) };
}

/** Undo/redo over JSON snapshots. */
export class History<T> {
  private past: string[] = [];
  private future: string[] = [];
  private current: string;

  constructor(initial: T) {
    this.current = JSON.stringify(initial);
  }

  /** Records a new state; does nothing if it equals the current one. */
  push(state: T) {
    const s = JSON.stringify(state);
    if (s === this.current) return;
    this.past.push(this.current);
    if (this.past.length > 200) this.past.shift();
    this.current = s;
    this.future = [];
  }

  undo(): T | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(this.current);
    this.current = prev;
    return JSON.parse(prev);
  }

  redo(): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(this.current);
    this.current = next;
    return JSON.parse(next);
  }

  get canUndo() {
    return this.past.length > 0;
  }

  get canRedo() {
    return this.future.length > 0;
  }
}
