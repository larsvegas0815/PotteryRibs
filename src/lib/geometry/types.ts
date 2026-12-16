// Geometry of a vessel. All lengths in mm, fired (final) size unless a name says "wet".
// The vessel is a body of revolution: points are (r, y) in the right half of the side view,
// r = distance from the axis, y = height above the standing surface.

export interface Pt {
  r: number;
  y: number;
}

export interface FootRing {
  /** radius of the ring's outer edge on the standing surface */
  outerRadius: number;
  /** radius of the ring's inner edge on the standing surface */
  innerRadius: number;
}

export interface Foot {
  /** Where the wall meets the foot: the outer contour runs straight from here down to the ring. */
  junction: Pt;
  /** The (outer) foot ring. With `recess` = 0 the base is flat and the ring has no meaning. */
  ring: FootRing;
  /** Height of the underside inside the ring(s) above the standing surface (the trimmed recess). */
  recess: number;
  /** Optional second, inner ring for large plates. Must lie inside `ring`. */
  innerRing: FootRing | null;
}

export interface Profile {
  version: 1;
  /** Rim: outer edge at the top of the vessel. Height and diameter of the vessel. */
  rim: Pt;
  /** On-curve points of the wall between the foot junction and the rim, bottom to top. */
  wall: Pt[];
  foot: Foot;
  /** Wall thickness of the finished piece (fixed for now). */
  wallThickness: number;
  /** Clay shrinkage from wet to fired, in percent. */
  shrinkage: number;
}

export type RibBevel = 'none' | 'right' | 'left';

export interface RibSettings {
  version: 1;
  /** material thickness of the rib (3D print / laser sheet) */
  thickness: number;
  /** 45° bevel on the profile edge: right-handed on the top face, left-handed on the bottom face */
  bevel: RibBevel;
  batLocator: { enabled: boolean; batDiameter: number };
  /** Optional wider rib; the rib is never narrower than what the profile needs. */
  minWidth: number | null;
}

export type GlazeFinish = 'matte' | 'satin' | 'gloss';

export interface Glaze {
  version: 1;
  finish: GlazeFinish;
  color: string;
  /** glaze the inside too (preview only) */
  inside: boolean;
}
