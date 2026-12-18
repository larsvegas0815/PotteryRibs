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
  type Handle,
  recordExport,
  handleInnerSize,
  versionState,
  hasTool,
  ribVersionState,
  sameContour,
  defaultHandle,
  dieTriangles,
  diePlate,
  formerOutline,
  formerTriangles,
  HANDLE_SECTIONS,
  handleCenterline,
  handleLength,
  handleSweep,
  normalizeFreeHalf,
  splitHandle,
  formerThickness,
  outerRadiusAt,
  sectionArea,
  sectionOutline,
  sectionSvg,
  wetProfile,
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
    // the hole's centre is where the top and the back edge meet
    expect(s.hole).toEqual({ x: s.width, y: s.height, r: 4 });
    // the ring sticks out by its radius
    expect(Math.max(...s.outline.map((q) => q.x))).toBeCloseTo(s.width + 8, 1);
    expect(Math.max(...s.outline.map((q) => q.y))).toBeCloseTo(s.height + 8, 1);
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
    expect(w).toBeGreaterThan(s.width + 8);
  });

  it('works on very low ribs too', () => {
    const flat = resizeProfile(defaultProfile(), 100, 20);
    // a 200 mm plate is wider than the default 150 mm bat: without the bat locator here
    const s = ribShape(flat, { ...defaultRibSettings(), batLocator: { enabled: false, batDiameter: 150 } });
    expect(s.hole).not.toBeNull();
    expect(s.warnings).toEqual([]);
  });
});

