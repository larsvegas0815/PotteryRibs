import { FILL_GAP_DEFAULT, FILL_GAP_MAX, type Profile, type Pt } from './types';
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

/**
 * Rounds the top of the wall: both walls are shortened by half the wall thickness (measured along
 * them) and joined by a half round that ends at the rim height. `outer` and `inner` run upwards and
 * end at the rim. Returns the shortened walls and the arc from the outer to the inner wall.
 */
export function roundRim(outer: Pt[], inner: Pt[], steps = 12): { outer: Pt[]; arc: Pt[]; inner: Pt[] } {
  const O = outer[outer.length - 1], I = inner[inner.length - 1];
  const w = Math.hypot(O.r - I.r, O.y - I.y);
  if (outer.length < 2 || inner.length < 2 || w < 0.5) return { outer, arc: [], inner };
  const b = w / 2;
  const o = cutFromEnd(outer, b), i = cutFromEnd(inner, b);
  // a cubic with handles along the walls: 4/3 of the radius makes it close to a half circle
  const k = (4 / 3) * b;
  const A = o.end, B = i.end;
  const c1 = { r: A.r + o.dir.r * k, y: A.y + o.dir.y * k };
  const c2 = { r: B.r + i.dir.r * k, y: B.y + i.dir.y * k };
  const arc: Pt[] = [];
  for (let s = 1; s < steps; s++) {
    const t = s / steps, u = 1 - t;
    const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
    arc.push({ r: w0 * A.r + w1 * c1.r + w2 * c2.r + w3 * B.r, y: w0 * A.y + w1 * c1.y + w2 * c2.y + w3 * B.y });
  }
  return { outer: o.pts, arc, inner: i.pts };
}

/** The polyline without its last `len` mm, and the unit direction of travel where it now ends. */
function cutFromEnd(pts: Pt[], len: number): { pts: Pt[]; end: Pt; dir: Pt } {
  let left = len;
  for (let j = pts.length - 1; j > 0; j--) {
    const a = pts[j - 1], b = pts[j];
    const d = Math.hypot(b.r - a.r, b.y - a.y);
    if (d >= left && d > 1e-9) {
      const end = lerp(b, a, left / d);
      return { pts: [...pts.slice(0, j), end], end, dir: { r: (b.r - a.r) / d, y: (b.y - a.y) / d } };
    }
    left -= d;
  }
  const a = pts[0], b = pts[1];
  const d = Math.hypot(b.r - a.r, b.y - a.y) || 1;
  return { pts: [a], end: a, dir: { r: (b.r - a.r) / d, y: (b.y - a.y) / d } };
}

/** Closed cross-section (right half) of the finished piece, with the rounded rim. */
export function crossSection(p: Profile, steps = 32): Pt[] {
  const r = roundRim(outerContour(p, steps), innerContour(p, steps));
  return [...r.outer, ...r.arc, ...r.inner.slice().reverse()];
}

/**
 * How far a second, identical piece set on top sits above the first (stacking). The upper piece
 * slides down along the axis until it touches: at every radius its lowest material must stay above
 * the highest material of the lower piece. Equals the height for straight cylinders.
 */
export function stackOffset(p: Profile, samples = 300): number {
  const sec = crossSection(p, 24);
  const maxR = Math.max(...sec.map((q) => q.r));
  let dy = 0;
  for (let k = 0; k < samples; k++) {
    const r = (maxR * (k + 0.5)) / samples;
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < sec.length; j++) {
      const a = sec[j], b = sec[(j + 1) % sec.length];
      if ((a.r - r) * (b.r - r) > 0 || a.r === b.r) continue;
      const y = a.y + ((b.y - a.y) * (r - a.r)) / (b.r - a.r);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    if (hi > lo) dy = Math.max(dy, hi - lo);
  }
  return dy;
}

/** Height the capacity is computed to: the fill gap below the rim. */
export function fillLevel(p: Profile): number {
  return p.rim.y - Math.min(Math.max(p.fillGap ?? FILL_GAP_DEFAULT, 0), FILL_GAP_MAX);
}

/**
 * Inside contour from the axis at the floor up to where it first reaches the fill level; the
 * last point lies on the water surface. Empty when the level is at or below the floor.
 */
export function filledContour(p: Profile): Pt[] {
  const inner = innerContour(p);
  const L = fillLevel(p);
  if (inner[0].y >= L) return [];
  const out: Pt[] = [inner[0]];
  for (let j = 1; j < inner.length; j++) {
    const a = inner[j - 1], b = inner[j];
    if (b.y >= L) {
      out.push(b.y === a.y ? b : lerp(a, b, (L - a.y) / (b.y - a.y)));
      return out;
    }
    out.push(b);
  }
  return out;
}

/** Capacity of the finished piece filled to the fill level (fill gap below the rim), in ml. */
export function capacityMl(p: Profile): number {
  const c = filledContour(p);
  if (c.length < 2) return 0;
  return revolvedVolume([...c, { r: 0, y: c[c.length - 1].y }]) / 1000;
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
