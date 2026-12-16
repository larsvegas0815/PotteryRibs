import type { Foot, Profile, Pt } from './types';
import { catmullRom, sampleCubics, type Cubic } from './spline';
import { dedupe } from './polygon';

export const MIN_RING_WIDTH = 2;

/** A medium mug with a trimmed foot ring. */
export function defaultProfile(): Profile {
  return {
    version: 1,
    rim: { r: 42, y: 100 },
    wall: [{ r: 44, y: 55 }],
    foot: {
      junction: { r: 38, y: 8 },
      ring: { outerRadius: 36, innerRadius: 30 },
      recess: 3,
      innerRing: null,
    },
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
  const junction = { r: Math.max(2 * MIN_RING_WIDTH + 1, p.foot.junction.r), y: jy };
  const outer = clamp(p.foot.ring.outerRadius, MIN_RING_WIDTH + 1, junction.r);
  const inner = clamp(p.foot.ring.innerRadius, 0, outer - MIN_RING_WIDTH);
  let innerRing = p.foot.innerRing;
  if (innerRing) {
    const o = clamp(innerRing.outerRadius, MIN_RING_WIDTH, inner - MIN_RING_WIDTH);
    const i = clamp(innerRing.innerRadius, 0, o - MIN_RING_WIDTH);
    innerRing = o > MIN_RING_WIDTH && inner > 2 * MIN_RING_WIDTH ? { outerRadius: o, innerRadius: i } : null;
  }
  const foot: Foot = {
    junction,
    ring: { outerRadius: outer, innerRadius: inner },
    recess: clamp(p.foot.recess, 0, jy),
    innerRing,
  };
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
    foot: {
      junction: s(p.foot.junction),
      ring: { outerRadius: p.foot.ring.outerRadius * f, innerRadius: p.foot.ring.innerRadius * f },
      recess: p.foot.recess * f,
      innerRing: p.foot.innerRing && {
        outerRadius: p.foot.innerRing.outerRadius * f,
        innerRadius: p.foot.innerRing.innerRadius * f,
      },
    },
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
    foot: {
      ...p.foot,
      junction: { r: p.foot.junction.r * fr, y: p.foot.junction.y * fy },
      ring: { outerRadius: p.foot.ring.outerRadius * fr, innerRadius: p.foot.ring.innerRadius * fr },
      innerRing: p.foot.innerRing && {
        outerRadius: p.foot.innerRing.outerRadius * fr,
        innerRadius: p.foot.innerRing.innerRadius * fr,
      },
    },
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
 * Underside of the finished (trimmed) vessel from the axis out to the foot junction:
 * recess, optional inner ring, foot ring. Flat base if there is no recess.
 */
export function undersidePolyline(p: Profile): Pt[] {
  const { junction, ring, recess, innerRing } = p.foot;
  if (recess <= 0) return [{ r: 0, y: 0 }, { r: ring.outerRadius, y: 0 }, junction];
  const out: Pt[] = [{ r: 0, y: recess }];
  const addRing = (o: number, i: number) => {
    if (i > 0) out.push({ r: i, y: recess });
    out.push({ r: i, y: 0 }, { r: o, y: 0 });
  };
  if (innerRing) {
    addRing(innerRing.outerRadius, innerRing.innerRadius);
    out.push({ r: innerRing.outerRadius, y: recess });
  }
  addRing(ring.outerRadius, ring.innerRadius);
  out.push(junction);
  return dedupe(out);
}

/** Outer contour of the finished vessel: from the axis under the base, around the foot, up to the rim. */
export function outerContour(p: Profile, steps = 32): Pt[] {
  return dedupe([...undersidePolyline(p), ...wallPolyline(p, steps).slice(1)]);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
