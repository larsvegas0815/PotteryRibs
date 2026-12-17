import earcut from 'earcut';
import type { RibShape, XY } from './rib';

/** Triangle soup: 9 numbers (3 vertices) per triangle, mm, z = 0 is the bottom face. */
export type Triangles = Float32Array;

/**
 * Solid rib: the outline extruded by `thickness`. With a bevel, the profile edge
 * (outline[0 .. profileCount - 1]) gets a 45° bevel over the full thickness, a knife edge on
 * the face opposite the bevel: right-handed = bevel on the top face, left-handed = bottom face.
 */
export function ribTriangles(shape: RibShape, thickness: number, bevel: 'none' | 'right' | 'left'): Triangles {
  const outline = shape.outline;
  const holes = shape.hole ? [circle(shape.hole, 48)] : [];
  if (bevel === 'none') return prism(outline, outline, thickness, holes);
  const inset = insetProfile(outline, shape.profileCount, thickness);
  if (!inset) return prism(outline, outline, thickness, holes);
  return bevel === 'right' ? prism(outline, inset, thickness, holes) : prism(inset, outline, thickness, holes);
}

function circle(c: { x: number; y: number; r: number }, n: number): XY[] {
  // turned by half a step: no vertex on the horizontal or vertical through the centre, where the
  // ring's hole would line up with the rib's top and back edge and confuse the triangulation
  const a = (i: number) => (2 * Math.PI * (i + 0.5)) / n;
  return Array.from({ length: n }, (_, i) => ({
    x: c.x + c.r * Math.cos(a(i)),
    y: c.y + c.r * Math.sin(a(i)),
  }));
}

/**
 * The outline with its profile part moved inwards by `d`. Where the profile runs closer than `d`
 * to the bottom or top edge of the rib (flat near foot or rim), the moved points would leave the rib
 * or come too close to another part of the profile; they are put onto the rib edge instead, so the
 * bevel is cut off there. Returns null if no part of the profile can take a bevel.
 * Ported from the web version (designer.html, beveledRibGeometry).
 */
export function insetProfile(outline: XY[], profileCount: number, d: number): XY[] | null {
  const n = outline.length;
  const m = profileCount;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = outline[i], b = outline[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  const ccw = area > 0;
  const inward = (a: XY, b: XY): XY => {
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    return ccw ? { x: -dy / len, y: dx / len } : { x: dy / len, y: -dx / len };
  };
  const edgeLine = (i: number) => {
    const a = outline[(i + n) % n], b = outline[(i + 1 + n) % n];
    const off = i >= 0 && i < m - 1 ? d : 0;
    const nrm = inward(a, b);
    return { p: { x: a.x + nrm.x * off, y: a.y + nrm.y * off }, dir: { x: b.x - a.x, y: b.y - a.y }, nrm, off };
  };
  const len = (v: XY) => Math.hypot(v.x, v.y);

  const inset: XY[] = outline.map((v, i) => {
    if (i >= m) return { ...v };
    const l1 = edgeLine(i - 1), l2 = edgeLine(i);
    const cross = l1.dir.x * l2.dir.y - l1.dir.y * l2.dir.x;
    if (Math.abs(cross) < 1e-9 * len(l1.dir) * len(l2.dir)) {
      const nrm = l2.off ? l2.nrm : l1.nrm;
      return { x: v.x + nrm.x * d, y: v.y + nrm.y * d };
    }
    const w = { x: l2.p.x - l1.p.x, y: l2.p.y - l1.p.y };
    const t = (w.x * l2.dir.y - w.y * l2.dir.x) / cross;
    const q = { x: l1.p.x + l1.dir.x * t, y: l1.p.y + l1.dir.y * t };
    // miter limit at sharp corners
    let sx = q.x - v.x, sy = q.y - v.y;
    const sl = Math.hypot(sx, sy);
    if (sl > 4 * d) {
      sx *= (4 * d) / sl;
      sy *= (4 * d) / sl;
    }
    return { x: v.x + sx, y: v.y + sy };
  });

  const prof = outline.slice(0, m);
  const distToProfile = (p: XY) => {
    let best = Infinity;
    for (let i = 0; i < m - 1; i++) {
      const a = prof[i], b = prof[i + 1];
      const abx = b.x - a.x, aby = b.y - a.y, l2 = abx * abx + aby * aby || 1;
      const u = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2));
      const dx = a.x + abx * u - p.x, dy = a.y + aby * u - p.y;
      best = Math.min(best, dx * dx + dy * dy);
    }
    return Math.sqrt(best);
  };
  const maxX = Math.max(...outline.map((v) => v.x));
  const minY = Math.min(prof[0].y, prof[m - 1].y), maxY = Math.max(prof[0].y, prof[m - 1].y);
  const eps = 1e-6;
  const segParam = (p: XY, a: XY, b: XY) => {
    const abx = b.x - a.x, aby = b.y - a.y;
    return ((p.x - a.x) * abx + (p.y - a.y) * aby) / (abx * abx + aby * aby || 1);
  };
  const lerp = (a: XY, b: XY, t: number): XY => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const onSegment = (p: XY, a: XY, b: XY) => lerp(a, b, Math.max(0, Math.min(1, segParam(p, a, b))));
  const cornerStart = outline[n - 1], cornerEnd = outline[m % n];
  const valid = (p: XY, i: number) => {
    if (p.y < minY - eps || p.y > maxY + eps || p.x > maxX + eps) return false;
    if (distToProfile(p) < d * 0.97) return false;
    // the end points slide along the adjacent rib edge and must stay on it
    if (i === 0) {
      const u = segParam(p, prof[0], cornerStart);
      return u >= -eps && u <= 1 + eps;
    }
    if (i === m - 1) {
      const u = segParam(p, prof[m - 1], cornerEnd);
      return u >= -eps && u <= 1 + eps;
    }
    return true;
  };
  // last valid point on the segment from a valid point to an invalid one
  const crossing = (pIn: XY, pOut: XY) => {
    let lo = 0, hi = 1;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      if (valid(lerp(pIn, pOut, mid), -1)) lo = mid;
      else hi = mid;
    }
    return lerp(pIn, pOut, lo);
  };
  const ok = inset.map((q, i) => i >= m || valid(q, i));
  for (let r1 = 0; r1 < m; r1++) {
    if (ok[r1]) continue;
    let r2 = r1;
    while (r2 + 1 < m && !ok[r2 + 1]) r2++;
    if (r1 === 0 && r2 === m - 1) return null;
    if (r1 === 0) {
      const p = onSegment(crossing(inset[r2 + 1], inset[r2]), prof[0], cornerStart);
      for (let i = r1; i <= r2; i++) inset[i] = { ...p };
    } else if (r2 === m - 1) {
      const p = onSegment(crossing(inset[r1 - 1], inset[r1]), prof[m - 1], cornerEnd);
      for (let i = r1; i <= r2; i++) inset[i] = { ...p };
    } else {
      const e = crossing(inset[r1 - 1], inset[r1]), c = crossing(inset[r2 + 1], inset[r2]);
      let last = 0;
      for (let i = r1; i <= r2; i++) {
        last = Math.max(last, Math.min(1, segParam(inset[i], e, c)));
        inset[i] = lerp(e, c, last);
      }
    }
    r1 = r2;
  }
  return inset;
}

