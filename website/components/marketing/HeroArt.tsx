/**
 * The curved layers along the lower-right edge of the hero.
 *
 * Inline SVG rather than an image: it is three paths, it scales without a
 * second asset, and it costs no request. Decorative and inert, so it is
 * hidden from assistive technology and never sits above the copy.
 *
 * The fills are tokens, not hexes. They used to be three literal values
 * copied out of the accent ramp, which meant the artwork kept the old hue
 * when the palette moved and nobody would have noticed until it was on
 * screen beside the new one.
 */
export default function HeroArt() {
  return (
    <svg
      className="hero-art"
      viewBox="0 0 720 460"
      fill="none"
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio="xMaxYMax slice"
    >
      <path d="M268 460C268 254 434 88 640 88c28 0 55 3 80 9v363H268z" fill="var(--color-wash)" />
      <path d="M392 460c0-137 111-248 248-248 28 0 55 5 80 13v235H392z" fill="var(--color-wash-200)" />
      <path d="M516 460c0-68 55-124 124-124 28 0 54 9 75 25v99H516z" fill="var(--color-wash-300)" />
    </svg>
  );
}
