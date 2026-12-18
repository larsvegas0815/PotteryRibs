// The handle: centre line in the side view, cross-section, and the parts made from it
// (3D sweep, handle former, die plate for the extruder). Lengths in mm, fired size unless "wet".
import type { DieShape, Handle, HandleSectionKind, Node, Profile, Pt } from './types';
import { catmullRom, sampleCubics, cubicAt, type Cubic } from './spline';
import { dedupe, dist, offsetPolyline, removeLoops, signedArea, lerp } from './polygon';
import { wallPolyline, wetProfile } from './profile';
import type { XY } from './rib';
import { prism, type Triangles } from './ribMesh';

export const HANDLE_SECTIONS: HandleSectionKind[] = ['oval', 'rounded', 'curved', 'free'];
export const DIE_SHAPES: DieShape[] = ['round', 'square'];
/** smallest rim of material around the hole of the die plate */
export const DIE_MIN_RIM = 5;
/** largest bend of the curved section, relative to half its width */
const MAX_SAG = 0.6;
/** corner radius of the square section, percent */
export const CORNER_DEFAULT = 70;

/** Free cross-section to start from (right half): a strap with a shallow groove on the outside. */
export function defaultFreeHalf(): Pt[] {
  return [
    { r: 0, y: 0.6 },
    { r: 0.7, y: 1 },
    { r: 1, y: 0 },
    { r: 0.75, y: -0.9 },
    { r: 0, y: -1 },
  ];
}

/**
 * A handle for this vessel: attached at about a third and four fifths of the wall, one point in
 * between, with handles that give a rounded D shape.
 */
export function defaultHandle(p: Profile): Handle {
  const J = p.foot.junction.y, H = p.rim.y;
  const span = H - J;
  const top = J + span * 0.8, bottom = J + span * 0.3;
  const rt = outerRadiusAt(p, top), rb = outerRadiusAt(p, bottom);
  const reach = Math.min(45, Math.max(22, (top - bottom) * 0.55));
  const k = (top - bottom) * 0.32;
  return {
    enabled: true,
    top,
    bottom,
    topOut: { r: reach * 0.6, y: span * 0.04 },
    bottomIn: { r: reach * 0.5, y: 0 },
    points: [{ r: Math.max(rt, rb) + reach, y: top - (top - bottom) * 0.42, hin: { r: 0, y: k }, hout: { r: 0, y: -k } }],
    section: 'oval',
    width: 20,
    thickness: 9,
    curve: 0.5,
    corner: CORNER_DEFAULT,
    freeHalf: defaultFreeHalf(),
    die: { shape: 'round', size: 100, height: 60, thickness: 5 },
  };
}

/** Radius of the outer wall at height y (outermost crossing), clamped to the wall's ends. */
export function outerRadiusAt(p: Profile, y: number, wall = wallPolyline(p, 24)): number {
  let best = -Infinity;
  for (let i = 0; i < wall.length - 1; i++) {
    const a = wall[i], b = wall[i + 1];
    if ((a.y - y) * (b.y - y) <= 0 && a.y !== b.y) best = Math.max(best, a.r + ((b.r - a.r) * (y - a.y)) / (b.y - a.y));
  }
  if (best > -Infinity) return best;
  return y <= wall[0].y ? wall[0].r : wall[wall.length - 1].r;
}

const copyPt = (q: Pt | undefined): Pt | undefined => (q ? { r: q.r, y: q.y } : undefined);

function copyNode(q: Node, r = q.r, y = q.y): Node {
  const n: Node = { r, y };
  if (q.hin) n.hin = copyPt(q.hin);
  if (q.hout) n.hout = copyPt(q.hout);
  if (q.corner) n.corner = true;
  return n;
}

/**
 * Brings a handle into a consistent state for this (already normalized) vessel shape. Every
 * Bézier handle is set explicitly (taken from the smooth curve where one is missing).
 */
