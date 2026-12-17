import type { Profile, RibSettings } from './types';
import type { Cubic } from './spline';
import { wallCurve, wallPolyline, wetProfile } from './profile';

/** 2D point in rib coordinates: x to the right (away from the vessel), y up, mm, wet size. */
export interface XY {
  x: number;
  y: number;
}

export const BAT_LOCATOR_DEPTH = 6;
/** material between the widest point of the profile and the rib's back edge: room to hold the rib */
export const RIB_MARGIN = 55;
/** material behind the bat locator step, so the tab is not too narrow */
export const BAT_LOCATOR_MARGIN = 30;
export const RIB_MIN_WIDTH = 70;
/**
 * Hanging ring: a round lug on the upper back corner with a hole in it, outside the rib body, so it
 * works at any rib height. Its centre sits RING_OFFSET diagonally outside the corner, far enough
 * that the hole does not cut into the rib.
 */
export const HOLE_DIAMETER = 8;
export const RING_RADIUS = 8;
export const RING_OFFSET = 3.5;
/** points on the ring's arc */
const RING_STEPS = 48;

export function defaultRibSettings(): RibSettings {
  return {
    version: 1,
    thickness: 4,
    bevel: 'right',
    batLocator: { enabled: false, batDiameter: 150 },
    hole: true,
  };
}

export type RibWarning = 'batTooSmall';

export interface RibShape {
  /**
   * Closed outline. It starts with the profile edge: (0, 0) straight up to the foot junction,
   * then the wall up to the rim; then the back of the rib. x = 0 is the foot junction's radius.
   */
  outline: XY[];
  /** number of leading outline points that belong to the profile edge (they get the bevel) */
  profileCount: number;
  /** the wall as cubics in rib coordinates, for exact SVG output */
  wallCubics: Cubic[];
  /** foot junction height (end of the straight part) */
  junctionY: number;
  width: number;
  height: number;
  /** x of the bat locator step (the bat's edge), if the locator is on */
  batX: number | null;
  /** hanging hole in the ring on the upper back corner (centre and radius), if on */
  hole: { x: number; y: number; r: number } | null;
  warnings: RibWarning[];
}

/**
 * The rib that shapes the full outer contour of the thrown (wet) piece. Below the foot junction it
 * runs straight down to the bat: the foot is trimmed later, and an undercut would leave a thin,
 * fragile tip on the rib.
 */
export function ribShape(profile: Profile, settings: RibSettings, steps = 32): RibShape {
  const w = wetProfile(profile);
  const base = w.foot.junction.r;
  const toRib = (q: { r: number; y: number }): XY => ({ x: q.r - base, y: q.y });

  const wall = wallPolyline(w, steps).map(toRib);
  const edge: XY[] = [{ x: 0, y: 0 }];
  if (w.foot.junction.y > 1e-6) edge.push(...wall);
  else edge.push(...wall.slice(1));

  const height = w.rim.y;
  const maxX = Math.max(...edge.map((q) => q.x));
  const warnings: RibWarning[] = [];

  let batX: number | null = null;
  if (settings.batLocator.enabled) {
    // the bat is a physical object and does not shrink
    const x = settings.batLocator.batDiameter / 2 - base;
    if (x > 0) batX = x;
    else warnings.push('batTooSmall');
  }

  const width = ribWidth(maxX, batX);
  const outline = [...edge, ...(settings.hole ? ringCorner(width, height) : [{ x: width, y: height }])];
  if (batX !== null) {
    // no point at (width, 0): it would be collinear with its neighbours
    outline.push({ x: width, y: -BAT_LOCATOR_DEPTH }, { x: batX, y: -BAT_LOCATOR_DEPTH }, { x: batX, y: 0 });
  } else {
    outline.push({ x: width, y: 0 });
  }

  const hole: RibShape['hole'] = settings.hole
    ? { x: width + RING_OFFSET, y: height + RING_OFFSET, r: HOLE_DIAMETER / 2 }
    : null;

  const wallCubics = wallCurve(w).map((c) => c.map((q) => ({ r: q.r - base, y: q.y })) as Cubic);
  return {
    outline,
    profileCount: edge.length,
    wallCubics,
    junctionY: w.foot.junction.y,
    width,
    height,
    batX,
    hole,
    warnings,
  };
}

/**
 * The upper back corner (x0, y0) replaced by the ring: from the top edge, around the outside of the
 * lug (clockwise, like the rest of the outline), down to the back edge.
 */
function ringCorner(x0: number, y0: number): XY[] {
  const c = { x: x0 + RING_OFFSET, y: y0 + RING_OFFSET };
  const s = Math.sqrt(RING_RADIUS ** 2 - RING_OFFSET ** 2);
  // where the circle meets the top edge (y = y0) and the back edge (x = x0)
  const a0 = Math.atan2(-RING_OFFSET, -s);
  let a1 = Math.atan2(-s, -RING_OFFSET);
  if (a1 > a0) a1 -= 2 * Math.PI;
  const pts: XY[] = [{ x: c.x - s, y: y0 }];
  for (let k = 1; k < RING_STEPS; k++) {
    const a = a0 + ((a1 - a0) * k) / RING_STEPS;
    pts.push({ x: c.x + RING_RADIUS * Math.cos(a), y: c.y + RING_RADIUS * Math.sin(a) });
  }
  pts.push({ x: x0, y: c.y - s });
  return pts;
}

/**
 * Width of the rib (distance from the foot junction to the back edge). Unlike the old web version
 * this works on the wet size and on the widest point of the profile, not just the rim, so bellied
 * forms get enough material at the back, and the bat locator always has material behind its step.
 */
export function ribWidth(maxProfileX: number, batX: number | null): number {
  let w = Math.max(RIB_MIN_WIDTH, maxProfileX + RIB_MARGIN);
  if (batX !== null) w = Math.max(w, batX + BAT_LOCATOR_MARGIN);
  return Math.ceil(w);
}
