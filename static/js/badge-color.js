// Deterministic badge color/initials for items with no stored brand color
// (the mockup shows real brand hex colors for known merchants like iFood/
// Netflix — without that lookup table here, a stable hash-based color keeps
// each item visually distinct instead of everything defaulting to the same gray).

import { BRAND_ICONS } from "./brand-icons.js";

const PALETTE = ["#EA1D2C", "#FF6A00", "#1DB954", "#4285F4", "#9b5de5", "#B31217", "#003791", "#605d5d", "#00838f"];

// Real brand logo lookup — checks description (+ optional category) against
// each BRAND_ICONS entry's `match` keywords, same substring convention as the
// ported source file (first match in insertion order wins). Returns
// {svg, color, title} or null when nothing matches, so callers fall back to
// the generic initials+hash-color badge below.
export function brandIcon(text) {
  const haystack = String(text || "").toLowerCase();
  if (!haystack) return null;
  for (const entry of Object.values(BRAND_ICONS)) {
    if (entry.match.some((kw) => haystack.includes(kw))) {
      return { svg: entry.svg, color: entry.color, title: entry.title };
    }
  }
  return null;
}

// Renders either the real brand logo or the initials+hash-color fallback —
// the single entry point views should use. Two sub-conventions inherited
// from the ported data: real Simple Icons paths are a monochrome mark meant
// to be filled with the brand color on a plain light circle (a colored badge
// behind a same-colored mark would be invisible — e.g. Spotify's own logo is
// already green); the handful of hand-made "monogram" entries (no vector logo
// available) instead use `color` as the badge background with their own
// white/dark text already baked into the svg — detected here by tag name.
export function badgeHtml(text, size = 38) {
  const brand = brandIcon(text);
  if (brand) {
    const iconSize = Math.round(size * 0.55);
    const isMonogram = brand.svg.trim().startsWith("<text");
    const bg = isMonogram ? brand.color : "#fff";
    const svgFill = isMonogram ? "currentColor" : brand.color;
    return `<div class="badge" style="background:${bg}" title="${brand.title}">
      <svg width="${iconSize}" height="${iconSize}" viewBox="0 0 24 24" fill="${svgFill}">${brand.svg}</svg>
    </div>`;
  }
  return `<div class="badge" style="background:${colorFor(text)}">${initials(text)}</div>`;
}

export function colorFor(seed) {
  let h = 0;
  for (const c of String(seed || "?")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function initials(text) {
  const words = String(text || "?").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
