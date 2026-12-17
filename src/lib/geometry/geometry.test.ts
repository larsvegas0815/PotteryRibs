import { describe, expect, it } from 'vitest';
import {
  capacityMl,
  filledContour,
  catmullRom,
  clayEstimate,
  crossSection,
  cubicAt,
  defaultProfile,
  defaultRibSettings,
  innerContour,
  layoutLabels,
  meshVolume,
  normalizeProfile,
  outerContour,
  resizeProfile,
  revolvedVolume,
  ribLaserSvg,
  ribShape,
  ribTriangles,
  signedArea,
  splitWall,
  stackOffset,
  wallPolyline,
  withHandles,
  type Pt,
  toBinaryStl,
  wetFactor,
  type Profile,
  type RibSettings,
  type Triangles,
} from './index';

/** Straight cylinder with a flat base: radius R, height H. */
function cylinder(R: number, H: number, t = 5, shrinkage = 0): Profile {
  return {
    version: 1,
    rim: { r: R, y: H },
    wall: [],
    foot: { junction: { r: R, y: 0 } },
    wallThickness: t,
    shrinkage,
  };
}

function ribSettings(patch: Partial<RibSettings> = {}): RibSettings {
  return { ...defaultRibSettings(), ...patch };
}

/** Every edge of a closed mesh is used exactly twice, once in each direction. */
function isWatertight(t: Triangles): boolean {
  const key = (i: number) => `${t[i].toFixed(4)},${t[i + 1].toFixed(4)},${t[i + 2].toFixed(4)}`;
  const edges = new Map<string, number>();
  for (let i = 0; i < t.length; i += 9) {
    const v = [key(i), key(i + 3), key(i + 6)];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue; // degenerate
    for (let k = 0; k < 3; k++) {
      const e = `${v[k]}|${v[(k + 1) % 3]}`;
      edges.set(e, (edges.get(e) ?? 0) + 1);
    }
  }
  for (const [e, n] of edges) {
    const [a, b] = e.split('|');
    if (n !== 1 || edges.get(`${b}|${a}`) !== 1) return false;
  }
  return true;
}

describe('polygon', () => {
  it('revolves a rectangle into a hollow cylinder', () => {
    const ring = [
      { r: 10, y: 0 },
      { r: 20, y: 0 },
      { r: 20, y: 5 },
      { r: 10, y: 5 },
    ];
    expect(revolvedVolume(ring)).toBeCloseTo(Math.PI * (400 - 100) * 5, 6);
    expect(revolvedVolume(ring.slice().reverse())).toBeCloseTo(Math.PI * 300 * 5, 6);
    expect(signedArea(ring)).toBeCloseTo(50);
  });
});

describe('spline', () => {
  it('runs through all points', () => {
    const pts = [
      { r: 30, y: 0 },
      { r: 45, y: 40 },
      { r: 38, y: 80 },
      { r: 50, y: 120 },
    ];
    const segs = catmullRom(pts);
    expect(segs).toHaveLength(3);
    segs.forEach((s, i) => {
      expect(cubicAt(s, 0)).toEqual(pts[i]);
      expect(cubicAt(s, 1)).toEqual(pts[i + 1]);
    });
  });

  it('is a straight line for two points', () => {
    const [s] = catmullRom([{ r: 0, y: 0 }, { r: 10, y: 20 }]);
    const m = cubicAt(s, 0.5);
    expect(m.r).toBeCloseTo(5);
    expect(m.y).toBeCloseTo(10);
  });
});

describe('profile', () => {
  it('builds the outer contour from the axis around the foot to the rim', () => {
    const p = defaultProfile();
    const J = p.foot.junction, t = p.wallThickness;
    const c = outerContour(p);
    // the base is flush with the top of the foot, the ring is as thick as the wall
    expect(c.slice(0, 5)).toEqual([
      { r: 0, y: J.y },
      { r: J.r - t, y: J.y },
      { r: J.r - t, y: 0 },
      { r: J.r, y: 0 },
      J,
    ]);
    expect(c.at(-1)).toEqual(p.rim);
  });

  it('has a flat base without a foot height', () => {
    const p = defaultProfile();
    p.foot.junction.y = 0;
    expect(outerContour(p).slice(0, 2)).toEqual([{ r: 0, y: 0 }, { r: p.foot.junction.r, y: 0 }]);
  });

  it('keeps the foot and the wall inside the vessel when normalizing', () => {
    const p = defaultProfile();
    p.foot.junction.y = 500; // above the rim
    p.wall.push({ r: 10, y: 500 }); // above the rim
    const n = normalizeProfile(p);
    expect(n.foot.junction.y).toBeLessThan(n.rim.y);
    expect(n.wall.every((w) => w.y < n.rim.y && w.y > n.foot.junction.y)).toBe(true);
  });

  it('resizes proportionally', () => {
    const p = defaultProfile();
    const q = resizeProfile(p, p.rim.r * 2, p.rim.y / 2);
    expect(q.rim).toEqual({ r: p.rim.r * 2, y: p.rim.y / 2 });
    expect(q.wall[0].r).toBeCloseTo(p.wall[0].r * 2);
    expect(q.wall[0].y).toBeCloseTo(p.wall[0].y / 2);
  });
});

