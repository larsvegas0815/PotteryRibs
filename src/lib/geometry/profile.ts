import { FILL_GAP_DEFAULT, FILL_GAP_MAX, type Foot, type Node, type Profile, type Pt } from './types';
import { catmullRom, cubicAt, sampleCubics, type Cubic } from './spline';
import { dedupe } from './polygon';
import { normalizeHandle, scaleHandle } from './handle';

/** A medium mug with a trimmed foot. */
export function defaultProfile(): Profile {
  return {
    version: 1,
    rim: { r: 42, y: 100 },
    wall: [{ r: 44, y: 55 }],
    foot: { junction: { r: 36, y: 6 } },
    wallThickness: 4,
    shrinkage: 15,
    fillGap: FILL_GAP_DEFAULT,
  };
}

export function wetFactor(profile: Profile): number {
  return 1 / (1 - profile.shrinkage / 100);
}

/** Brings a profile into a consistent state: everything inside the vessel's bounds, rings inside each other. */
export function normalizeProfile(p: Profile): Profile {
  const n = normalizeShape(p);
  n.fillGap = clamp(p.fillGap ?? FILL_GAP_DEFAULT, 0, maxFillGap(n));
  if (p.handle) n.handle = normalizeHandle(p.handle, n);
  return n;
}

/** Margin between the inside floor and the lowest fill level, mm. */
const FILL_ABOVE_FLOOR = 2;

/**
 * Largest fill gap for this vessel: FILL_GAP_MAX, but the fill level stays a little above the
 * inside floor (flat pieces), so the fill line can always be seen and grabbed.
 */
export function maxFillGap(p: Profile): number {
  const floor = baseHeight(p) + p.wallThickness;
  return clamp(p.rim.y - floor - FILL_ABOVE_FLOOR, 0, FILL_GAP_MAX);
}

function normalizeShape(p: Profile): Profile {
  const rim = node(p.rim, Math.max(5, p.rim.r), Math.max(5, p.rim.y));
  const jy = clamp(p.foot.junction.y, 0, rim.y - 1);
  const foot: Foot = { junction: node(p.foot.junction, Math.max(3, p.foot.junction.r), jy) };
  const wall = p.wall
    .map((w) => node(w, Math.max(0.5, w.r), w.y))
    .filter((w) => w.y > jy && w.y < rim.y)
    .sort((a, b) => a.y - b.y);
  return {
    version: 1,
    rim,
    wall,
    foot,
    wallThickness: clamp(p.wallThickness, 1, 30),
    shrinkage: clamp(p.shrinkage, 0, 30),
  };
}

/** Copy of a node at a new position, with its handles. */
function node(src: Node, r: number, y: number): Node {
  const n: Node = { r, y };
  if (src.hin) n.hin = { r: src.hin.r, y: src.hin.y };
  if (src.hout) n.hout = { r: src.hout.r, y: src.hout.y };
  if (src.corner) n.corner = true;
  return n;
}

/** Scales a node and its handles by fr horizontally and fy vertically. */
function scaleNode(q: Node, fr: number, fy: number): Node {
  const n = node(q, q.r * fr, q.y * fy);
  if (n.hin) n.hin = { r: n.hin.r * fr, y: n.hin.y * fy };
  if (n.hout) n.hout = { r: n.hout.r * fr, y: n.hout.y * fy };
  return n;
}

/** Scales all lengths (used for the wet size). */
export function scaleProfile(p: Profile, f: number): Profile {
  const s = (q: Node): Node => scaleNode(q, f, f);
  return {
    ...p,
    rim: s(p.rim),
    wall: p.wall.map(s),
    foot: { junction: s(p.foot.junction) },
    wallThickness: p.wallThickness * f,
    ...(p.handle ? { handle: scaleHandle(p.handle, f) } : {}),
  };
}

/** Wet (thrown) size of the vessel. */
export function wetProfile(p: Profile): Profile {
  return scaleProfile(p, wetFactor(p));
}

/**
 * New rim radius / height, e.g. from the dimension handle in the editor. The wall points and
 * the foot junction follow proportionally, so the shape is kept; foot ring radii follow the diameter.
 */
export function resizeProfile(p: Profile, rimRadius: number, height: number): Profile {
  const fr = rimRadius / p.rim.r, fy = height / p.rim.y;
  return normalizeProfile({
    ...p,
    rim: scaleNode(p.rim, fr, fy),
    wall: p.wall.map((w) => scaleNode(w, fr, fy)),
    foot: { junction: scaleNode(p.foot.junction, fr, fy) },
    ...(p.handle ? { handle: scaleHandle(p.handle, fr, fy, 1) } : {}),
  });
}

