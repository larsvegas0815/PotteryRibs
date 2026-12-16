import type { Pt } from './types';

/** Cubic Bézier segment: start, two control points, end. */
export type Cubic = [Pt, Pt, Pt, Pt];

/**
 * Smooth curve through all given points (centripetal Catmull-Rom), as cubic Bézier segments.
 * The editor lets the user drag points that lie on the curve, which is much easier to
 * understand than off-curve control handles. The end tangents point at the neighbour
 * (natural end), so the curve starts and ends without overshooting.
 */
export function catmullRom(points: Pt[], alpha = 0.5): Cubic[] {
  const n = points.length;
  if (n < 2) return [];
  if (n === 2) {
    const [a, b] = points;
    return [[a, lerp3(a, b, 1 / 3), lerp3(a, b, 2 / 3), b]];
  }
  // phantom end points by reflection
  const first = { r: 2 * points[0].r - points[1].r, y: 2 * points[0].y - points[1].y };
  const last = { r: 2 * points[n - 1].r - points[n - 2].r, y: 2 * points[n - 1].y - points[n - 2].y };
  const p = [first, ...points, last];
  const segments: Cubic[] = [];
  for (let i = 1; i < p.length - 2; i++) {
    const p0 = p[i - 1], p1 = p[i], p2 = p[i + 1], p3 = p[i + 2];
    const d1 = Math.pow(Math.hypot(p1.r - p0.r, p1.y - p0.y), alpha) || 1e-6;
    const d2 = Math.pow(Math.hypot(p2.r - p1.r, p2.y - p1.y), alpha) || 1e-6;
    const d3 = Math.pow(Math.hypot(p3.r - p2.r, p3.y - p2.y), alpha) || 1e-6;
    const c1 = controlPoint(p0, p1, p2, d1, d2);
    const c2 = controlPoint(p3, p2, p1, d3, d2);
    segments.push([p1, c1, c2, p2]);
  }
  return segments;
}

// First control point of the segment p1 → p2 (or, called mirrored, the second one).
// Standard conversion of centripetal Catmull-Rom to Bézier form.
function controlPoint(p0: Pt, p1: Pt, p2: Pt, d1: number, d2: number): Pt {
  const a = d1 * d1, b = d2 * d2, c = 2 * d1 * d1 + 3 * d1 * d2 + d2 * d2, k = 3 * d1 * (d1 + d2);
  return {
    r: (a * p2.r - b * p0.r + c * p1.r) / k,
    y: (a * p2.y - b * p0.y + c * p1.y) / k,
  };
}

function lerp3(a: Pt, b: Pt, t: number): Pt {
  return { r: a.r + (b.r - a.r) * t, y: a.y + (b.y - a.y) * t };
}

export function cubicAt([a, b, c, d]: Cubic, t: number): Pt {
  const u = 1 - t;
  const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
  return { r: w0 * a.r + w1 * b.r + w2 * c.r + w3 * d.r, y: w0 * a.y + w1 * b.y + w2 * c.y + w3 * d.y };
}

/** Polyline through the segments, `steps` points per segment (start point once). */
export function sampleCubics(segments: Cubic[], steps = 32): Pt[] {
  if (segments.length === 0) return [];
  const out: Pt[] = [segments[0][0]];
  for (const s of segments) {
    for (let i = 1; i <= steps; i++) out.push(cubicAt(s, i / steps));
  }
  return out;
}
