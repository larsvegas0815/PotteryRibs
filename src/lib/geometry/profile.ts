import type { Foot, Profile, Pt } from './types';
import { catmullRom, sampleCubics, type Cubic } from './spline';
import { dedupe } from './polygon';

/** A medium mug with a trimmed foot. */
export function defaultProfile(): Profile {
  return {
    version: 1,
    rim: { r: 42, y: 100 },
    wall: [{ r: 44, y: 55 }],
    foot: { junction: { r: 36, y: 6 } },
    wallThickness: 5,
    shrinkage: 15,
  };
}

export function wetFactor(profile: Profile): number {
  return 1 / (1 - profile.shrinkage / 100);
}

/** Brings a profile into a consistent state: everything inside the vessel's bounds, rings inside each other. */
export function normalizeProfile(p: Profile): Profile {
  const rim = { r: Math.max(5, p.rim.r), y: Math.max(5, p.rim.y) };
  const jy = clamp(p.foot.junction.y, 0, rim.y - 1);
  const foot: Foot = { junction: { r: Math.max(3, p.foot.junction.r), y: jy } };
  const wall = p.wall
    .map((w) => ({ r: Math.max(0.5, w.r), y: w.y }))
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

/** Scales all lengths (used for the wet size). */
export function scaleProfile(p: Profile, f: number): Profile {
  const s = (q: Pt): Pt => ({ r: q.r * f, y: q.y * f });
  return {
    ...p,
    rim: s(p.rim),
    wall: p.wall.map(s),
    foot: { junction: s(p.foot.junction) },
    wallThickness: p.wallThickness * f,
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
    rim: { r: rimRadius, y: height },
    wall: p.wall.map((w) => ({ r: w.r * fr, y: w.y * fy })),
    foot: { junction: { r: p.foot.junction.r * fr, y: p.foot.junction.y * fy } },
  });
}

/** The wall as cubic Bézier segments from the foot junction up to the rim. */
export function wallCurve(p: Profile): Cubic[] {
  return catmullRom([p.foot.junction, ...p.wall, p.rim]);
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