export function normalizeHandle(h: Handle, p: Profile): Handle {
  const width = clamp(h.width, 3, 80), thickness = clamp(h.thickness, 2, 40);
  const lo = p.foot.junction.y + 2, hi = p.rim.y - 2;
  const top = clamp(h.top, lo + 4, hi);
  const bottom = clamp(h.bottom, lo, top - 4);
  const points = (h.points ?? []).map((q) => copyNode(q, Math.max(0, q.r), q.y));
  if (points.length === 0) points.push({ r: outerRadiusAt(p, (top + bottom) / 2) + 30, y: (top + bottom) / 2 });
  const shape = DIE_SHAPES.includes(h.die?.shape) ? h.die.shape : 'round';
  const size = clamp(h.die?.size ?? 100, 20, 300);
  const n: Handle = {
    enabled: !!h.enabled,
    top,
    bottom,
    topOut: copyPt(h.topOut),
    bottomIn: copyPt(h.bottomIn),
    points,
    section: HANDLE_SECTIONS.includes(h.section) ? h.section : 'oval',
    width,
    thickness,
    curve: clamp(h.curve ?? 0.5, -1, 1),
    corner: clamp(h.corner ?? CORNER_DEFAULT, 0, 100),
    freeHalf: normalizeFreeHalf(h.freeHalf),
    die: {
      shape,
      size,
      height: clamp(h.die?.height ?? size, 20, 300),
      thickness: clamp(h.die?.thickness ?? 5, 1, 30),
    },
  };
  return withTangents(p, n);
}

/** The handle with every Bézier handle set (same curve). */
function withTangents(p: Profile, h: Handle): Handle {
  const curve = handleCurve(p, h);
  const ns = handleNodes(p, h);
  const out = { ...h, points: h.points.map((q) => copyNode(q)) };
  curve.forEach(([a, c1, c2, b], i) => {
    const hout = { r: c1.r - a.r, y: c1.y - a.y }, hin = { r: c2.r - b.r, y: c2.y - b.y };
    if (i === 0) out.topOut = hout;
    else out.points[i - 1].hout = hout;
    if (i === ns.length - 2) out.bottomIn = hin;
    else out.points[i].hin = hin;
  });
  return out;
}

/** Full outline of the free section (closed): the right half and its mirror image. */
export function freeLoop(half: Pt[]): Pt[] {
  const mirror = half.slice(1, -1).reverse().map((q) => ({ r: -q.r, y: q.y }));
  return [...half, ...mirror];
}

/** Right half of the free section: ends on the centre line, scaled so the outline fills −1 … 1. */
export function normalizeFreeHalf(half: Pt[] | undefined): Pt[] {
  let pts = half && half.length >= 3 ? half.map((q) => ({ r: Math.max(0, q.r), y: q.y })) : defaultFreeHalf();
  pts[0].r = 0;
  pts[pts.length - 1].r = 0;
  // the curve's shape depends a little on the scaling (centripetal spline): a few rounds settle it
  for (let k = 0; k < 4; k++) {
    const box = bounds(sampleCubics(closedCurve(freeLoop(pts)), 16));
    const sx = box.maxR, sy = (box.maxY - box.minY) / 2;
    if (sx < 1e-6 || sy < 1e-6) return defaultFreeHalf();
    const cy = (box.maxY + box.minY) / 2;
    // already in shape: leave it, so saving again does not change it
    if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6 && Math.abs(cy) < 1e-6) break;
    pts = pts.map((q) => ({ r: q.r / sx, y: (q.y - cy) / sy }));
  }
  return pts;
}

/** Scales the handle's lengths (wet size): everything but the free section's units and the die plate. */
export function scaleHandle(h: Handle, fr: number, fy = fr, fs = fr): Handle {
  const sp = (q: Pt | undefined) => (q ? { r: q.r * fr, y: q.y * fy } : undefined);
  return {
    ...h,
    top: h.top * fy,
    bottom: h.bottom * fy,
    topOut: sp(h.topOut),
    bottomIn: sp(h.bottomIn),
    points: h.points.map((q) => {
      const n = copyNode(q, q.r * fr, q.y * fy);
      if (n.hin) n.hin = sp(n.hin);
      if (n.hout) n.hout = sp(n.hout);
      return n;
    }),
    width: h.width * fs,
    thickness: h.thickness * fs,
    freeHalf: h.freeHalf.map((q) => ({ ...q })),
    die: { ...h.die },
  };
}

// ---- centre line ----

