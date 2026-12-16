<script lang="ts">
  // The PotteryRibs mark (pot with a rib against its profile), without the icon background.
  // Same drawing as design/logo.svg.
  let { size = 28 }: { size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="200 220 650 590" aria-hidden="true">
  <path
    d="M 262 300 L 610 300 C 652 500 664 668 556 734 L 556 774 L 316 774 L 316 734 C 208 668 220 500 262 300 Z"
    fill="#c8794a"
  />
  <ellipse cx="436" cy="300" rx="174" ry="30" fill="#9c5430" />
  <path
    d="M 632 232 L 806 232 Q 834 232 834 260 L 834 766 Q 834 794 806 794 L 578 794 L 578 742 C 690 672 676 500 632 300 Z"
    fill="#2f6f8f"
  />
  <circle cx="768" cy="308" r="30" fill="var(--panel, #fbfaf8)" />
</svg>