describe('handle', () => {
  const withHandle = (patch: Partial<Handle> = {}): Profile => {
    const p = defaultProfile();
    return normalizeProfile({ ...p, handle: { ...defaultHandle(p), ...patch } });
  };

  it('keeps the handle through normalizing, scaling and resizing', () => {
    const p = withHandle();
    expect(p.handle?.enabled).toBe(true);
    const wet = wetProfile(p);
    expect(wet.handle!.width).toBeCloseTo(p.handle!.width * wetFactor(p), 6);
    expect(wet.handle!.top).toBeCloseTo(p.handle!.top * wetFactor(p), 6);
    const big = resizeProfile(p, p.rim.r, p.rim.y * 1.2);
    expect(big.handle!.top).toBeCloseTo(p.handle!.top * 1.2, 6);
    expect(big.handle!.width).toBe(p.handle!.width);
    // the attachments stay on the wall
    const low = normalizeProfile({ ...p, handle: { ...p.handle!, top: 500, bottom: -10 } });
    expect(low.handle!.top).toBeLessThan(p.rim.y);
    expect(low.handle!.bottom).toBeGreaterThan(p.foot.junction.y);
  });

  it('starts and ends the centre line on the outer wall', () => {
    const p = withHandle();
    const c = handleCenterline(p, p.handle!);
    expect(c[0].y).toBeCloseTo(p.handle!.top, 6);
    expect(c[0].r).toBeCloseTo(outerRadiusAt(p, p.handle!.top), 6);
    expect(c[c.length - 1].y).toBeCloseTo(p.handle!.bottom, 6);
    expect(handleLength(p, p.handle!)).toBeGreaterThan(p.handle!.top - p.handle!.bottom);
  });

  for (const section of HANDLE_SECTIONS) {
    it(`fills width × thickness with the ${section} section`, () => {
      const h = withHandle({ section, width: 22, thickness: 8, curve: 0 }).handle!;
      const s = sectionOutline(h);
      expect(Math.max(...s.map((q) => q.x)) - Math.min(...s.map((q) => q.x))).toBeCloseTo(22, 0);
      expect(Math.max(...s.map((q) => q.y)) - Math.min(...s.map((q) => q.y))).toBeCloseTo(8, 0);
      expect(signedArea(s.map((q) => ({ r: q.x, y: q.y })))).toBeGreaterThan(0);
      expect(sectionArea(h)).toBeLessThan(22 * 8);
    });

    it(`makes a closed die plate with the ${section} hole`, () => {
      const p = withHandle({ section });
      const t = dieTriangles(p)!;
      expect(isWatertight(t)).toBe(true);
      const { size, thickness } = p.handle!.die;
      const wf = wetFactor(p);
      const expected = (Math.PI * (size / 2) ** 2 - sectionArea(p.handle!) * wf * wf) * thickness;
      expect(Math.abs(meshVolume(t) - expected) / expected).toBeLessThan(0.002);
      expect(diePlate(p)!.fits).toBe(true);
    });
  }

  it('makes a closed handle former between the handle and the wall', () => {
    const t = formerTriangles(withHandle())!;
    expect(isWatertight(t)).toBe(true);
    expect(meshVolume(t)).toBeGreaterThan(0);
  });

  it('warns when the die plate is too small for the section', () => {
    const p = withHandle({ width: 60, die: { shape: 'square', size: 40, height: 40, thickness: 5 } });
    expect(diePlate(p)!.fits).toBe(false);
    // a flat rectangle: wide enough, but too low for a thick section
    const wide = withHandle({ width: 20, thickness: 30, die: { shape: 'square', size: 100, height: 30, thickness: 5 } });
    expect(diePlate(wide)!.fits).toBe(false);
    const tall = withHandle({ width: 20, thickness: 10, die: { shape: 'square', size: 100, height: 30, thickness: 5 } });
    expect(diePlate(tall)!.fits).toBe(true);
    const d = diePlate(tall)!;
    expect(Math.max(...d.outer.map((q) => q.y)) - Math.min(...d.outer.map((q) => q.y))).toBe(30);
  });

  it('mirrors the free section and keeps it filling -1 … 1', () => {
    const freeHalf = normalizeFreeHalf([{ r: 0, y: 2 }, { r: 4, y: 2 }, { r: 4, y: 0 }, { r: 0, y: 0 }]);
    expect(freeHalf[0].r).toBe(0);
    const s = sectionOutline({ ...withHandle().handle!, section: 'free', freeHalf, width: 10, thickness: 4 });
    expect(Math.max(...s.map((q) => q.x))).toBeCloseTo(5, 1);
    expect(Math.min(...s.map((q) => q.x))).toBeCloseTo(-5, 1);
    expect(Math.min(...s.map((q) => q.y))).toBeCloseTo(-2, 1);
  });

  it('bends the curved section either way', () => {
    const mean = (curve: number) => {
      const s = sectionOutline(withHandle({ section: 'curved', curve, width: 20, thickness: 4 }).handle!);
      const centre = s.filter((q) => Math.abs(q.x) < 2), ends = s.filter((q) => Math.abs(q.x) > 8);
      const avg = (a: typeof s) => a.reduce((t, q) => t + q.y, 0) / a.length;
      return avg(centre) - avg(ends);
    };
    expect(mean(1)).toBeGreaterThan(3);
    expect(mean(-1)).toBeLessThan(-3);
    expect(Math.abs(mean(0))).toBeLessThan(0.5);
  });

  it('starts with one point with Bézier handles, and attachments with handles', () => {
    const h = withHandle().handle!;
    expect(h.points.length).toBe(1);
    expect(h.points[0].hin).toBeDefined();
    expect(h.points[0].hout).toBeDefined();
    expect(h.topOut).toBeDefined();
    expect(h.bottomIn).toBeDefined();
  });

  it('adds a point on the handle without changing its curve', () => {
    const p = withHandle();
    const before = handleCenterline(p, p.handle!, 64);
    const q = before[Math.round(before.length * 0.3)];
    const s = splitHandle(p, p.handle!, q)!;
    expect(s.handle.points.length).toBe(2);
    const fine = handleCenterline(p, p.handle!, 512);
    const after = handleCenterline(p, s.handle, 64);
    for (const pt of after) {
      const d = Math.min(...fine.map((b) => Math.hypot(b.r - pt.r, b.y - pt.y)));
      expect(d).toBeLessThan(0.05);
    }
  });

  it('makes the former as thick as the wet handle is wide', () => {
    const wet = wetProfile(withHandle());
    expect(formerThickness(wet.handle!)).toBeCloseTo(wet.handle!.width, 6);
  });

  it('sweeps rings of the section along the centre line', () => {
    const p = withHandle();
    const s = handleSweep(p, p.handle!, 12, 24);
    expect(s.positions.length).toBe(s.rings * s.n * 3);
    expect(sectionSvg(p)).toContain('<path id="section"');
  });
});