/** On-curve points of the centre line: upper attachment, free points, lower attachment. */
export function handleNodes(p: Profile, h: Handle): Node[] {
  const wall = wallPolyline(p, 24);
  return [
    { r: outerRadiusAt(p, h.top, wall), y: h.top, hout: h.topOut },
    ...h.points,
    { r: outerRadiusAt(p, h.bottom, wall), y: h.bottom, hin: h.bottomIn },
  ];
}

/** The centre line as Bézier segments; missing handles come from a smooth curve through the points. */
export function handleCurve(p: Profile, h: Handle): Cubic[] {
  const ns = handleNodes(p, h);
  return catmullRom(ns).map(([a, c1, c2, b], i): Cubic => {
    const A = ns[i], B = ns[i + 1];
    return [a, A.hout ? { r: A.r + A.hout.r, y: A.y + A.hout.y } : c1, B.hin ? { r: B.r + B.hin.r, y: B.y + B.hin.y } : c2, b];
  });
}

/** Centre line from the upper to the lower attachment. */
export function handleCenterline(p: Profile, h: Handle, steps = 24): Pt[] {
  return dedupe(sampleCubics(handleCurve(p, h), steps));
}

/** Length of the centre line (the strap to cut), mm. */
export function handleLength(p: Profile, h: Handle): number {
  const c = handleCenterline(p, h);
  let l = 0;
  for (let i = 1; i < c.length; i++) l += dist(c[i - 1], c[i]);
  return l;
}

/**
 * New point on the centre line closest to `q`, without changing the curve (de Casteljau split).
 * Returns the handle and the index of the new point, or null on an existing point.
 */
export function splitHandle(p: Profile, h0: Handle, q: Pt): { handle: Handle; index: number } | null {
  const h = withTangents(p, h0);
  let best = { seg: 0, t: 0, d: Infinity };
  handleCurve(p, h).forEach((c, seg) => {
    for (let k = 0; k <= 64; k++) {
      const d = dist(cubicAt(c, k / 64), q);
      if (d < best.d) best = { seg, t: k / 64, d };
    }
  });
  const { seg, t } = best;
  if (t < 0.03 || t > 0.97) return null;
  const [a, c1, c2, b] = handleCurve(p, h)[seg];
  const ab = lerp(a, c1, t), bc = lerp(c1, c2, t), cd = lerp(c2, b, t);
  const abc = lerp(ab, bc, t), bcd = lerp(bc, cd, t), m = lerp(abc, bcd, t);
  const rel = (u: Pt, o: Pt) => ({ r: u.r - o.r, y: u.y - o.y });
  if (seg === 0) h.topOut = rel(ab, a);
  else h.points[seg - 1].hout = rel(ab, a);
  if (seg === h.points.length) h.bottomIn = rel(cd, b);
  else h.points[seg].hin = rel(cd, b);
  h.points.splice(seg, 0, { r: m.r, y: m.y, hin: rel(abc, m), hout: rel(bcd, m) });
  return { handle: h, index: seg };
}

// ---- cross-section ----

/**
 * Cross-section outline: x across the handle (−width/2 … width/2), y in the side view, positive
 * away from the vessel (−thickness/2 … thickness/2). Counter-clockwise.
 */
