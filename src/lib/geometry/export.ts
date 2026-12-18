import type { RibShape, XY } from './rib';
import type { Cubic } from './spline';
import type { Triangles } from './ribMesh';

/** Binary STL of a triangle soup. Normals are computed per facet. */
export function toBinaryStl(t: Triangles, header = 'PotteryRibs'): Uint8Array {
  const count = t.length / 9;
  const buf = new ArrayBuffer(84 + 50 * count);
  const view = new DataView(buf);
  const h = new TextEncoder().encode(header.slice(0, 80));
  new Uint8Array(buf, 0, h.length).set(h);
  view.setUint32(80, count, true);
  let o = 84;
  for (let i = 0; i < t.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = t.subarray(i, i + 9);
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    for (const v of [nx, ny, nz, ax, ay, az, bx, by, bz, cx, cy, cz]) {
      view.setFloat32(o, v, true);
      o += 4;
    }
    view.setUint16(o, 0, true);
    o += 2;
  }
  return new Uint8Array(buf);
}

export interface LaserSvgOptions {
  /** lines engraved on the rib, e.g. name, size, clay weight */
  labels: string[];
  /** font size of the labels in mm (shrunk if a line does not fit) */
  fontSize?: number;
}

const SVG_MARGIN = 5;
const LABEL_INSET = 5;
/** rough advance width of a character relative to the font size (sans-serif) */
const CHAR_WIDTH = 0.6;

/**
 * Laser file of the rib: the outline as a hairline cut (black) and the labels as engraving (blue),
 * in mm. The wall is written as Bézier curves, so the cut is smooth at any size.
 */
export function ribLaserSvg(shape: RibShape, options: LaserSvgOptions): string {
  // the whole drawn curve counts: a waisted vessel's wall can run left of x = 0, and the hanging
  // ring sticks out above and behind the rib body
  const pts: XY[] = [...shape.outline, ...shape.wallCubics.flatMap((c) => sampleCubic(c))];
  const minX = Math.min(0, ...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  const W = maxX - minX + 2 * SVG_MARGIN;
  const H = maxY - minY + 2 * SVG_MARGIN;
  // rib y points up, SVG y points down
  const tx = (x: number) => fmt(x - minX + SVG_MARGIN);
  const ty = (y: number) => fmt(maxY - y + SVG_MARGIN);
  const pt = (p: XY) => `${tx(p.x)} ${ty(p.y)}`;

  let d = `M ${pt({ x: 0, y: 0 })}`;
  if (shape.junctionY > 1e-6) d += ` L ${pt({ x: 0, y: shape.junctionY })}`;
  for (const [, c1, c2, e] of shape.wallCubics) {
    d += ` C ${tx(c1.r)} ${ty(c1.y)} ${tx(c2.r)} ${ty(c2.y)} ${tx(e.r)} ${ty(e.y)}`;
  }
  for (const p of shape.outline.slice(shape.profileCount)) d += ` L ${pt(p)}`;
  d += ' Z';

  const texts = layoutLabels(shape, options.labels, options.fontSize ?? 5)
    .map(
      (l) =>
        `<text x="${tx(l.x)}" y="${ty(l.y)}" font-family="Helvetica, Arial, sans-serif" font-size="${fmt(l.size)}" text-anchor="end" fill="#0000ff">${escapeXml(l.text)}</text>`,
    )
    .join('\n    ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(W)}mm" height="${fmt(H)}mm" viewBox="0 0 ${fmt(W)} ${fmt(H)}">
  <g id="rib">
    <path id="cut" d="${d}" fill="none" stroke="#000000" stroke-width="0.1"/>${
      shape.hole
        ? `\n    <circle id="hole" cx="${tx(shape.hole.x)}" cy="${ty(shape.hole.y)}" r="${fmt(shape.hole.r)}" fill="none" stroke="#000000" stroke-width="0.1"/>`
        : ''
    }
    ${texts}
  </g>
</svg>
`;
}

/** Points along a cubic (as rib x/y), for the bounds of what the path draws. */
function sampleCubic([a, b, c, d]: Cubic, n = 16): XY[] {
  const out: XY[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    out.push({ x: w[0] * a.r + w[1] * b.r + w[2] * c.r + w[3] * d.r, y: w[0] * a.y + w[1] * b.y + w[2] * c.y + w[3] * d.y });
  }
  return out;
}

/**
 * Labels right-aligned at the back of the rib, stacked upwards from the bottom edge. Each line is
 * shrunk until it fits between the profile and the back edge at its height.
 */
export function layoutLabels(shape: RibShape, labels: string[], fontSize: number) {
  const profile = shape.outline.slice(0, shape.profileCount);
  const profileXBetween = (y0: number, y1: number) => {
    let m = 0;
    for (let i = 0; i < profile.length - 1; i++) {
      const a = profile[i], b = profile[i + 1];
      if (Math.max(a.y, b.y) >= y0 && Math.min(a.y, b.y) <= y1) m = Math.max(m, a.x, b.x);
    }
    return m;
  };
  const right = shape.width - LABEL_INSET;
  const out: { text: string; x: number; y: number; size: number }[] = [];
  let baseline = LABEL_INSET;
  for (const text of labels.filter((l) => l.trim() !== '').slice().reverse()) {
    let size = fontSize;
    while (size > 2) {
      const room = right - profileXBetween(baseline, baseline + size) - LABEL_INSET;
      if (text.length * size * CHAR_WIDTH <= room) break;
      size -= 0.5;
    }
    const top = shape.height - LABEL_INSET;
    if (baseline + size > top) break;
    out.push({ text, x: right, y: baseline, size });
    baseline += size * 1.4;
  }
  return out;
}

function fmt(v: number): string {
  return (Math.round(v * 1000) / 1000).toString();
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