describe('vessel', () => {
  it('measures the capacity of a cylinder', () => {
    // inside: radius 45, from the 5 mm floor up to 100 mm
    expect(capacityMl({ ...cylinder(50, 100), fillGap: 0 })).toBeCloseTo((Math.PI * 45 * 45 * 95) / 1000, 1);
    // default: filled to 10 mm below the rim
    expect(capacityMl(cylinder(50, 100))).toBeCloseTo((Math.PI * 45 * 45 * 85) / 1000, 1);
    // the gap is limited to 0–30 mm
    expect(capacityMl({ ...cylinder(50, 100), fillGap: 99 })).toBeCloseTo((Math.PI * 45 * 45 * 65) / 1000, 1);
  });

  it('ends the filled contour on the water surface', () => {
    const c = filledContour({ ...cylinder(50, 100), fillGap: 20 });
    expect(c[c.length - 1].y).toBeCloseTo(80, 6);
    expect(c[c.length - 1].r).toBeCloseTo(45, 1);
    // flat piece: the level stays 2 mm above the 5 mm floor
    const flat = filledContour({ ...cylinder(50, 20), fillGap: 30 });
    expect(flat[flat.length - 1].y).toBeCloseTo(7, 6);
    expect(normalizeProfile({ ...cylinder(50, 20), fillGap: 30 }).fillGap).toBeCloseTo(13, 6);
  });

  it('puts the inner floor one wall thickness above the base', () => {
    const p = defaultProfile();
    const inner = innerContour(p);
    expect(inner[0]).toEqual({ r: 0, y: p.foot.junction.y + p.wallThickness });
    expect(inner.at(-1)!.y).toBeCloseTo(p.rim.y);
    expect(inner.at(-1)!.r).toBeCloseTo(p.rim.r - p.wallThickness, 0);
  });

  it('builds a closed cross-section with positive volume', () => {
    const p = defaultProfile();
    const v = revolvedVolume(crossSection(p));
    expect(v).toBeGreaterThan(0);
  });

  it('estimates clay for the thrown, wet piece with a thicker bottom', () => {
    const R = 50, H = 100, t = 5;
    const even = clayEstimate(cylinder(R, H, t), { bottomFactor: 1, allowance: 0, density: 1 });
    const outer = Math.PI * R * R * H;
    const inner = Math.PI * (R - t) ** 2 * (H - t);
    expect(even.volumeCm3).toBeCloseTo((outer - inner) / 1000, 0);

    const thick = clayEstimate(cylinder(R, H, t), { bottomFactor: 2, allowance: 0, density: 1 });
    expect(thick.volumeCm3).toBeGreaterThan(even.volumeCm3);

    // wet size: 10 % shrinkage → every length / 0.9 → volume / 0.9³
    const wet = clayEstimate(cylinder(R, H, t, 10), { bottomFactor: 1, allowance: 0, density: 1 });
    expect(wet.volumeCm3).toBeCloseTo(even.volumeCm3 / 0.9 ** 3, 0);

    const def = clayEstimate(cylinder(R, H, t));
    expect(def.weightG).toBeCloseTo(def.volumeCm3 * 1.9 * 1.1, 6);
  });
});