export function sectionOutline(h: Handle, n = 64): XY[] {
  const a = h.width / 2, b = h.thickness / 2;
  let pts: XY[];
  switch (h.section) {
    case 'oval':
      pts = Array.from({ length: n }, (_, i) => {
        const t = (2 * Math.PI * i) / n;
        return { x: a * Math.cos(t), y: b * Math.sin(t) };
      });
      break;
    case 'rounded': {
      // corner radius in percent of the largest possible (half the smaller side)
      const rad = Math.min(a, b) * Math.max(0.02, Math.min(0.9999, (h.corner ?? CORNER_DEFAULT) / 100));
      const q = Math.max(4, Math.round(n / 4));
      pts = [];
      for (const [cx, cy, a0] of [
        [a - rad, b - rad, 0],
        [-a + rad, b - rad, 90],
        [-a + rad, -b + rad, 180],
        [a - rad, -b + rad, 270],
      ]) {
        for (let i = 0; i <= q; i++) {
          const t = ((a0 + (90 * i) / q) * Math.PI) / 180;
          pts.push({ x: cx + rad * Math.cos(t), y: cy + rad * Math.sin(t) });
        }
      }
      break;
    }
    case 'curved': {
      // a strap as thick as `thickness`, bent across its width (positive: bulging outwards), round ends
      const sag = h.curve * a * MAX_SAG;
      const centre = (u: number) => sag * (0.5 - u * u);
      const half = (u: number) => b * Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(u), 4)));
      const m = Math.max(8, Math.round(n / 2));
      const us = Array.from({ length: m + 1 }, (_, i) => -Math.cos((Math.PI * i) / m));
      const upper = us.map((u) => ({ x: a * u, y: centre(u) + half(u) }));
      const lower = us.map((u) => ({ x: a * u, y: centre(u) - half(u) }));
      pts = dedupeXY([...lower, ...upper.reverse()]);
      pts.pop(); // the last point is the first again
      break;
    }
    case 'free': {
      const loop = freeLoop(h.freeHalf);
      const outline = sampleCubics(closedCurve(loop), Math.max(4, Math.round(n / loop.length)));
      outline.pop(); // closed: the last point repeats the first
      pts = fitBox(outline.map((q) => ({ x: q.r, y: q.y })), a, b);
      break;
    }
  }
  const area = signedArea(pts.map((q) => ({ r: q.x, y: q.y })));
  return area < 0 ? pts.reverse() : pts;
}

/** Area of the cross-section, mm². */
export function sectionArea(h: Handle): number {
  return Math.abs(signedArea(sectionOutline(h, 96).map((q) => ({ r: q.x, y: q.y }))));
}

/** Smooth closed curve through the points (centripetal Catmull-Rom). */
export function closedCurve(pts: Pt[]): Cubic[] {
  const n = pts.length;
  if (n < 3) return [];
  return catmullRom([pts[n - 1], ...pts, pts[0], pts[1]]).slice(1, n + 1);
}

/** Range of the section along y where it crosses x = 0 (what the side view cuts through). */
function sectionRangeAtCentre(outline: XY[]): { lo: number; hi: number } {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    if (a.x * b.x > 0 || a.x === b.x) continue;
    const y = a.y + ((b.y - a.y) * -a.x) / (b.x - a.x);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  if (lo === Infinity) {
    lo = Math.min(...outline.map((q) => q.y));
    hi = Math.max(...outline.map((q) => q.y));
  }
  return { lo, hi };
}

// ---- side view ----

/**
 * The handle cut in the plane of the side view: a closed band around the centre line, from the
 * section's inner to its outer side. Its ends reach `into` mm into the wall, so the vessel drawn over
 * it hides the joint.
 */
export function handleBand(p: Profile, h: Handle): Pt[] {
  const c = extendIntoWall(handleCenterline(p, h), p.wallThickness * 0.8);
  const { lo, hi } = sectionRangeAtCentre(sectionOutline(h));
  // walking from the top attachment down, left is away from the vessel (outwards)
  const outer = removeLoops(offsetPolyline(c, () => hi));
  const inner = removeLoops(offsetPolyline(c.slice().reverse(), () => -lo));
  return [...outer, ...inner];
}

/**
 * The centre line with a short horizontal stub at each end, towards the axis: it stays inside the
 * wall however steeply the handle meets it (horizontally the wall is at least its thickness).
 */
function extendIntoWall(c: Pt[], e: number): Pt[] {
  if (c.length < 2) return c;
  const a = c[0], b = c[c.length - 1];
  return [{ r: a.r - e, y: a.y }, ...c, { r: b.r - e, y: b.y }];
}

// ---- 3D ----

/**
 * The handle as rings of the cross-section swept along the centre line (ends inside the wall).
 * The vessel's axis is y, the handle lies in the plane z = 0 at positive x. `rings` × `n` points,
 * xyz each.
 */
export function handleSweep(p: Profile, h: Handle, steps = 24, n = 48) {
  const c = extendIntoWall(handleCenterline(p, h, steps), p.wallThickness * 0.8);
  const sec = sectionOutline(h, n);
  const positions: number[] = [];
  for (let i = 0; i < c.length; i++) {
    const a = c[Math.max(0, i - 1)], b = c[Math.min(c.length - 1, i + 1)];
    const l = dist(a, b) || 1;
    const nr = -(b.y - a.y) / l, ny = (b.r - a.r) / l; // left normal: outwards
    for (const q of sec) positions.push(c[i].r + nr * q.y, c[i].y + ny * q.y, q.x);
  }
  return { positions, rings: c.length, n: sec.length };
}

