import type { Profile, Pt } from './types';
import { offsetPolyline, removeLoops, revolvedVolume, lerp } from './polygon';
import { baseHeight, outerContour, wallPolyline, wetProfile } from './profile';

/** Height of the inside floor: the base is as thick as the wall above the highest part of the underside. */
export function floorHeight(p: Profile): number {
  return baseHeight(p) + p.wallThickness;
}

/**
 * Inner contour of a vessel whose wall (foot junction → rim) is offset inwards by `thickness(y)`,
 * from the inside floor (on the axis side) up to the rim height.
 */
function innerContourWith(p: Profile, thickness: (y: number) => number, floorY: number, steps: number): Pt[] {
  const H = p.rim.y;
  // walking up the wall, "left" is towards the axis: that is the inside
  let inner = removeLoops(offsetPolyline(wallPolyline(p, steps), (q) => thickness(q.y)));
  inner = inner.map((q) => ({ r: Math.max(0, q.r), y: q.y }));

  // top: end exactly at the rim height
  const top = lastIndexWhere(inner, (q) => q.y <= H);
  if (top < inner.length - 1 && top >= 0) {
    const a = inner[top], b = inner[top + 1];
    inner = [...inner.slice(0, top + 1), lerp(a, b, (H - a.y) / (b.y - a.y))];
  } else if (top === inner.length - 1) {
    const last = inner[inner.length - 1];
    const prev = inner[inner.length - 2] ?? last;
    if (last.y < H) {
      const dy = last.y - prev.y;
      // continue the last direction up to the rim height, or straight up if it runs downwards
      const r = dy > 1e-9 ? last.r + ((last.r - prev.r) * (H - last.y)) / dy : last.r;
      inner.push({ r: Math.max(0, r), y: H });
    }
  }

  // bottom: start at the floor, using the last place where the wall comes up through it
  const below = lastIndexWhere(inner, (q) => q.y < floorY);
  if (below >= 0 && below < inner.length - 1) {
    const a = inner[below], b = inner[below + 1];
    inner = [lerp(a, b, (floorY - a.y) / (b.y - a.y)), ...inner.slice(below + 1)];
  } else if (below === inner.length - 1) {
    // the whole wall is below the floor: no cavity
    return [{ r: 0, y: floorY }, { r: 0, y: H }];
  } else {
    inner = [{ r: inner[0].r, y: floorY }, ...inner];
  }
  return [{ r: 0, y: floorY }, ...inner];
}

/** Inner contour of the finished piece, from the axis at the inside floor up to the rim. */
export function innerContour(p: Profile, steps = 32): Pt[] {
  return innerContourWith(p, () => p.wallThickness, floorHeight(p), steps);
}

/** Closed cross-section (right half) of the finished piece, for the lathe mesh of the 3D preview. */
export function crossSection(p: Profile, steps = 32): Pt[] {
  const outer = outerContour(p, steps);
  const inner = innerContour(p, steps);
  return [...outer, ...inner.slice().reverse()];
}

/** Capacity of the finished piece filled to the rim, in ml. */
export function capacityMl(p: Profile): number {
  const inner = innerContour(p);
  return revolvedVolume([...inner, { r: 0, y: p.rim.y }]) / 1000;
}

export interface ClayOptions {
  /** wall thickness at the bottom relative to the rim when throwing (thrown pots are thicker below) */
  bottomFactor: number;
  /** density of plastic clay, g/cm³ */
  density: number;
  /** extra for trimming and handling losses, fraction */
  allowance: number;
}

export const DEFAULT_CLAY: ClayOptions = { bottomFactor: 2, density: 1.9, allowance: 0.1 };

/**
 * Clay to weigh out for throwing the piece. The thrown (wet) body has the full outer contour that
 * the rib shapes, i.e. below the foot junction it is a solid cylinder that is trimmed later, and
 * its wall gets thinner from `bottomFactor × wall thickness` at the foot to the wall thickness at the rim.
 */
export function clayEstimate(p: Profile, options: Partial<ClayOptions> = {}) {
  const o = { ...DEFAULT_CLAY, ...options };
  const w = wetProfile(p);
  const H = w.rim.y, J = w.foot.junction;
  const t = w.wallThickness;
  const thickness = (y: number) => {
    const u = Math.min(1, Math.max(0, (y - J.y) / Math.max(1e-9, H - J.y)));
    return t * (o.bottomFactor + (1 - o.bottomFactor) * u);
  };
  const floorY = floorHeight(w);
  const outer = [{ r: 0, y: 0 }, { r: J.r, y: 0 }, ...wallPolyline(w)];
  const inner = innerContourWith(w, thickness, floorY, 32);
  const volumeMm3 = revolvedVolume([...outer, ...inner.slice().reverse()]);
  const volumeCm3 = volumeMm3 / 1000;
  return { volumeCm3, weightG: volumeCm3 * o.density * (1 + o.allowance) };
}

function lastIndexWhere<T>(a: T[], f: (x: T) => boolean): number {
  for (let i = a.length - 1; i >= 0; i--) if (f(a[i])) return i;
  return -1;
}
