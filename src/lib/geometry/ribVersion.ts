// Version numbers of the tools made from a form: the rib, the handle former and the extruder die.
// Every export remembers the form's shape; the next export compares what makes that tool with it.
// Unchanged: same number. Changed: the next free number, or the number of an earlier export that
// gave exactly this tool (a tool of that version still fits).
//  - rib: the contour (wet wall from the foot junction to the rim); not its thickness, bevel,
//    bat locator or hanging ring, nor the handle, fill line or glaze
//  - handle former: the curve it gives the handle, and the width of the strap (the strap from the
//    extruder has to fit on the former); not where the handle sits on the cup as such
//  - die: the opening (wet cross-section); not the plate's outer shape, size or thickness
import type { Profile, Pt, ToolExport } from './types';
import type { XY } from './rib';
import { wallPolyline, wetProfile } from './profile';
import { formerOutline, sectionOutline } from './handle';

/** Shapes closer than this (mm, wet size) count as the same. */
export const CONTOUR_TOLERANCE = 0.1;

export type ToolKind = 'rib' | 'former' | 'die';

/** What an export keeps of the profile: the shape, without the fill line (and for the rib without the handle). */
export function snapshotProfile(p: Profile, kind: ToolKind = 'rib'): Profile {
  const s = structuredClone(p);
  if (kind === 'rib') delete s.handle;
  delete s.fillGap;
  return s;
}

/** Whether the two vessels give the same rib contour (within CONTOUR_TOLERANCE). */
export function sameContour(a: Profile, b: Profile, tol = CONTOUR_TOLERANCE): boolean {
  return sameShape(xy(wallPolyline(wetProfile(a), 24)), xy(wallPolyline(wetProfile(b), 24)), tol);
}

/** Whether the two forms give the same handle former: same inner shape and same strap width. */
export function sameFormer(a: Profile, b: Profile, tol = CONTOUR_TOLERANCE): boolean {
  const A = formerOf(a), B = formerOf(b);
  if (!A || !B) return A === B;
  return Math.abs(A.width - B.width) <= tol && sameShape(A.outline, B.outline, tol, true);
}

/** Whether the two forms give the same die opening (wet cross-section). */
export function sameDie(a: Profile, b: Profile, tol = CONTOUR_TOLERANCE): boolean {
  const A = wetHandle(a), B = wetHandle(b);
  if (!A || !B) return A === B;
  return sameShape(sectionOutline(A, 96), sectionOutline(B, 96), tol, true);
}

export const SAME_TOOL: Record<ToolKind, (a: Profile, b: Profile) => boolean> = {
  rib: sameContour,
  former: sameFormer,
  die: sameDie,
};

/** Whether the form makes this tool at all (former and die need a handle). */
export function hasTool(p: Profile, kind: ToolKind): boolean {
  if (kind === 'rib') return true;
  if (!p.handle?.enabled) return false;
  return kind === 'die' || formerOf(p) !== null;
}

function wetHandle(p: Profile) {
  if (!p.handle?.enabled) return null;
  return wetProfile(p).handle ?? null;
}

function formerOf(p: Profile): { outline: XY[]; width: number } | null {
  if (!p.handle?.enabled) return null;
  const wet = wetProfile(p);
  const outline = wet.handle ? formerOutline(wet, wet.handle) : null;
  return outline ? { outline, width: wet.handle!.width } : null;
}

const xy = (pts: Pt[]): XY[] => pts.map((q) => ({ x: q.r, y: q.y }));

/** Both shapes within `tol` of each other (symmetric Hausdorff distance of the outlines). */
function sameShape(a: XY[], b: XY[], tol: number, closed = false): boolean {
  return farthest(a, b, closed) <= tol && farthest(b, a, closed) <= tol;
}

/** Largest distance from a point of `a` to the polyline `b`. */
function farthest(a: XY[], b: XY[], closed: boolean): number {
  const segs = closed && b.length > 2 ? [...b, b[0]] : b;
  let worst = 0;
  for (const p of a) {
    let best = segs.length === 1 ? Math.hypot(p.x - segs[0].x, p.y - segs[0].y) : Infinity;
    for (let i = 0; i < segs.length - 1 && best > 0; i++) best = Math.min(best, segmentDistance(p, segs[i], segs[i + 1]));
    worst = Math.max(worst, best);
  }
  return worst;
}

function segmentDistance(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

export interface VersionState {
  /** the last export, if any */
  last: ToolExport | null;
  /** the version the tool gets when it is exported now */
  version: number;
  /** the tool differs from the last export (or there was none) */
  changed: boolean;
  /** an earlier export (not the last) that gave this tool: the version goes back to its number */
  matches: ToolExport | null;
}

export function versionState(p: Profile, exports: ToolExport[] = [], kind: ToolKind = 'rib'): VersionState {
  const same = SAME_TOOL[kind];
  const last = exports.length ? exports[exports.length - 1] : null;
  if (last && same(last.profile, p)) return { last, version: last.version, changed: false, matches: null };
  for (let i = exports.length - 2; i >= 0; i--) {
    if (same(exports[i].profile, p)) return { last, version: exports[i].version, changed: true, matches: exports[i] };
  }
  const max = exports.reduce((m, e) => Math.max(m, e.version), 0);
  return { last, version: max + 1, changed: true, matches: null };
}

/** The export list after exporting this tool now (the same list if it is the last one's). */
export function recordExport(p: Profile, exports: ToolExport[] = [], kind: ToolKind = 'rib', date = new Date()): ToolExport[] {
  const s = versionState(p, exports, kind);
  if (!s.changed) return exports;
  return [...exports, { version: s.version, date: date.toISOString(), profile: snapshotProfile(p, kind) }];
}

/** The rib's version state. */
export const ribVersionState = (p: Profile, exports: ToolExport[] = []) => versionState(p, exports, 'rib');
