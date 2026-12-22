const AVATAR_PALETTE = [
  ["#F6C8B7", "#5C2C20"],
  ["#F5D784", "#58400F"],
  ["#A9D8CC", "#1F4B42"],
  ["#CFC3EA", "#3E2D67"],
  ["#F3BE8F", "#5D341C"],
  ["#B7D9A8", "#2C4A23"],
  ["#F1B9C6", "#5D2636"],
  ["#B1D0EF", "#20405F"],
];

const colorCache = new Map();

export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function escAttr(value) {
  return esc(value).replaceAll("`", "&#096;");
}

export function charLength(value) {
  return Array.from(String(value ?? "")).length;
}

export function truncate(value, max = 8) {
  const chars = Array.from(String(value ?? ""));
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

export function initialOf(name) {
  const first = Array.from(String(name ?? "").trim())[0];
  return first || "?";
}

export function avatarColors(seed) {
  const key = String(seed ?? "x");
  if (colorCache.has(key)) return colorCache.get(key);
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  const value = AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
  colorCache.set(key, value);
  return value;
}

export function avatarHtml(obj, { size = "md", crown = false, extraClass = "", showName = false } = {}) {
  const name = obj?.displayName ?? obj?.nickname ?? "来宾";
  const [bg, fg] = avatarColors(obj?.id ?? obj?.memberId ?? obj?.userId ?? name);
  const url = obj?.avatarUrl || "";
  return `<span class="avatar avatar-${size} ${extraClass}" style="--av-bg:${bg};--av-fg:${fg}" aria-hidden="true">
    <span class="avatar-initial">${esc(initialOf(name))}</span>
    ${url ? `<img src="${escAttr(url)}" alt="" loading="lazy" onerror="this.remove()">` : ""}
    ${crown ? '<span class="avatar-crown">♛</span>' : ""}
  </span>${showName ? `<span class="avatar-name">${esc(truncate(name, 8))}</span>` : ""}`;
}

export function resolveAssetUrl(url) {
  if (!url) return "";
  return url;
}

export function ruleLabel(rule) {
  return (
    {
      once_per_event: "全场每人限中一次",
      once_per_prize: "同一奖品每人限一次",
      none: "不限中奖次数",
    }[rule] || "全场每人限中一次"
  );
}

export function gameLabel(type) {
  return type === "tree" ? "松树登顶" : "骏马赛跑";
}

export function gameEmoji(type) {
  return type === "tree" ? "🌲" : "🐎";
}

export function fmtClock(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtDateTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function toast(message, kind = "info", duration = 3200) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.setAttribute("role", kind === "error" ? "alert" : "status");
  el.innerHTML = `<span class="toast-icon">${kind === "ok" ? "✓" : kind === "error" ? "!" : "✦"}</span><span class="toast-text">${esc(message)}</span>`;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 260);
  }, duration);
}

export function modal({ title, bodyHtml = "", actions = [], width = 520, dismissValue = null, dismissible = true, onOpen = null }) {
  const root = document.getElementById("modal-root");
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.innerHTML = `<section class="modal-card" role="dialog" aria-modal="true" aria-label="${escAttr(title)}" style="max-width:${Number(width)}px">
      <header class="modal-head">
        <h2>${esc(title)}</h2>
        ${dismissible ? '<button class="icon-btn modal-x" type="button" aria-label="关闭">✕</button>' : ""}
      </header>
      <div class="modal-body">${bodyHtml}</div>
      <footer class="modal-actions"></footer>
    </section>`;
    const card = backdrop.querySelector(".modal-card");
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      document.removeEventListener("keydown", onKey);
      backdrop.classList.remove("show");
      setTimeout(() => backdrop.remove(), 180);
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === "Escape" && dismissible) finish(dismissValue);
    };
    document.addEventListener("keydown", onKey);
    if (dismissible) {
      backdrop.addEventListener("mousedown", (event) => {
        if (event.target === backdrop) finish(dismissValue);
      });
      const x = backdrop.querySelector(".modal-x");
      if (x) x.addEventListener("click", () => finish(dismissValue));
    }
    const footer = backdrop.querySelector(".modal-actions");
    for (const action of actions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `btn ${action.kind === "primary" ? "btn-primary" : action.kind === "danger" ? "btn-danger" : action.kind === "gold" ? "btn-gold" : "btn-ghost"}`;
      btn.textContent = action.label;
      btn.addEventListener("click", async () => {
        if (btn.disabled) return;
        if (action.onClick) {
          btn.disabled = true;
          try {
            await action.onClick({ card, done: finish, button: btn });
          } finally {
            btn.disabled = false;
          }
        } else {
          finish(action.value);
        }
      });
      footer.appendChild(btn);
    }
    root.appendChild(backdrop);
    requestAnimationFrame(() => backdrop.classList.add("show"));
    if (onOpen) onOpen({ card, done: finish });
  });
}

