// Geometry of a vessel. All lengths in mm, fired (final) size unless a name says "wet".
// The vessel is a body of revolution: points are (r, y) in the right half of the side view,
// r = distance from the axis, y = height above the standing surface.

export interface Pt {
  r: number;
  y: number;
}

/**
 * On-curve point of the wall with its Bézier handles, given relative to the point.
 * Missing handles come from a smooth curve through the points (older documents, import).
 * `corner`: the two handles may point in different directions (otherwise they stay in line).
 */
export interface Node extends Pt {
  hin?: Pt;
  hout?: Pt;
  corner?: boolean;
}

export interface Foot {
  /**
   * Upper outer edge of the foot: its radius is the foot radius, its height the foot height.
   * The foot is a trimmed ring as thick as the wall; the underside of the base inside the ring is
   * flush with this point. Height 0 means a flat base without a foot.
   */
  junction: Node;
}

export interface Profile {
  version: 1;
  /** Rim: outer edge at the top of the vessel. Height and diameter of the vessel. */
  rim: Node;
  /** On-curve points of the wall between the foot junction and the rim, bottom to top. */
  wall: Node[];
  foot: Foot;
  /** Wall thickness of the finished piece (fixed for now). */
  wallThickness: number;
  /** Clay shrinkage from wet to fired, in percent. */
  shrinkage: number;
  /** Fill level for the capacity: distance below the rim, mm (default FILL_GAP_DEFAULT). */
  fillGap?: number;
}

export const FILL_GAP_DEFAULT = 10;
export const FILL_GAP_MAX = 30;

export type RibBevel = 'none' | 'right' | 'left';

export interface RibSettings {
  version: 1;
  /** material thickness of the rib (3D print / laser sheet) */
  thickness: number;
  /** 45° bevel on the profile edge: right-handed on the top face, left-handed on the bottom face */
  bevel: RibBevel;
  batLocator: { enabled: boolean; batDiameter: number };
  /** hole in the upper back corner, to hang the rib up */
  hole: boolean;
}

export type GlazeFinish = 'matte' | 'satin' | 'gloss';

export interface Glaze {
  version: 1;
  finish: GlazeFinish;
  color: string;
  /** glaze the inside too (preview only) */
  inside: boolean;
}