// ---- parts to make ----

/**
 * The opening of the handle, in the side view: the handle's inner side between the two points
 * where it leaves the wall, from the top attachment down. `start` and `end` lie on the wall.
 */
export function handleOpening(p: Profile, h: Handle): { inner: Pt[]; start: Pt; end: Pt } | null {
  const wall = wallPolyline(p, 32);
  const R = (y: number) => outerRadiusAt(p, y, wall);
  const { lo } = sectionRangeAtCentre(sectionOutline(h));
  const inner = removeLoops(offsetPolyline(handleCenterline(p, h, 32).slice().reverse(), () => -lo)).reverse();
  const outside = (q: Pt) => q.r > R(q.y) + 1e-6;
  const first = inner.findIndex(outside);
  let last = -1;
  for (let i = inner.length - 1; i >= 0; i--) if (outside(inner[i])) { last = i; break; }
  if (first < 0 || last <= first) return null;
  const crossing = (a: Pt, b: Pt) => {
    // a is inside, b outside: bisect for the wall
    let lo = 0, hi = 1;
    for (let k = 0; k < 40; k++) {
      const m = (lo + hi) / 2;
      if (outside(lerp(a, b, m))) hi = m;
      else lo = m;
    }
    const q = lerp(a, b, hi);
    return { r: R(q.y), y: q.y };
  };
  const start = first > 0 ? crossing(inner[first - 1], inner[first]) : { r: R(inner[0].y), y: inner[0].y };
  const end = last < inner.length - 1 ? crossing(inner[last + 1], inner[last]) : { r: R(inner[last].y), y: inner[last].y };
  return { inner: inner.slice(first, last + 1), start, end };
}

/**
 * Clear inside size of the handle (the size of the vessel as drawn, dry or wet): `width` is the
 * largest horizontal distance from the wall to the handle's inner side, `height` the opening from
 * its lowest to its highest point. With the points the dimension lines start from.
 */
export function handleInnerSize(p: Profile, h: Handle) {
  const o = handleOpening(p, h);
  if (!o) return null;
  const wall = wallPolyline(p, 32);
  let width = 0, widthAt: { wall: Pt; inner: Pt } | null = null;
  for (const q of o.inner) {
    const w = q.r - outerRadiusAt(p, q.y, wall);
    if (w > width) {
      width = w;
      widthAt = { wall: { r: q.r - w, y: q.y }, inner: q };
    }
  }
  const all = [o.start, ...o.inner, o.end];
  const top = all.reduce((m, q) => (q.y > m.y ? q : m), all[0]);
  const bottom = all.reduce((m, q) => (q.y < m.y ? q : m), all[0]);
  if (!widthAt || top.y - bottom.y < 1e-6) return null;
  return { width, widthAt, height: top.y - bottom.y, top, bottom };
}

/**
 * Handle former, wet size: the area inside the handle between its inner side and the wall, a
 * plate the fresh strap is bent over. The side towards the vessel is a straight line between the
 * attachments: the former lies on it on the table while the handle dries. Turned so that this side
 * lies on the x axis, the former above it, moved to start at 0.
 */
export function formerOutline(wet: Profile, h: Handle): XY[] | null {
  const o = handleOpening(wet, h);
  if (!o) return null;
  const { start, end } = o;
  const poly = dedupe([start, ...o.inner, end]);
  if (poly.length < 3 || Math.abs(signedArea(poly)) < 10) return null;
  const ang = Math.atan2(start.y - end.y, start.r - end.r);
  const c = Math.cos(-ang), s = Math.sin(-ang);
  let pts = poly.map((q) => ({ x: (q.r - end.r) * c - (q.y - end.y) * s, y: (q.r - end.r) * s + (q.y - end.y) * c }));
  if (pts.reduce((t, q) => t + q.y, 0) < 0) pts = pts.map((q) => ({ x: -q.x, y: -q.y }));
  const minX = Math.min(...pts.map((q) => q.x)), minY = Math.min(...pts.map((q) => q.y));
  return pts.map((q) => ({ x: q.x - minX, y: q.y - minY }));
}