export async function confirmModal({ title, message, confirmLabel = "确认", cancelLabel = "再想想", danger = false, width = 460 }) {
  const result = await modal({
    title,
    width,
    bodyHtml: `<p class="modal-text">${message}</p>`,
    actions: [
      { label: cancelLabel, value: false },
      { label: confirmLabel, value: true, kind: danger ? "danger" : "primary" },
    ],
  });
  return result === true;
}

export async function promptModal({ title, intro = "", placeholder = "", confirmLabel = "确认", danger = false, maxLength = 120, fieldLabel = "原因" }) {
  return modal({
    title,
    width: 480,
    bodyHtml: `${intro ? `<p class="modal-text">${intro}</p>` : ""}
      <label class="field"><span>${esc(fieldLabel)}</span>
      <input class="input prompt-input" type="text" maxlength="${Number(maxLength)}" placeholder="${escAttr(placeholder)}" autocomplete="off"></label>
      <p class="field-error" data-role="error" hidden>请填写内容后再确认</p>`,
    actions: [
      { label: "取消", value: null },
      {
        label: confirmLabel,
        kind: danger ? "danger" : "primary",
        onClick: ({ card, done }) => {
          const input = card.querySelector(".prompt-input");
          const value = input.value.trim();
          if (!value) {
            const error = card.querySelector('[data-role="error"]');
            error.hidden = false;
            input.focus();
            return;
          }
          done(value);
        },
      },
    ],
    onOpen: ({ card }) => setTimeout(() => card.querySelector(".prompt-input")?.focus(), 60),
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function fileToAvatarDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error("没有选择图片"));
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return reject(new Error("仅支持 PNG、JPG、WEBP 图片"));
    if (file.size > 10 * 1024 * 1024) return reject(new Error("图片请不要超过 10MB"));
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const size = 256;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#FAF6EA";
        ctx.fillRect(0, 0, size, size);
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        const sx = (img.naturalWidth - side) / 2;
        const sy = (img.naturalHeight - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.88));
      } catch (err) {
        reject(new Error("图片处理失败，请换一张试试"));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("图片读取失败，请换一张试试"));
    };
    img.src = objectUrl;
  });
}

export function createAvatarDrawer() {
  const cache = new Map();
  function getImage(url) {
    if (!url) return null;
    if (!cache.has(url)) {
      const img = new Image();
      img.decoding = "async";
      img.src = url;
      cache.set(url, img);
    }
    const img = cache.get(url);
    return img.complete && img.naturalWidth > 0 ? img : null;
  }
  function draw(ctx, x, y, r, person, { ring = "#FFFFFF", ringWidth = 3, fontScale = 0.9 } = {}) {
    const name = person?.displayName ?? "来宾";
    const [bg, fg] = avatarColors(person?.id ?? person?.memberId ?? name);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    const img = getImage(person?.avatarUrl || "");
    if (img) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip();
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const sx = (img.naturalWidth - side) / 2;
      const sy = (img.naturalHeight - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, x - r, y - r, r * 2, r * 2);
      ctx.restore();
    } else {
      ctx.fillStyle = fg;
      ctx.font = `700 ${Math.round(r * fontScale)}px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(initialOf(name), x, y + r * 0.04);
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
  return { draw, getImage };
}

export function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function confettiHtml(count = 24) {
  const colors = ["#E8B85C", "#EC6F55", "#35A286", "#F8E6BD", "#CFC3EA"];
  let html = '<div class="confetti" aria-hidden="true">';
  for (let i = 0; i < count; i += 1) {
    const left = Math.round(Math.random() * 100);
    const delay = (Math.random() * 0.8).toFixed(2);
    const dur = (1.8 + Math.random() * 1.7).toFixed(2);
    const rot = Math.round(Math.random() * 360);
    const color = colors[i % colors.length];
    html += `<i style="left:${left}%;animation-delay:${delay}s;animation-duration:${dur}s;background:${color};transform:rotate(${rot}deg)"></i>`;
  }
  return `${html}</div>`;
}
