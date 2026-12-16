import type { Pt } from './types';

/** Signed area of a closed polygon in the (r, y) plane, positive if counter-clockwise. */
export function signedArea(poly: Pt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p.r * q.y - q.r * p.y;
  }
  return a / 2;
}

/**
 * Volume of the solid created by revolving a closed polygon (in the half plane r >= 0)
 * around the y axis, by Pappus' theorem: V = 2π · A · r̄. Exact for polygons. mm³.
 */
export function revolvedVolume(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    s += (p.r + q.r) * (p.r * q.y - q.r * p.y);
  }
  // A · r̄ = (1/6) Σ (r_i + r_{i+1}) (r_i y_{i+1} - r_{i+1} y_i)
  return Math.abs((2 * Math.PI * s) / 6);
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.r - b.r, a.y - b.y);
}

export function lerp(a: Pt, b: Pt, t: number): Pt {
  return { r: a.r + (b.r - a.r) * t, y: a.y + (b.y - a.y) * t };
}

/** Drops consecutive points closer than `eps`. */
export function dedupe(points: Pt[], eps = 1e-6): Pt[] {
  return points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > eps);
}

/**
 * Offsets an open polyline by a distance that may vary along it (`d(p)` at each vertex),
 * to the left of the walking direction. Miter joins, limited to 4·d at sharp corners.
 */
export function offsetPolyline(points: Pt[], d: (p: Pt, i: number) => number): Pt[] {
  const n = points.length;
  if (n < 2) return points.slice();
  const normals: Pt[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = points[i], b = points[i + 1];
    const len = dist(a, b) || 1;
    normals.push({ r: -(b.y - a.y) / len, y: (b.r - a.r) / len });
  }
  return points.map((p, i) => {
    const di = d(p, i);
    const n1 = normals[Math.max(0, i - 1)], n2 = normals[Math.min(n - 2, i)];
    let mr = n1.r + n2.r, my = n1.y + n2.y;
    const ml = Math.hypot(mr, my);
    if (ml < 1e-9) return { r: p.r + n2.r * di, y: p.y + n2.y * di };
    mr /= ml;
    my /= ml;
    // the miter vector has to be longer so the offset lines keep distance d
    const cos = mr * n2.r + my * n2.y;
    const len = Math.min(di / Math.max(cos, 1e-9), 4 * di);
    return { r: p.r + mr * len, y: p.y + my * len };
  });
}

/**
 * Removes the loops an inward offset creates where the curve bends tighter than the
 * offset distance: whenever two non-adjacent segments cross, the part between them is cut out.
 */
export function removeLoops(points: Pt[]): Pt[] {
  const out = points.slice();
  for (let i = 0; i < out.length - 1; i++) {
    for (let j = out.length - 2; j > i + 1; j--) {
      const x = segmentIntersection(out[i], out[i + 1], out[j], out[j + 1]);
      if (x) {
        out.splice(i + 1, j - i, x);
        break;
      }
    }
  }
  return out;
}

export function segmentIntersection(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const rx = b.r - a.r, ry = b.y - a.y, sx = d.r - c.r, sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c.r - a.r) * sy - (c.y - a.y) * sx) / den;
  const u = ((c.r - a.r) * ry - (c.y - a.y) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { r: a.r + rx * t, y: a.y + ry * t };
}

/** Point where the polyline first crosses the horizontal line y = h (walking from the start), with its segment index. */
export function crossHorizontal(points: Pt[], h: number): { p: Pt; i: number } | null {
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if ((a.y - h) * (b.y - h) <= 0 && a.y !== b.y) {
      return { p: lerp(a, b, (h - a.y) / (b.y - a.y)), i };
    }
  }
  return null;
}
