// Grab one frame from a live screen or window share and return it as a PNG Blob (capped at 3840px wide).
export async function frameBlob(track, stream, maxWidth) {
  let bmp = null;
  if (window.ImageCapture) { try { bmp = await new ImageCapture(track).grabFrame(); } catch (e) { bmp = null; } }
  if (!bmp) {
    const v = document.createElement('video');
    v.muted = true; v.srcObject = stream;
    await v.play();
    await new Promise((r) => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => r()) : setTimeout(r, 300)));
    bmp = await createImageBitmap(v);
    v.srcObject = null;
  }
  const maxW = maxWidth > 0 ? Math.min(maxWidth, 3840) : 3840;
  const k = Math.min(1, maxW / bmp.width);
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close();
  return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('Could not read the captured frame'))), 'image/png'));
}
