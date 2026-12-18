<script lang="ts">
  // The PotteryRibs mark: clay, rib and the profile line between them.
  // Same drawing as design/logo.svg, without the empty margin around the tile.
  let { size = 28 }: { size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="100 100 824 824" aria-hidden="true">
  <defs>
    <linearGradient id="logo-clay" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff9a62" />
      <stop offset="1" stop-color="#d9492b" />
    </linearGradient>
    <linearGradient id="logo-rib" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#23506b" />
      <stop offset="1" stop-color="#10283a" />
    </linearGradient>
    <clipPath id="logo-tile"><rect x="100" y="100" width="824" height="824" rx="185" /></clipPath>
  </defs>
  <g clip-path="url(#logo-tile)">
    <path d="M 600 90 C 600 230 430 270 440 410 C 450 550 720 550 720 700 C 720 820 590 850 590 934 L 90 934 L 90 90 Z" fill="url(#logo-clay)" />
    <path d="M 600 90 C 600 230 430 270 440 410 C 450 550 720 550 720 700 C 720 820 590 850 590 934 L 934 934 L 934 90 Z" fill="url(#logo-rib)" />
    <path d="M 600 90 C 600 230 430 270 440 410 C 450 550 720 550 720 700 C 720 820 590 850 590 934" fill="none" stroke="#fff4e6" stroke-width="30" />
    <circle cx="790" cy="236" r="50" fill="#fff4e6" />
  </g>
</svg>
