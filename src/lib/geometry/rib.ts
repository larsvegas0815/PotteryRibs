import type { Profile, RibSettings } from './types';
import type { Cubic } from './spline';
import { wallCurve, wallPolyline, wetProfile } from './profile';

/** 2D point in rib coordinates: x to the right (away from the vessel), y up, mm, wet size. */
export interface XY {
  x: number;
  y: number;
}

export const BAT_LOCATOR_DEPTH = 6;
/** material between the widest point of the profile and the rib's back edge */
export const RIB_MARGIN = 25;
/** material behind the bat locator step */
export const BAT_LOCATOR_MARGIN = 15;
export const RIB_MIN_WIDTH = 50;

export function defaultRibSettings(): RibSettings {
  return {
    version: 1,
    thickness: 4,
    bevel: 'none',
    batLocator: { enabled: false, batDiameter: 300 },
    minWidth: null,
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

  const width = ribWidth(maxX, batX, settings.minWidth);
  const outline = [...edge, { x: width, y: height }];
  if (batX !== null) {
    // no point at (width, 0): it would be collinear with its neighbours
    outline.push({ x: width, y: -BAT_LOCATOR_DEPTH }, { x: batX, y: -BAT_LOCATOR_DEPTH }, { x: batX, y: 0 });
  } else {
    outline.push({ x: width, y: 0 });
  }

  const wallCubics = wallCurve(w).map((c) => c.map((q) => ({ r: q.r - base, y: q.y })) as Cubic);
  return {
    outline,
    profileCount: edge.length,
    wallCubics,
    junctionY: w.foot.junction.y,
    width,
    height,
    batX,
    warnings,
  };
}

/**
 * Width of the rib (distance from the foot junction to the back edge). Unlike the old web version
 * this works on the wet size and on the widest point of the profile, not just the rim, so bellied
 * forms get enough material at the back, and the bat locator always has material behind its step.
 */
export function ribWidth(maxProfileX: number, batX: number | null, minWidth: number | null): number {
  let w = Math.max(RIB_MIN_WIDTH, maxProfileX + RIB_MARGIN);
  if (batX !== null) w = Math.max(w, batX + BAT_LOCATOR_MARGIN);
  if (minWidth !== null) w = Math.max(w, minWidth);
  return Math.ceil(w);
}
