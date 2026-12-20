// Union rectangle covering all displays in logical DIP coordinates.
function desktopBounds(displays = []) {
  if (!Array.isArray(displays) || !displays.length) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const d of displays) {
    const b = d?.bounds;
    if (!b) continue;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  return Number.isFinite(minX)
    ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    : null;
}

// Keep pointer points on real displays (avoid L-shaped dead zones in unions).
function clampToDisplays(displays, point) {
  if (!Array.isArray(displays) || !displays.length) return point;
  let best = point,
    bestDist = Infinity;
  for (const d of displays) {
    const b = d?.bounds;
    if (!b || b.width <= 0 || b.height <= 0) continue;
    const x = Math.min(b.x + b.width - 1, Math.max(b.x, point.x));
    const y = Math.min(b.y + b.height - 1, Math.max(b.y, point.y));
    const dist = Math.hypot(x - point.x, y - point.y);
    if (dist < bestDist) {
      bestDist = dist;
      best = { x, y };
      if (dist === 0) break;
    }
  }
  return best;
}

// Pick the desktopCapturer screen source matching a target display.
// On multi-monitor Windows setups, Chromium can leave source.display_id empty;
// fall back to matching by display index in screen.getAllDisplays() before
// falling back to the first source.
function sourceForDisplay(sources, displays = [], targetDisplay = null) {
  if (!Array.isArray(sources) || !sources.length) return null;
  if (sources.length === 1) return sources[0];
  if (targetDisplay) {
    const id = String(targetDisplay.id);
    const byId = sources.find((s) => s.display_id && s.display_id === id);
    if (byId) return byId;
    const index = displays.findIndex((d) => d.id === targetDisplay.id);
    if (index >= 0 && index < sources.length) {
      if (displays.length === sources.length) return sources[index];
      const byName = sources.find(
        (s) => s.name === `Screen ${index + 1}` || s.id === `screen:${index}:0`,
      );
      if (byName) return byName;
      return sources[index];
    }
  }
  return sources[0];
}

function primaryScreenSource(sources, displays = [], primaryDisplay = null) {
  return sourceForDisplay(sources, displays, primaryDisplay);
}

module.exports = {
  desktopBounds,
  clampToDisplays,
  sourceForDisplay,
  primaryScreenSource,
};