describe('rib', () => {
  it('follows the full outer contour and goes straight down below the foot junction', () => {
    const p = defaultProfile();
    const s = ribShape(p, ribSettings());
    const f = wetFactor(p);
    expect(s.outline[0]).toEqual({ x: 0, y: 0 });
    expect(s.outline[1].x).toBeCloseTo(0);
    expect(s.outline[1].y).toBeCloseTo(p.foot.junction.y * f);
    const top = s.outline[s.profileCount - 1];
    expect(top.x).toBeCloseTo((p.rim.r - p.foot.junction.r) * f);
    expect(top.y).toBeCloseTo(p.rim.y * f);
    expect(s.height).toBeCloseTo(p.rim.y * f);
  });

  it('is wide enough behind the widest point of a bellied profile (wet size)', () => {
    const p = defaultProfile();
    p.wall = [{ r: 70, y: 50 }]; // much wider than the rim
    const s = ribShape(p, ribSettings());
    const maxX = Math.max(...s.outline.slice(0, s.profileCount).map((q) => q.x));
    expect(maxX).toBeGreaterThan((p.rim.r - p.foot.junction.r) * wetFactor(p));
    expect(s.width).toBeGreaterThanOrEqual(maxX + 55);
  });

  it('places the bat locator at the bat edge and keeps material behind it', () => {
    const p = defaultProfile();
    const s = ribShape(p, ribSettings({ batLocator: { enabled: true, batDiameter: 300 } }));
    const batX = 150 - p.foot.junction.r * wetFactor(p);
    expect(s.batX).toBeCloseTo(batX);
    expect(s.width).toBeGreaterThanOrEqual(batX + 30);
    expect(s.outline.at(-1)).toEqual({ x: s.batX, y: 0 });
    expect(s.outline.at(-2)).toEqual({ x: s.batX, y: -6 });
  });

  it('warns if the bat is smaller than the foot', () => {
    const s = ribShape(defaultProfile(), ribSettings({ batLocator: { enabled: true, batDiameter: 40 } }));
    expect(s.batX).toBeNull();
    expect(s.warnings).toContain('batTooSmall');
  });

  it('has defaults for a right-handed potter and a 150 mm bat', () => {
    const r = defaultRibSettings();
    expect(r.bevel).toBe('right');
    expect(r.batLocator.batDiameter).toBe(150);
  });

  it('leaves room to hold the rib behind the widest point', () => {
    const s = ribShape(defaultProfile(), ribSettings());
    const maxX = Math.max(...s.outline.slice(0, s.profileCount).map((q) => q.x));
    expect(s.width).toBeGreaterThanOrEqual(Math.max(70, maxX + 55));
  });
});

describe('rib mesh', () => {
  const area = (s: ReturnType<typeof ribShape>) =>
    Math.abs(signedArea(s.outline.map((q) => ({ r: q.x, y: q.y }))));

  it('extrudes a closed solid', () => {
    const s = ribShape(defaultProfile(), ribSettings({ hole: false }));
    const t = ribTriangles(s, 4, 'none');
    expect(isWatertight(t)).toBe(true);
    expect(meshVolume(t)).toBeCloseTo(area(s) * 4, 0);
    expect(isWatertight(ribTriangles(ribShape(defaultProfile(), ribSettings()), 4, 'right'))).toBe(true);
  });

  for (const bevel of ['right', 'left'] as const) {
    for (const locator of [false, true]) {
      it(`bevels the profile edge (${bevel}, bat locator ${locator})`, () => {
        const s = ribShape(
          defaultProfile(),
          ribSettings({ batLocator: { enabled: locator, batDiameter: 300 } }),
        );
        const t = ribTriangles(s, 4, bevel);
        expect(isWatertight(t)).toBe(true);
        const v = meshVolume(t);
        expect(v).toBeGreaterThan(0);
        // a 45° bevel over the full thickness removes about thickness²/2 per mm of profile edge
        expect(v).toBeLessThan(area(s) * 4);
        expect(v).toBeGreaterThan(area(s) * 4 * 0.8);
      });
    }
  }
});