/**
 * Closed prism between two polygons with the same number of points: `bottom` at z = 0, `top` at
 * z = thickness, with straight through-holes. Caps are triangulated with earcut, sides as quads.
 * Outward facing normals.
 */
export function prism(bottom: XY[], top: XY[], thickness: number, holes: XY[][] = []): Triangles {
  const n = bottom.length;
  const signed = (poly: XY[]) => {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      a += p.x * q.y - q.x * p.y;
    }
    return a;
  };
  const ccw = signed(bottom) > 0;
  // holes run the other way round than the outline, so the same quad winding points into the hole
  holes = holes.map((h) => ((signed(h) > 0) === ccw ? h.slice().reverse() : h));
  const out: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => out.push(...a, ...b, ...c);

  const cap = (outline: XY[], z: number, up: boolean) => {
    const poly = [...outline, ...holes.flat()];
    const holeStarts: number[] = [];
    let k0 = outline.length;
    for (const h of holes) {
      holeStarts.push(k0);
      k0 += h.length;
    }
    const flat = poly.flatMap((p) => [p.x, p.y]);
    const idx = earcut(flat, holeStarts.length ? holeStarts : undefined);
    // earcut winds all triangles the same way; take the orientation from the largest one,
    // degenerate (collinear) triangles must not decide it
    let best = 0, flip = false;
    for (let t = 0; t < idx.length; t += 3) {
      const [i, j, k] = [idx[t], idx[t + 1], idx[t + 2]];
      const nz = (poly[j].x - poly[i].x) * (poly[k].y - poly[i].y) - (poly[j].y - poly[i].y) * (poly[k].x - poly[i].x);
      if (Math.abs(nz) > best) {
        best = Math.abs(nz);
        flip = nz > 0 !== up;
      }
    }
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((k) => [poly[k].x, poly[k].y, z]);
      if (flip) tri(a, c, b);
      else tri(a, b, c);
    }
  };
  cap(bottom, 0, false);
  cap(top, thickness, true);
  const sides = (lo: XY[], hi: XY[]) => {
    const m = lo.length;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const b0 = [lo[i].x, lo[i].y, 0], b1 = [lo[j].x, lo[j].y, 0];
      const t0 = [hi[i].x, hi[i].y, thickness], t1 = [hi[j].x, hi[j].y, thickness];
      if (ccw) {
        tri(b0, b1, t1);
        tri(b0, t1, t0);
      } else {
        tri(b0, t1, b1);
        tri(b0, t0, t1);
      }
    }
  };
  sides(bottom, top);
  for (const h of holes) sides(h, h);
  void n;
  return new Float32Array(out);
}

/** Signed volume of a closed triangle mesh (positive if the normals point outwards). */
export function meshVolume(t: Triangles): number {
  let v = 0;
  for (let i = 0; i < t.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = t.subarray(i, i + 9);
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return v;
}
