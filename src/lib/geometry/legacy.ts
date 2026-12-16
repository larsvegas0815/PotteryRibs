// Conversion of forms from the old web app (potteryribs.com, Django, repo JackTheRibber).
//
// Old model: rim diameter, height, foot diameter and foot height in fired size (mm). The wall is a
// quadratic B-spline (three.js quadraticCurveTo through the midpoints of the control points) that
// starts on top of a cylindrical foot (foot radius, foot height) and ends at the rim. The control
// points are stored in the *wet* rib coordinates: x relative to the wet foot radius, y absolute.

import type { Glaze, Profile, Pt, RibSettings } from './types';
import { normalizeProfile, wallPolyline } from './profile';
import { defaultRibSettings } from './rib';
import { dist } from './polygon';

export interface LegacyForm {
  id: number;
  name: string;
  status: 'DR' | 'TE' | 'PR';
  diameter: number;
  height: number;
  footDiameter: number;
  footHeight: number;
  ribWidth: number;
  shrinkage: number;
  cncThickness: number;
  addBatLocator: boolean;
  batDiameter: number;
  ribBevel: 'NO' | 'RH' | 'LH';
  dateCreated: string;
  dateModified: string;
  /** in the order the old app used them (by id) */
  controlPoints: { x: number; y: number }[];
}

export interface LegacyCollection {
  id: number;
  name: string;
  forms: LegacyForm[];
}

/** Largest distance (mm) the converted wall may have from the old curve. Far below what throwing
 * can reproduce; tighter values make the converter add many more points that the user then has to edit. */
export const LEGACY_TOLERANCE = 0.5;
// enough for ribbed (wavy) profiles; the old editor allowed any number of control points
const MAX_WALL_POINTS = 48;

/** The old wall in fired size, (r, y), from the top of the foot to the rim. */
export function legacyWall(f: LegacyForm, divisions = 64): Pt[] {
  const s = (100 - f.shrinkage) / 100;
  const footR = f.footDiameter / 2;
  const cps = f.controlPoints.map((p) => ({ r: p.x * s + footR, y: p.y * s }));
  const out: Pt[] = [{ r: footR, y: f.footHeight }];
  let from = out[0];
  cps.forEach((cp, i) => {
    const next = cps[i + 1];
    const to = next ? { r: (cp.r + next.r) / 2, y: (cp.y + next.y) / 2 } : { r: f.diameter / 2, y: f.height };
    for (let k = 1; k <= divisions; k++) {
      const t = k / divisions, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
      out.push({ r: a * from.r + b * cp.r + c * to.r, y: a * from.y + b * cp.y + c * to.y });
    }
    from = to;
  });
  if (cps.length === 0) out.push({ r: f.diameter / 2, y: f.height });
  return out;
}

export interface ConvertedForm {
  profile: Profile;
  rib: RibSettings;
  glaze: Glaze;
  status: 'draft' | 'testing' | 'production';
  /** largest distance between the old and the new wall, mm */
  deviation: number;
}

export function convertLegacyForm(f: LegacyForm): ConvertedForm {
  const footR = f.footDiameter / 2;
  const base: Profile = {
    version: 1,
    rim: { r: f.diameter / 2, y: f.height },
    wall: [],
    // the old foot is a plain cylinder: straight down from the junction, flat base
    foot: {
      junction: { r: footR, y: f.footHeight },
      ring: { outerRadius: footR, innerRadius: footR * 0.8 },
      recess: 0,
      innerRing: null,
    },
    wallThickness: 5,
    shrinkage: f.shrinkage,
  };

  // As few on-curve points as possible (the user edits them later): try 0, 1, 2, ... points, each time
  // spread evenly along the old curve and, alternatively, refined greedily where the error is largest.
  const target = legacyWall(f);
  let best = { profile: normalizeProfile(base), d: maxDeviation(target, normalizeProfile(base)) };
  let greedy = best;
  for (let n = 1; n <= MAX_WALL_POINTS && best.d.d > LEGACY_TOLERANCE; n++) {
    const even = normalizeProfile({ ...base, wall: evenlySpaced(target, n) });
    const g = normalizeProfile({ ...greedy.profile, wall: [...greedy.profile.wall, target[greedy.d.i]] });
    greedy = { profile: g, d: maxDeviation(target, g) };
    for (const c of [{ profile: even, d: maxDeviation(target, even) }, greedy]) {
      if (c.d.d < best.d.d) best = c;
    }
  }
  const profile = best.profile;
  const deviation = best.d;

  const rib: RibSettings = {
    ...defaultRibSettings(),
    thickness: f.cncThickness > 0 ? f.cncThickness : 4,
    bevel: f.ribBevel === 'RH' ? 'right' : f.ribBevel === 'LH' ? 'left' : 'none',
    batLocator: { enabled: f.addBatLocator, batDiameter: f.batDiameter },
    // the old rib width was set by hand; never make the new rib narrower
    minWidth: f.ribWidth > 0 ? f.ribWidth : null,
  };
  const status = f.status === 'PR' ? 'production' : f.status === 'TE' ? 'testing' : 'draft';
  return {
    profile,
    rib,
    glaze: { version: 1, finish: 'satin', color: '#d9d2c5', inside: true },
    status,
    deviation: deviation.d,
  };
}

/** n points at equal arc length along the polyline, without its end points. */
function evenlySpaced(points: Pt[], n: number): Pt[] {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + dist(points[i - 1], points[i]));
  const total = cum.at(-1)!;
  const out: Pt[] = [];
  let k = 1;
  for (let j = 1; j <= n; j++) {
    const s = (total * j) / (n + 1);
    while (k < points.length - 1 && cum[k] < s) k++;
    const a = points[k - 1], b = points[k], seg = cum[k] - cum[k - 1] || 1;
    const t = (s - cum[k - 1]) / seg;
    out.push({ r: a.r + (b.r - a.r) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

/** Largest distance of the target points from the profile's wall, and which target point it is. */
function maxDeviation(target: Pt[], p: Profile): { d: number; i: number } {
  const wall = wallPolyline(p, 48);
  let best = { d: 0, i: 0 };
  target.forEach((q, i) => {
    let m = Infinity;
    for (let k = 0; k < wall.length - 1; k++) m = Math.min(m, segDist(q, wall[k], wall[k + 1]));
    if (m > best.d) best = { d: m, i };
  });
  return best;
}

function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.r - a.r, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return dist(p, a);
  const u = Math.max(0, Math.min(1, ((p.r - a.r) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(a.r + dx * u - p.r, a.y + dy * u - p.y);
}