describe('export', () => {
  it('writes a binary STL', () => {
    const t = ribTriangles(ribShape(defaultProfile(), ribSettings()), 4, 'right');
    const stl = toBinaryStl(t);
    const n = t.length / 9;
    expect(stl.byteLength).toBe(84 + 50 * n);
    expect(new DataView(stl.buffer).getUint32(80, true)).toBe(n);
  });

  it('writes a laser SVG in mm with cut line and labels', () => {
    const s = ribShape(defaultProfile(), ribSettings({ batLocator: { enabled: true, batDiameter: 300 } }));
    const svg = ribLaserSvg(s, { labels: ['Large Mug', '84 × 100 mm', 'Clay: 620 g', '<&>'] });
    expect(svg).toMatch(/width="[\d.]+mm"/);
    expect(svg).toContain('stroke="#000000"');
    expect((svg.match(/<text /g) ?? []).length).toBe(4);
    expect(svg).toContain('&lt;&amp;&gt;');
    // the path starts at the bottom of the profile edge and is closed
    expect(svg).toMatch(/d="M 5 [\d.]+ L 5 [\d.]+ C /);
    expect(svg).toMatch(/ Z"/);
  });
});

describe('bezier handles', () => {
  const close = (a: Pt[], b: Pt[]) => a.every((q, i) => Math.hypot(q.r - b[i].r, q.y - b[i].y) < 1e-9);

  it('keeps the curve when the handles are made explicit', () => {
    const p = defaultProfile();
    p.wall.push({ r: 46, y: 80 });
    const q = withHandles(normalizeProfile(p));
    expect(q.wall.every((w) => w.hin && w.hout)).toBe(true);
    expect(q.foot.junction.hout).toBeDefined();
    expect(q.rim.hin).toBeDefined();
    expect(close(wallPolyline(q), wallPolyline(normalizeProfile(p)))).toBe(true);
  });

  it('splits the curve without changing its shape', () => {
    const p = withHandles(defaultProfile());
    const { profile, index } = splitWall(p, 1, 0.4);
    expect(profile.wall.length).toBe(p.wall.length + 1);
    expect(index).toBe(1);
    const before = wallPolyline(p, 200);
    for (const q of wallPolyline(profile, 20)) {
      const d = Math.min(...before.map((b) => Math.hypot(b.r - q.r, b.y - q.y)));
      expect(d).toBeLessThan(0.05);
    }
  });

  it('scales the handles with the vessel', () => {
    const p = withHandles(defaultProfile());
    const q = resizeProfile(p, p.rim.r * 2, p.rim.y);
    expect(q.wall[0].hout!.r).toBeCloseTo(p.wall[0].hout!.r * 2, 9);
    expect(q.wall[0].hout!.y).toBeCloseTo(p.wall[0].hout!.y, 9);
  });
});

describe('rim and stacking', () => {
  it('rounds the rim and keeps its height', () => {
    const p = defaultProfile();
    const sec = crossSection(p);
    expect(Math.max(...sec.map((q) => q.y))).toBeCloseTo(p.rim.y, 1);
    // no corner left at the outer rim point
    expect(sec.some((q) => q.r === p.rim.r && q.y === p.rim.y)).toBe(false);
  });

  it('stacks straight cylinders on their rims', () => {
    const R = 40, H = 80;
    const p: Profile = {
      version: 1,
      rim: { r: R, y: H },
      wall: [],
      foot: { junction: { r: R, y: 0 } },
      wallThickness: 5,
      shrinkage: 10,
    };
    expect(stackOffset(p)).toBeCloseTo(H, 0);
  });

  it('lets conical bowls sink into each other', () => {
    const p: Profile = {
      version: 1,
      rim: { r: 80, y: 60 },
      wall: [],
      foot: { junction: { r: 30, y: 0 } },
      wallThickness: 5,
      shrinkage: 10,
    };
    const dy = stackOffset(p);
    expect(dy).toBeGreaterThan(5);
    expect(dy).toBeLessThan(30);
  });
});

describe('hanging ring', () => {
  it('is on by default and sits outside the upper back corner', () => {
    expect(defaultRibSettings().hole).toBe(true);
    const s = ribShape(defaultProfile(), defaultRibSettings());
    expect(s.hole).toEqual({ x: s.width + 3.5, y: s.height + 3.5, r: 4 });
    // the hole does not cut into the rib body
    expect(Math.hypot(s.hole!.x - s.width, s.hole!.y - s.height)).toBeGreaterThan(s.hole!.r);
    // the ring sticks out by offset + radius
    expect(Math.max(...s.outline.map((q) => q.x))).toBeCloseTo(s.width + 11.5, 1);
    expect(Math.max(...s.outline.map((q) => q.y))).toBeCloseTo(s.height + 11.5, 1);
  });

  it('is printed as a ring with a hole through it', () => {
    const p = defaultProfile();
    const without = ribShape(p, { ...defaultRibSettings(), hole: false, bevel: 'none' });
    const withRing = ribShape(p, { ...defaultRibSettings(), bevel: 'none' });
    const v0 = meshVolume(ribTriangles(without, 4, 'none'));
    const v1 = meshVolume(ribTriangles(withRing, 4, 'none'));
    // the lug outside the body minus the hole
    const shoelace = (q: { x: number; y: number }[]) =>
      Math.abs(q.reduce((acc, a, i) => { const b = q[(i + 1) % q.length]; return acc + a.x * b.y - b.x * a.y; }, 0)) / 2;
    const lug = shoelace(withRing.outline) - shoelace(without.outline);
    expect(lug).toBeGreaterThan(Math.PI * 16);
    expect(v1 - v0).toBeCloseTo((lug - Math.PI * 16) * 4, -1);
    const bevelled = meshVolume(ribTriangles(withRing, 4, 'right'));
    expect(bevelled).toBeGreaterThan(0);
    expect(bevelled).toBeLessThan(v1);
  });

  it('is cut in the laser file, which grows to hold it', () => {
    const s = ribShape(defaultProfile(), defaultRibSettings());
    const svg = ribLaserSvg(s, { labels: [] });
    expect(svg).toContain('<circle id="hole"');
    const w = Number(/width="([\d.]+)mm"/.exec(svg)![1]);
    expect(w).toBeGreaterThan(s.width + 11.5);
  });

  it('works on very low ribs too', () => {
    const flat = resizeProfile(defaultProfile(), 100, 20);
    const s = ribShape(flat, defaultRibSettings());
    expect(s.hole).not.toBeNull();
    expect(s.warnings).toEqual([]);
  });
});
