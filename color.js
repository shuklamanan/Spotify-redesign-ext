// Picks a song colour out of its album art. Shared by background.js (which can
// fetch the image past CORS thanks to host_permissions) and stage.js (fallback
// when the background worker cannot answer).
(() => {
  const FALLBACK_COLOR = '#1ed760';

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }

  function hslToHex(h, s, l) {
    const f = (n) => {
      const k = (n + h * 12) % 12;
      const a = s * Math.min(l, 1 - l);
      const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(c * 255).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
  }

  // Weighted average that favours saturated, mid-bright pixels, then pushed to
  // a vivid tone that reads as a glow on black.
  self.srAlbumColor = async function srAlbumColor(url) {
    const response = await fetch(url, { mode: 'cors' });
    if (!response.ok) throw new Error(`album art ${response.status}`);
    const bitmap = await createImageBitmap(await response.blob(), { resizeWidth: 24, resizeHeight: 24 });
    const canvas = new OffscreenCanvas(24, 24);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, 24, 24);

    let r = 0, g = 0, b = 0, weight = 0;
    for (let i = 0; i < data.length; i += 4) {
      const max = Math.max(data[i], data[i + 1], data[i + 2]);
      const min = Math.min(data[i], data[i + 1], data[i + 2]);
      const saturation = max ? (max - min) / max : 0;
      const value = max / 255;
      const w = saturation * saturation * (value > 0.15 ? value : 0);
      r += data[i] * w; g += data[i + 1] * w; b += data[i + 2] * w; weight += w;
    }
    if (weight < 1) return FALLBACK_COLOR; // black-and-white cover

    const [h, s, l] = rgbToHsl(r / weight, g / weight, b / weight);
    return hslToHex(h, Math.max(s, 0.55), Math.min(Math.max(l, 0.45), 0.62));
  };
})();
