// A crop (fractions 0..1 of the screenshot) centred on the click, for click steps.
// The area is about 2.5x the clicked element, never smaller than 40% of each side.
export function clickCrop(step) {
  const { point, rect, vw, vh } = step || {};
  if (!point || !vw || !vh) return null;
  const rw = rect ? rect.w / vw : 0, rh = rect ? rect.h / vh : 0;
  const f = Math.min(1, Math.max(0.4, rw * 2.5, rh * 2.5));
  if (f >= 0.95) return null; // the element is almost the whole screen: nothing worth cropping
  const clamp = (v) => Math.min(1 - f, Math.max(0, v));
  const r = (n) => Math.round(n * 10000) / 10000;
  return { x: r(clamp(point.x / vw - f / 2)), y: r(clamp(point.y / vh - f / 2)), w: f, h: f };
}
