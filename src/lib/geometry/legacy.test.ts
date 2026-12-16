import { describe, expect, it } from 'vitest';
import { convertLegacyForm, legacyWall, LEGACY_TOLERANCE, type LegacyForm } from './legacy';
import { outerContour, wetFactor } from './profile';
import { ribShape } from './rib';

function legacy(patch: Partial<LegacyForm> = {}): LegacyForm {
  return {
    id: 20,
    name: 'Tasse',
    status: 'TE',
    diameter: 85,
    height: 100,
    footDiameter: 50,
    footHeight: 5,
    ribWidth: 68,
    shrinkage: 15,
    cncThickness: 4,
    addBatLocator: true,
    batDiameter: 300,
    ribBevel: 'RH',
    dateCreated: '2024-08-12T10:00:00Z',
    dateModified: '2025-01-01T10:00:00Z',
    // wet rib coordinates: x relative to the wet foot radius
    controlPoints: [
      { x: 25, y: 20 },
      { x: 10, y: 70 },
      { x: 25, y: 110 },
    ],
    ...patch,
  };
}

describe('legacy conversion', () => {
  it('starts on the old foot and ends at the rim', () => {
    const w = legacyWall(legacy());
    expect(w[0]).toEqual({ r: 25, y: 5 });
    expect(w.at(-1)).toEqual({ r: 42.5, y: 100 });
  });

  it('keeps the dimensions and the cylindrical foot', () => {
    const { profile } = convertLegacyForm(legacy());
    expect(profile.rim).toEqual({ r: 42.5, y: 100 });
    expect(profile.foot.junction).toEqual({ r: 25, y: 5 });
    expect(profile.foot.recess).toBe(0);
    expect(profile.shrinkage).toBe(15);
    // flat base, straight down from the junction
    expect(outerContour(profile).slice(0, 3)).toEqual([
      { r: 0, y: 0 },
      { r: 25, y: 0 },
      { r: 25, y: 5 },
    ]);
  });

  it('follows the old curve within the tolerance', () => {
    for (const cps of [
      [{ x: 10, y: 20 }],
      [
        { x: 25, y: 20 },
        { x: 10, y: 70 },
        { x: 25, y: 110 },
      ],
      [
        { x: 60, y: 10 },
        { x: 80, y: 30 },
      ],
    ]) {
      const c = convertLegacyForm(legacy({ controlPoints: cps }));
      expect(c.deviation).toBeLessThanOrEqual(LEGACY_TOLERANCE);
      expect(c.profile.wall.length).toBeLessThanOrEqual(8);
    }
  });

  it('maps status and rib settings', () => {
    const c = convertLegacyForm(legacy());
    expect(c.status).toBe('testing');
    expect(c.rib.bevel).toBe('right');
    expect(c.rib.batLocator).toEqual({ enabled: true, batDiameter: 300 });
    expect(c.rib.thickness).toBe(4);
    expect(c.rib.minWidth).toBe(68);
    expect(convertLegacyForm(legacy({ status: 'PR', ribBevel: 'LH' })).rib.bevel).toBe('left');
  });

  it('gives a rib with the same origin as the old one (wet foot radius)', () => {
    const f = legacy();
    const c = convertLegacyForm(f);
    const s = ribShape(c.profile, c.rib);
    const top = s.outline[s.profileCount - 1];
    expect(top.x).toBeCloseTo(((f.diameter - f.footDiameter) / 2) * wetFactor(c.profile));
    expect(s.width).toBeGreaterThanOrEqual(f.ribWidth);
  });
});
