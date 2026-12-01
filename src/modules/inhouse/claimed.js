// 💀 "Bounty claimed" picture: the player's profile picture, greyed out, with a big red X over it.
// Pure JavaScript (pngjs) — nothing to install on the server besides `npm install`.
let PNG = null;
try { ({ PNG } = require('pngjs')); } catch { /* not installed → posters just use the normal picture */ }

const SIZE = 128;

async function crossedAvatar(url) {
  if (!PNG || !url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (res.status !== 200) return null;
    const img = PNG.sync.read(Buffer.from(await res.arrayBuffer()));
    const { width: w, height: h, data } = img;
    // Grey + darker, like a faded wanted poster
    for (let k = 0; k < data.length; k += 4) {
      const g = Math.round((data[k] * 0.3 + data[k + 1] * 0.59 + data[k + 2] * 0.11) * 0.7);
      data[k] = g; data[k + 1] = g; data[k + 2] = g;
    }
    // Thick red X (two diagonals) + a red frame
    const thick = Math.max(4, Math.round(w / 10));
    const paint = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      const k = (y * w + x) * 4;
      data[k] = 230; data[k + 1] = 30; data[k + 2] = 45; data[k + 3] = 255;
    };
    for (let t = 0; t < Math.max(w, h); t++) {
      const x = Math.round((t / Math.max(w, h)) * (w - 1));
      const y = Math.round((t / Math.max(w, h)) * (h - 1));
      for (let dx = -thick / 2; dx <= thick / 2; dx++) {
        paint(x + Math.round(dx), y);
        paint(w - 1 - x + Math.round(dx), y);
      }
    }
    const frame = Math.max(2, Math.round(w / 32));
    for (let x = 0; x < w; x++) for (let f = 0; f < frame; f++) { paint(x, f); paint(x, h - 1 - f); }
    for (let y = 0; y < h; y++) for (let f = 0; f < frame; f++) { paint(f, y); paint(w - 1 - f, y); }
    return PNG.sync.write(img);
  } catch {
    return null;
  }
}

module.exports = { crossedAvatar, SIZE };
