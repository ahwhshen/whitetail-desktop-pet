// Adapted from Forest-Wood/DesktopPlay (796ebd379ec4618477e8c384dac54b6dc0c24c3c), MIT. See notices.
function clampToArea(bounds, area) {
  return {
    ...bounds,
    x: Math.round(Math.max(area.x, Math.min(bounds.x, area.x + Math.max(0, area.width - bounds.width)))),
    y: Math.round(Math.max(area.y, Math.min(bounds.y, area.y + Math.max(0, area.height - bounds.height)))),
  };
}
function snapToArea(bounds, area, enabled, wasFlipped) {
  const result = clampToArea(bounds, area);
  let flipped = wasFlipped;
  if (enabled) {
    const left = Math.abs(bounds.x - area.x);
    const right = Math.abs(bounds.x + bounds.width - area.x - area.width);
    if (left <= 24 && left <= right) { result.x = area.x; flipped = true; }
    else if (right <= 24) { result.x = Math.max(area.x, area.x + area.width - bounds.width); flipped = false; }
    if (Math.abs(bounds.y - area.y) <= 24) result.y = area.y;
    else if (Math.abs(bounds.y + bounds.height - area.y - area.height) <= 24) result.y = Math.max(area.y, area.y + area.height - bounds.height);
  }
  return { bounds: result, flipped };
}

module.exports = {clampToArea, snapToArea};
