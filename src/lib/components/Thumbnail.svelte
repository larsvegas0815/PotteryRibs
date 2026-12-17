<script lang="ts">
  // Small side view of a vessel: silhouette on the left, cross-section on the right.
  import { crossSection, handleBand, wallPolyline, type Profile, type Pt } from '$lib/geometry';

  let { profile }: { profile: Profile } = $props();

  const section = $derived(crossSection(profile, 12));
  const wall = $derived(wallPolyline(profile, 12));
  const band = $derived(profile.handle?.enabled ? handleBand(profile, profile.handle) : null);
  const maxR = $derived(Math.max(...wall.map((q) => q.r), ...(band ?? []).map((q) => q.r), profile.foot.junction.r));
  const silhouette = $derived([
    { r: 0, y: 0 },
    { r: profile.foot.junction.r, y: 0 },
    ...wall,
    { r: 0, y: profile.rim.y },
  ]);
  const pad = $derived(Math.max(maxR * 2, profile.rim.y) * 0.08);
  const path = (pts: Pt[], mirror = false) =>
    pts.map((q, i) => `${i ? 'L' : 'M'}${(mirror ? -q.r : q.r).toFixed(1)} ${(-q.y).toFixed(1)}`).join(' ') + ' Z';
</script>

<svg viewBox="{-maxR - pad} {-profile.rim.y - pad} {2 * (maxR + pad)} {profile.rim.y + 2 * pad}" aria-hidden="true">
  <path d={path(silhouette, true)} fill="#e9dccb" stroke="#7d5a3c" stroke-width={maxR / 60} />
  {#if band}
    <path d={path(band)} fill="#c99f78" stroke="#7d5a3c" stroke-width={maxR / 60} />
  {/if}
  <path d={path(section)} fill="#c99f78" stroke="#7d5a3c" stroke-width={maxR / 60} />
</svg>

<style>
  svg {
    width: 100%;
    height: 100%;
    display: block;
  }
</style>