describe('handle, part 2', () => {
  const withHandle = (patch: Partial<Handle> = {}): Profile => {
    const p = defaultProfile();
    return normalizeProfile({ ...p, handle: { ...defaultHandle(p), ...patch } });
  };

  it('keeps a switched-off handle with all its settings', () => {
    const p = withHandle({ section: 'curved', curve: -0.4, width: 25 });
    const off = normalizeProfile({ ...p, handle: { ...p.handle!, enabled: false } });
    expect(off.handle).toBeDefined();
    const on = normalizeProfile({ ...off, handle: { ...off.handle!, enabled: true } });
    expect(on.handle).toEqual(p.handle);
  });

  it('gives the former a flat side towards the vessel, lying on y = 0', () => {
    const wet = wetProfile(withHandle());
    const o = formerOutline(wet, wet.handle!)!;
    const first = o[0], last = o[o.length - 1];
    expect(first.y).toBeCloseTo(0, 6);
    expect(last.y).toBeCloseTo(0, 6);
    expect(Math.min(...o.map((q) => q.y))).toBeGreaterThanOrEqual(-1e-9);
    // as long as the distance between the attachments
    const top = { r: outerRadiusAt(wet, wet.handle!.top), y: wet.handle!.top };
    expect(Math.abs(first.x - last.x)).toBeLessThan(Math.hypot(top.r, top.y) + 1);
    expect(isWatertight(formerTriangles(withHandle())!)).toBe(true);
  });

  it('sets the corner radius of the square section in percent', () => {
    const area = (corner: number) => sectionArea(withHandle({ section: 'rounded', width: 20, thickness: 10, corner }).handle!);
    expect(area(0)).toBeCloseTo(200, -0.5);
    // 100 %: radius 5 = half the thickness, a stadium
    expect(area(100)).toBeCloseTo(10 * 10 + Math.PI * 25, -0.5);
    expect(isWatertight(dieTriangles(withHandle({ section: 'rounded', corner: 0 }))!)).toBe(true);
    expect(isWatertight(dieTriangles(withHandle({ section: 'rounded', corner: 100 }))!)).toBe(true);
  });

  it('leaves the bat locator off for new forms, ready for 150 mm bats', () => {
    expect(defaultRibSettings().batLocator).toEqual({ enabled: false, batDiameter: 150 });
  });
});

describe('rib versions', () => {
  const p = withHandles(defaultProfile());

  it('starts at v1 and keeps the number while the contour stays', () => {
    expect(ribVersionState(p, []).version).toBe(1);
    const e1 = recordExport(p, []);
    expect(e1.map((e) => e.version)).toEqual([1]);
    expect(recordExport(p, e1)).toBe(e1);
    expect(ribVersionState(p, e1)).toMatchObject({ version: 1, changed: false });
  });

  it('ignores what does not change the rib contour', () => {
    const e1 = recordExport(p, []);
    const same = normalizeProfile({ ...p, wallThickness: 6, fillGap: 20, handle: defaultHandle(p) });
    expect(ribVersionState(same, e1).changed).toBe(false);
    // a point added on the curve does not change its shape
    const split = splitWall(p, 0, 0.4).profile;
    expect(ribVersionState(split, e1).changed).toBe(false);
  });

  it('counts up when the contour or the shrinkage changes', () => {
    const e1 = recordExport(p, []);
    const wider = resizeProfile(p, p.rim.r + 1, p.rim.y);
    expect(ribVersionState(wider, e1)).toMatchObject({ version: 2, changed: true });
    expect(ribVersionState({ ...p, shrinkage: p.shrinkage + 1 }, e1).version).toBe(2);
    const e2 = recordExport(wider, e1);
    expect(e2.map((e) => e.version)).toEqual([1, 2]);
    expect(e2[1].profile.handle).toBeUndefined();
  });

  it('goes back to the number of an earlier version with the same contour', () => {
    const wider = resizeProfile(p, p.rim.r + 1, p.rim.y);
    const e2 = recordExport(wider, recordExport(p, []));
    const back = ribVersionState(p, e2);
    expect(back).toMatchObject({ version: 1, changed: true });
    expect(back.matches?.version).toBe(1);
    const e3 = recordExport(p, e2);
    expect(e3.map((e) => e.version)).toEqual([1, 2, 1]);
    // a new shape after that gets the next free number
    expect(ribVersionState(resizeProfile(p, p.rim.r + 2, p.rim.y), e3).version).toBe(3);
  });

  it('compares within a tenth of a millimetre', () => {
    const nudged = resizeProfile(p, p.rim.r + 0.02, p.rim.y);
    expect(sameContour(p, nudged)).toBe(true);
    expect(sameContour(p, resizeProfile(p, p.rim.r + 0.5, p.rim.y))).toBe(false);
  });
});

