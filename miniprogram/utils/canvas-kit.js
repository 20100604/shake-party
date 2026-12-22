const format = require("./format");

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function easeOutQuint(t) {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 5);
}

function normalizeAngle(a) {
  const tau = Math.PI * 2;
  return ((a % tau) + tau) % tau;
}

/**
 * 小程序 Canvas 2D 上的头像绘制器：加载微信头像；未加载完成时先画首字占位。
 */
class CanvasAvatars {
  constructor(canvas) {
    this.canvas = canvas;
    this.images = {};
    this.failed = {};
    this.onImageLoad = null;
  }

  getImage(url) {
    if (!url || this.failed[url]) return null;
    const cached = this.images[url];
    if (!cached) {
      const img = this.canvas.createImage();
      const entry = { img, loaded: false };
      img.onload = () => {
        entry.loaded = true;
        if (this.onImageLoad) this.onImageLoad(url);
      };
      img.onerror = () => {
        this.failed[url] = true;
      };
      img.src = url;
      this.images[url] = entry;
      return null;
    }
    return cached.loaded ? cached.img : null;
  }

  draw(ctx, x, y, r, person, options) {
    const opts = options || {};
    const name = (person && (person.displayName || person.nickname)) || "来宾";
    const color = format.colorFor((person && (person.memberId || person.id)) || name);
    const ring = opts.ring === undefined ? "#FFFFFF" : opts.ring;
    const ringWidth = opts.ringWidth === undefined ? 3 : opts.ringWidth;
    const fontScale = opts.fontScale || 0.9;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color[0];
    ctx.fill();
    const url = (person && (person.avatarSrc || (person.avatarUrl ? format.assetUrl(person.avatarUrl) : ""))) || "";
    const img = this.getImage(url);
    if (img) {
      const iw = img.width || img.naturalWidth || 1;
      const ih = img.height || img.naturalHeight || 1;
      const side = Math.min(iw, ih);
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, x - r, y - r, r * 2, r * 2);
      ctx.restore();
    } else {
      ctx.fillStyle = color[1];
      ctx.font = `700 ${Math.round(r * fontScale)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(format.initialOf(name), x, y + r * 0.04);
    }
    if (ring && ringWidth > 0) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.lineWidth = ringWidth;
      ctx.strokeStyle = ring;
      ctx.stroke();
    }
    ctx.restore();
  }
}

module.exports = { roundRect, clamp, easeOutQuint, normalizeAngle, CanvasAvatars };