/** The on-curve points of the wall: foot junction, wall points, rim. */
export function wallNodes(p: Profile): Node[] {
  return [p.foot.junction, ...p.wall, p.rim];
}

const add = (a: Pt, b: Pt): Pt => ({ r: a.r + b.r, y: a.y + b.y });
const sub = (a: Pt, b: Pt): Pt => ({ r: a.r - b.r, y: a.y - b.y });

/**
 * The wall as cubic Bézier segments from the foot junction up to the rim. Handles that a node does
 * not have come from a smooth curve through the points.
 */
export function wallCurve(p: Profile): Cubic[] {
  const ns = wallNodes(p);
  return catmullRom(ns).map(([a, c1, c2, b], i): Cubic => {
    const A = ns[i], B = ns[i + 1];
    return [a, A.hout ? add(A, A.hout) : c1, B.hin ? add(B, B.hin) : c2, b];
  });
}

/** The profile with every handle set explicitly (same curve), so that editing one point keeps the rest. */
export function withHandles(p: Profile): Profile {
  const curve = wallCurve(p);
  const ns = wallNodes(p).map((n) => node(n, n.r, n.y));
  curve.forEach(([a, c1, c2, b], i) => {
    ns[i].hout = sub(c1, a);
    ns[i + 1].hin = sub(c2, b);
  });
  delete ns[0].hin;
  delete ns[ns.length - 1].hout;
  return { ...p, foot: { junction: ns[0] }, wall: ns.slice(1, -1), rim: ns[ns.length - 1] };
}

/** Closest place on the wall curve to `q`: segment index, curve parameter, distance. */
export function nearestOnWall(p: Profile, q: Pt): { seg: number; t: number; d: number } {
  let best = { seg: 0, t: 0, d: Infinity };
  wallCurve(p).forEach((c, seg) => {
    for (let k = 0; k <= 64; k++) {
      const pt = cubicAt(c, k / 64);
      const d = Math.hypot(pt.r - q.r, pt.y - q.y);
      if (d < best.d) best = { seg, t: k / 64, d };
    }
  });
  return best;
}

/**
 * Inserts a wall point on the curve at segment `seg`, parameter `t`, without changing the shape
 * (de Casteljau split). Returns the new profile and the index of the new point in `wall`.
 */
export function splitWall(p: Profile, seg: number, t: number): { profile: Profile; index: number } {
  const q = withHandles(p);
  const [a, c1, c2, b] = wallCurve(q)[seg];
  const l = (u: Pt, v: Pt) => ({ r: u.r + (v.r - u.r) * t, y: u.y + (v.y - u.y) * t });
  const ab = l(a, c1), bc = l(c1, c2), cd = l(c2, b);
  const abc = l(ab, bc), bcd = l(bc, cd);
  const m = l(abc, bcd);
  const ns = wallNodes(q);
  ns[seg].hout = sub(ab, a);
  ns[seg + 1].hin = sub(cd, b);
  const mid: Node = { r: m.r, y: m.y, hin: sub(abc, m), hout: sub(bcd, m) };
  ns.splice(seg + 1, 0, mid);
  return {
    profile: { ...q, foot: { junction: ns[0] }, wall: ns.slice(1, -1), rim: ns[ns.length - 1] },
    index: seg,
  };
}

/** The wall as a polyline from the foot junction up to the rim. */
export function wallPolyline(p: Profile, steps = 32): Pt[] {
  return dedupe(sampleCubics(wallCurve(p), steps));
}

/**
 * Underside of the finished (trimmed) vessel from the axis out to the foot junction. The foot ring
 * is as thick as the wall and stands on the table; inside it the base is flush with the junction height.
 * Flat base without a foot height, or if the foot is too small for a ring.
 */
export function undersidePolyline(p: Profile): Pt[] {
  const J = p.foot.junction;
  const inner = J.r - p.wallThickness;
  if (J.y <= 1e-6 || inner < 1) return dedupe([{ r: 0, y: 0 }, { r: J.r, y: 0 }, J]);
  return [
    { r: 0, y: J.y },
    { r: inner, y: J.y },
    { r: inner, y: 0 },
    { r: J.r, y: 0 },
    J,
  ];
}

/** Height of the underside of the base (inside the foot ring). */
export function baseHeight(p: Profile): number {
  return p.foot.junction.r - p.wallThickness < 1 ? 0 : p.foot.junction.y;
}

/** Outer contour of the finished vessel: from the axis under the base, around the foot, up to the rim. */
export function outerContour(p: Profile, steps = 32): Pt[] {
  return dedupe([...undersidePolyline(p), ...wallPolyline(p, steps).slice(1)]);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