describe('handle tool versions', () => {
  const base = defaultProfile();
  const mug = (patch: Partial<Handle> = {}, p = base): Profile =>
    normalizeProfile({ ...p, handle: { ...defaultHandle(p), ...patch } });

  it('versions the former and the die separately', () => {
    const p = mug();
    const former = recordExport(p, [], 'former');
    const die = recordExport(p, [], 'die');
    // another cross-section shape of the same width: new die, same former
    const square = mug({ section: 'rounded' });
    expect(versionState(square, former, 'former').changed).toBe(false);
    expect(versionState(square, die, 'die')).toMatchObject({ version: 2, changed: true });
    // a wider strap: new die and new former (the strap must fit on it)
    const wide = mug({ width: 24 });
    expect(versionState(wide, former, 'former').changed).toBe(true);
    expect(versionState(wide, die, 'die').changed).toBe(true);
  });

  it('counts a new handle curve for the former only', () => {
    const p = mug();
    const h = p.handle!;
    const bent = normalizeProfile({ ...p, handle: { ...h, points: h.points.map((q) => ({ ...q, r: q.r + 4 })) } });
    expect(versionState(bent, recordExport(p, [], 'former'), 'former').changed).toBe(true);
    expect(versionState(bent, recordExport(p, [], 'die'), 'die').changed).toBe(false);
  });

  it('ignores the rib, the die plate and a wider vessel below the handle for the handle tools', () => {
    const p = mug();
    const plate = mug({ die: { shape: 'square', size: 80, height: 50, thickness: 8 } });
    expect(versionState(plate, recordExport(p, [], 'die'), 'die').changed).toBe(false);
    expect(versionState(plate, recordExport(p, [], 'former'), 'former').changed).toBe(false);
    // a rib export keeps no handle; the handle does not change the rib
    const e = recordExport(p, [], 'rib');
    expect(e[0].profile.handle).toBeUndefined();
    expect(versionState(mug({ width: 30 }), e, 'rib').changed).toBe(false);
  });

  it('knows when there is no handle tool', () => {
    expect(hasTool(base, 'former')).toBe(false);
    expect(hasTool(base, 'rib')).toBe(true);
    expect(hasTool(mug(), 'die')).toBe(true);
  });
});

describe('handle opening and former changes', () => {
  const base = defaultProfile();
  const mug = (patch: Partial<Handle> = {}, p = base): Profile =>
    normalizeProfile({ ...p, handle: { ...defaultHandle(p), ...patch } });

  it('measures the clear inside of the handle', () => {
    const p = mug();
    const s = handleInnerSize(p, p.handle!)!;
    expect(s.width).toBeGreaterThan(10);
    expect(s.height).toBeGreaterThan(20);
    // a thicker strap leaves less room inside
    const thick = mug({ thickness: 14 });
    const t = handleInnerSize(thick, thick.handle!)!;
    expect(t.width).toBeLessThan(s.width);
    expect(t.height).toBeLessThan(s.height);
  });

  it('gives a new former version for a thicker strap and for a changed wall at the handle', () => {
    const p = mug();
    const e = recordExport(p, [], 'former');
    expect(versionState(mug({ thickness: p.handle!.thickness + 2 }), e, 'former').changed).toBe(true);
    // a fuller belly between the attachments moves the wall under the handle
    const fuller = normalizeProfile({ ...p, wall: p.wall.map((q) => ({ ...q, r: q.r + 3 })) });
    expect(versionState(fuller, e, 'former').changed).toBe(true);
  });
});

describe('laser svg of a waisted vessel', () => {
  it('keeps the whole curve inside the drawing', () => {
    const p = defaultProfile();
    // a narrow waist: the wall runs left of the rib's reference line
    const waisted = normalizeProfile({ ...p, wall: p.wall.map((q) => ({ ...q, r: q.r * 0.6 })) });
    const svg = ribLaserSvg(ribShape(waisted, defaultRibSettings()), { labels: [] });
    const xs = [...svg.matchAll(/[CLM] (-?[\d.]+) (-?[\d.]+)/g)].map((m) => +m[1]);
    expect(Math.min(...xs)).toBeGreaterThan(0);
  });
});