/** Thickness of the former plate: the wet handle's width. */
export function formerThickness(wetHandle: Handle): number {
  return wetHandle.width;
}

export function formerTriangles(p: Profile): Triangles | null {
  const wet = wetProfile(p);
  if (!wet.handle) return null;
  const outline = formerOutline(wet, wet.handle);
  return outline ? prism(outline, outline, formerThickness(wet.handle)) : null;
}

/** Outline of the die plate and its hole (the wet cross-section), centred on 0. */
export function diePlate(p: Profile): { outer: XY[]; hole: XY[]; fits: boolean } | null {
  const wet = wetProfile(p);
  const h = wet.handle;
  if (!h) return null;
  const hole = sectionOutline(h, 96);
  const { size, shape, height } = h.die;
  const outer: XY[] =
    shape === 'round'
      ? Array.from({ length: 128 }, (_, i) => {
          const t = (2 * Math.PI * (i + 0.5)) / 128;
          return { x: (size / 2) * Math.cos(t), y: (size / 2) * Math.sin(t) };
        })
      : [
          { x: -size / 2, y: -height / 2 },
          { x: size / 2, y: -height / 2 },
          { x: size / 2, y: height / 2 },
          { x: -size / 2, y: height / 2 },
        ];
  const fits =
    shape === 'round'
      ? Math.max(...hole.map((q) => Math.hypot(q.x, q.y))) <= size / 2 - DIE_MIN_RIM
      : hole.every((q) => Math.abs(q.x) <= size / 2 - DIE_MIN_RIM && Math.abs(q.y) <= height / 2 - DIE_MIN_RIM);
  return { outer, hole, fits };
}

export function dieTriangles(p: Profile): Triangles | null {
  const d = diePlate(p);
  if (!d || !p.handle) return null;
  return prism(d.outer, d.outer, p.handle.die.thickness, [d.hole]);
}

/** Cross-section in wet size as an SVG drawing (cut line), with its dimensions noted. */
export function sectionSvg(p: Profile): string | null {
  const wet = wetProfile(p);
  const h = wet.handle;
  if (!h) return null;
  const pts = sectionOutline(h, 128);
  const m = 5, W = h.width + 2 * m, H = h.thickness + 2 * m + 6;
  const f = (v: number) => (Math.round(v * 1000) / 1000).toString();
  const d = pts.map((q, i) => `${i ? 'L' : 'M'} ${f(q.x + W / 2)} ${f(H - m - 6 - (q.y + h.thickness / 2))}`).join(' ') + ' Z';
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${f(W)}mm" height="${f(H)}mm" viewBox="0 0 ${f(W)} ${f(H)}">
  <path id="section" d="${d}" fill="none" stroke="#000000" stroke-width="0.1"/>
  <text x="${f(W / 2)}" y="${f(H - 2)}" font-family="Helvetica, Arial, sans-serif" font-size="3" text-anchor="middle" fill="#0000ff">${f(Math.round(h.width * 10) / 10)} × ${f(Math.round(h.thickness * 10) / 10)} mm</text>
</svg>
`;
}

// ---- helpers ----

function bounds(pts: Pt[]) {
  return {
    minR: Math.min(...pts.map((q) => q.r)),
    maxR: Math.max(...pts.map((q) => q.r)),
    minY: Math.min(...pts.map((q) => q.y)),
    maxY: Math.max(...pts.map((q) => q.y)),
  };
}

/** Moves and scales the points so they fill −a … a by −b … b exactly. */
function fitBox(pts: XY[], a: number, b: number): XY[] {
  const x0 = Math.min(...pts.map((q) => q.x)), x1 = Math.max(...pts.map((q) => q.x));
  const y0 = Math.min(...pts.map((q) => q.y)), y1 = Math.max(...pts.map((q) => q.y));
  return pts.map((q) => ({ x: -a + ((q.x - x0) / (x1 - x0 || 1)) * 2 * a, y: -b + ((q.y - y0) / (y1 - y0 || 1)) * 2 * b }));
}

function dedupeXY(pts: XY[]): XY[] {
  return pts.filter((q, i) => i === 0 || Math.hypot(q.x - pts[i - 1].x, q.y - pts[i - 1].y) > 1e-6);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
}

export type { Triangles };
