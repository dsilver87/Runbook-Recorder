// Recolours the cyan in the logo and icons to the chosen accent. A pixel is "cyan" when its green and blue sit well above its red; the dark tile and white
// strokes stay as they are, and the antialiased edges blend smoothly. Keep recolorPixels in step with the copy in background.js (the service worker can't import this).
export function recolorPixels(data, hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || "")); if (!m) return data;
  const ar = parseInt(m[1].slice(0, 2), 16), ag = parseInt(m[1].slice(2, 4), 16), ab = parseInt(m[1].slice(4, 6), 16);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const t = Math.max(0, Math.min(1, ((g + b) / 2 - r - 30) / 180)); if (!t) continue;
    const k = Math.max(g, b) / 255;                                  // keep the shading of the original pixel
    data[i] = Math.round(r * (1 - t) + ar * k * t); data[i + 1] = Math.round(g * (1 - t) + ag * k * t); data[i + 2] = Math.round(b * (1 - t) + ab * k * t);
  }
  return data;
}
const cache = new Map();
// A data: URL of an icon recoloured to hex (null hex: the original URL).
export function recolorUrl(url, hex) {
  if (!hex) return Promise.resolve(url);
  const key = url + "|" + hex; if (cache.has(key)) return cache.get(key);
  const p = new Promise((resolve) => {
    const img = new Image(); img.onload = () => {
      try { const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight; const x = c.getContext("2d"); x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height); recolorPixels(d.data, hex); x.putImageData(d, 0, 0); resolve(c.toDataURL("image/png")); } catch { resolve(url); } };
    img.onerror = () => resolve(url); img.src = url;
  });
  cache.set(key, p); return p;
}
// Recolours every logo image in the page (those whose src starts with icons/icon); null puts the originals back.
export async function paintImages(hex, root = document) {
  for (const img of root.querySelectorAll('img[src^="icons/icon"], img[data-orig^="icons/icon"]')) {
    const orig = img.dataset.orig || img.getAttribute("src"); img.dataset.orig = orig;
    img.src = hex ? await recolorUrl(orig, hex) : orig;
  }
}
