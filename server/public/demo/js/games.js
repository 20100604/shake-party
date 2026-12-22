import { createAvatarDrawer, roundRect, truncate } from "./ui.js";

const W = 800;
const H = 820;
const TAU = Math.PI * 2;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

const HORSE_BODIES = ["#B88045", "#7A5239", "#D39B4C", "#657B6D", "#C78142", "#8B5E3C", "#A8783D", "#5F7566"];
const HORSE_MANES = ["#5C3A22", "#3F2C20", "#6A4A26", "#31453D", "#6A3C22", "#493021", "#4F3522", "#283D35"];

function drawHorse(ctx, x, cy, body, mane, person, avatar, scale = 1.12) {
  ctx.save();
  ctx.translate(x, cy);
  ctx.scale(scale, scale);
  // tail
  ctx.strokeStyle = mane;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(12, 1);
  ctx.quadraticCurveTo(-4, -8, -2, 8);
  ctx.quadraticCurveTo(0, 16, 8, 13);
  ctx.stroke();
  // legs
  ctx.lineWidth = 6;
  for (const leg of [
    [22, 8, 10, 26, 17, 28],
    [31, 9, 34, 28],
    [47, 8, 54, 25, 61, 25],
    [54, 7, 67, 22, 74, 22],
  ]) {
    ctx.beginPath();
    ctx.moveTo(leg[0], leg[1]);
    ctx.lineTo(leg[2], leg[3]);
    if (leg.length > 4) ctx.lineTo(leg[4], leg[5]);
    ctx.stroke();
  }
  // body
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.ellipse(36, 2, 27, 12, 0, 0, TAU);
  ctx.fill();
  // neck
  ctx.beginPath();
  ctx.moveTo(46, -3);
  ctx.lineTo(63, -26);
  ctx.lineTo(81, -29);
  ctx.lineTo(64, 6);
  ctx.closePath();
  ctx.fill();
  // mane
  ctx.fillStyle = mane;
  ctx.beginPath();
  ctx.moveTo(58, -5);
  ctx.lineTo(65, -25);
  ctx.lineTo(77, -30);
  ctx.lineTo(71, -20);
  ctx.lineTo(63, -1);
  ctx.closePath();
  ctx.fill();
  // ear, head, muzzle
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(76, -27);
  ctx.lineTo(79, -39);
  ctx.lineTo(86, -27);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(81, -20, 14, 12, -0.15, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(91, -14, 10, 7, 0.1, 0, TAU);
  ctx.fill();
  ctx.fillStyle = "#092D25";
  ctx.beginPath();
  ctx.arc(84, -23, 2.2, 0, TAU);
  ctx.fill();
  // jockey avatar
  avatar.draw(ctx, 32, -22, 15, person, { ring: "#FFFFFF", ringWidth: 3 });
  ctx.restore();
}

export class RaceRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = canvas.getContext("2d");
    this.avatar = createAvatarDrawer();
    this.type = "horse";
    this.participants = [];
    this.targetProgress = 100;
    this.targets = new Map();
    this.shown = new Map();
    this.bg = null;
    this.bgKey = "";
    this.raf = 0;
    this.lastTime = 0;
    this.running = false;
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.running = false;
  }

  setGame(game, { reset = true } = {}) {
    this.type = game.type === "tree" ? "tree" : "horse";
    this.targetProgress = Number(game.targetProgress) || 100;
    this.participants = [...(game.participants || [])].sort((a, b) => a.slotNo - b.slotNo);
    if (reset) {
      this.targets.clear();
      this.shown.clear();
      for (const p of this.participants) {
        this.targets.set(p.memberId, { progress: Number(p.progress) || 0, finishMs: p.finishMs ?? null });
        this.shown.set(p.memberId, Number(p.progress) || 0);
      }
    }
    this._ensureBackground();
    if (!this.running) this.drawStatic();
  }

  updateProgress(players) {
    if (!Array.isArray(players)) return;
    for (const p of players) {
      if (!this.targets.has(p.memberId)) this.targets.set(p.memberId, { progress: 0, finishMs: null });
      const item = this.targets.get(p.memberId);
      item.progress = Number(p.progress) || 0;
      item.finishMs = p.finishMs ?? item.finishMs ?? null;
    }
  }

  snapToTargets(game) {
    if (game?.participants) {
      const byId = new Map(game.participants.map((p) => [p.memberId, p]));
      for (const p of this.participants) {
        const src = byId.get(p.memberId);
        if (!src) continue;
        const target = { progress: Number(src.progress) || 0, finishMs: src.finishMs ?? null };
        this.targets.set(p.memberId, target);
        this.shown.set(p.memberId, target.progress);
      }
    } else {
      for (const p of this.participants) {
        const target = this.targets.get(p.memberId) || { progress: 0, finishMs: null };
        this.shown.set(p.memberId, target.progress);
      }
    }
    if (!this.running) this.drawStatic();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      const dt = Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000));
      this.lastTime = now;
      const k = Math.min(1, dt * 13);
      for (const p of this.participants) {
        const target = this.targets.get(p.memberId) || { progress: 0 };
        const current = this.shown.get(p.memberId) ?? 0;
        const next = target.progress <= current ? target.progress : current + (target.progress - current) * k;
        this.shown.set(p.memberId, next);
      }
      this.draw(now / 1000);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  drawStatic() {
    this.draw(performance.now() / 1000, true);
  }

  _ensureBackground() {
    const n = Math.max(2, this.participants.length);
    const key = `${this.type}:${n}`;
    if (this.bgKey === key && this.bg) return;
    this.bgKey = key;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d");
    if (this.type === "tree") this._paintTreeBackground(ctx);
    else this._paintHorseBackground(ctx, n);
    this.bg = c;
  }

  _paintHorseBackground(ctx, n) {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#FBF3E1");
    sky.addColorStop(0.62, "#E7F1E1");
    sky.addColorStop(1, "#D4EADD");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    // warm sun and distant hills
    ctx.fillStyle = "rgba(232,184,92,0.22)";
    ctx.beginPath();
    ctx.arc(680, 120, 150, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "rgba(53,162,134,0.12)";
    ctx.beginPath();
    ctx.ellipse(150, 850, 380, 180, 0, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(640, 880, 430, 200, 0, 0, TAU);
    ctx.fill();
    // track card
    ctx.save();
    ctx.shadowColor = "rgba(9,45,37,0.16)";
    ctx.shadowBlur = 26;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, 26, 30, W - 52, H - 60, 34);
    ctx.fillStyle = "rgba(255,255,255,0.82)";
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = "rgba(183,218,203,0.8)";
    ctx.lineWidth = 3;
    roundRect(ctx, 26, 30, W - 52, H - 60, 34);
    ctx.stroke();
    const gap = 8;
    const avail = H - 60 - 68;
    const laneH = Math.min(100, (avail - gap * (n - 1)) / n);
    const totalH = laneH * n + gap * (n - 1);
    const top = 30 + 40 + (avail - totalH) / 2;
    for (let i = 0; i < n; i += 1) {
      const y = top + i * (laneH + gap);
      roundRect(ctx, 50, y, W - 100, laneH, 20);
      ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.92)" : "rgba(241,248,239,0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(183,218,203,0.45)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    // start / finish labels
    ctx.fillStyle = "rgba(102,117,111,0.85)";
    ctx.font = '600 19px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = "left";
    ctx.fillText("起点", 54, 56);
    ctx.textAlign = "right";
    ctx.fillText("终点", W - 100, 56);
  }

  _paintTreeBackground(ctx) {
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#071F1C");
    bg.addColorStop(0.55, "#0D3A30");
    bg.addColorStop(1, "#1B5746");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(400, 190, 10, 400, 190, 440);
    glow.addColorStop(0, "rgba(232,184,92,0.24)");
    glow.addColorStop(0.45, "rgba(232,184,92,0.06)");
    glow.addColorStop(1, "rgba(232,184,92,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    // stars
    const stars = [[70, 86, 3], [160, 153, 2], [255, 66, 2], [645, 95, 3], [730, 175, 2], [702, 300, 2], [110, 260, 2], [92, 450, 2], [720, 470, 2], [580, 52, 2], [330, 100, 1], [495, 120, 2]];
    for (const [x, y, r] of stars) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fillStyle = `rgba(248,230,189,${0.35 + (r % 3) * 0.18})`;
      ctx.fill();
    }
    // pine tree
    ctx.fillStyle = "#795537";
    roundRect(ctx, 380, 430, 40, 330, 16);
    ctx.fill();
    ctx.fillStyle = "rgba(94,63,39,0.55)";
    ctx.fillRect(407, 490, 5, 245);
    const tiers = [
      { apexY: 420, baseY: 735, halfW: 335, fill: "#165646" },
      { apexY: 380, baseY: 650, halfW: 280, fill: "#1C6753" },
      { apexY: 330, baseY: 565, halfW: 225, fill: "#25795F" },
      { apexY: 280, baseY: 480, halfW: 172, fill: "#338F71" },
      { apexY: 225, baseY: 402, halfW: 122, fill: "#51AE8B" },
      { apexY: 160, baseY: 350, halfW: 98, fill: "#78C6A1" },
    ];
    for (const t of tiers) {
      ctx.beginPath();
      ctx.moveTo(400, t.apexY);
      ctx.lineTo(400 - t.halfW, t.baseY);
      ctx.quadraticCurveTo(400, t.baseY + 14, 400 + t.halfW, t.baseY);
      ctx.closePath();
      ctx.fillStyle = t.fill;
      ctx.fill();
    }
    // branch highlights
    ctx.strokeStyle = "rgba(162,217,191,0.22)";
    ctx.lineWidth = 4;
    for (const [x1, y1, x2, y2] of [[290, 610, 196, 668], [510, 610, 604, 668], [300, 510, 230, 550], [500, 510, 570, 550], [322, 410, 270, 438], [478, 410, 530, 438]]) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    // pine cone at the summit
    ctx.save();
    ctx.shadowColor = "rgba(232,184,92,0.65)";
    ctx.shadowBlur = 30;
    ctx.fillStyle = "#E8B85C";
    ctx.beginPath();
    ctx.ellipse(400, 136, 27, 34, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = "#B9832B";
    roundRect(ctx, 371, 94, 58, 28, 12);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.beginPath();
    ctx.ellipse(391, 143, 6, 10, -0.3, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "rgba(248,230,189,0.93)";
    ctx.font = '700 22px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = "left";
    ctx.fillText("松果终点", 442, 132);
    ctx.strokeStyle = "rgba(248,230,189,0.6)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(428, 126);
    ctx.lineTo(438, 126);
    ctx.stroke();
  }

  draw(timeSec = 0, snap = false) {
    const ctx = this.ctx;
    if (!this.bg) this._ensureBackground();
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.bg, 0, 0);
    const n = this.participants.length;
    if (n === 0) return;
    if (this.type === "horse") this._drawHorses(ctx, timeSec, snap);
    else this._drawClimbers(ctx, timeSec, snap);
  }

  _drawHorses(ctx, timeSec, snap) {
    const n = this.participants.length;
    const gap = 8;
    const avail = H - 60 - 68;
    const laneH = Math.min(100, (avail - gap * Math.max(1, n - 1)) / n);
    const totalH = laneH * n + gap * Math.max(0, n - 1);
    const top = 30 + 40 + (avail - totalH) / 2;
    // finish stripe
    const finishX = W - 70;
    for (let row = 0; row * 15 < H - 110; row += 1) {
      const y = 72 + row * 15;
      ctx.fillStyle = row % 2 === 0 ? "#0C3B30" : "#FFFFFF";
      ctx.fillRect(finishX, y, 16, 15);
    }
    ctx.fillStyle = "rgba(9,45,37,0.25)";
    ctx.fillRect(finishX - 2, 68, 2, H - 98);
    for (let i = 0; i < n; i += 1) {
      const p = this.participants[i];
      const y = top + i * (laneH + gap);
      const cy = y + laneH / 2 + 2;
      const shown = clamp(this.shown.get(p.memberId) ?? 0, 0, this.targetProgress);
      const prog = shown / this.targetProgress;
      ctx.fillStyle = "rgba(102,117,111,0.62)";
      ctx.font = '700 16px "Noto Sans SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), 66, y + 22);
      const maxHorseTravel = finishX - 64 - 102;
      const x = 64 + prog * maxHorseTravel;
      if (prog > 0.45) {
        ctx.strokeStyle = "rgba(185,131,43,0.35)";
        ctx.lineWidth = 4;
        ctx.lineCap = "round";
        for (const off of [-28, -15]) {
          ctx.beginPath();
          ctx.moveTo(x + off, cy - 15);
          ctx.lineTo(x + off + 10, cy - 15);
          ctx.stroke();
        }
      }
      drawHorse(ctx, x, cy + 5, HORSE_BODIES[i % HORSE_BODIES.length], HORSE_MANES[i % HORSE_MANES.length], p, this.avatar, n >= 7 ? 1.05 : 1.16);
    }
    // subtle floating dust when running
    if (!snap) {
      for (let i = 0; i < 8; i += 1) {
        const p = this.participants[i % n];
        const prog = clamp((this.shown.get(p.memberId) ?? 0) / this.targetProgress, 0, 1);
        if (prog > 0.05) {
          const alpha = 0.10 + 0.04 * Math.sin(timeSec * 2 + i);
          ctx.fillStyle = `rgba(232,184,92,${alpha})`;
          ctx.beginPath();
          ctx.arc(130 + ((i * 89 + timeSec * 35) % 580), 54 + ((i * 113) % (H - 110)), 4, 0, TAU);
          ctx.fill();
        }
      }
    }
  }

  _drawClimbers(ctx, timeSec, snap) {
    const n = this.participants.length;
    const maxSpread = Math.min(290, Math.max(110, n * 34));
    const sorted = [...this.participants].map((p) => ({
      p,
      prog: clamp((this.shown.get(p.memberId) ?? 0) / this.targetProgress, 0, 1),
    }));
    const leaderId =
      sorted.length > 0
        ? [...sorted].sort((a, b) => b.prog - a.prog || a.p.slotNo - b.p.slotNo)[0].p.memberId
        : null;
    for (let i = 0; i < sorted.length; i += 1) {
      const { p, prog } = sorted[i];
      const tx = n === 1 ? 0 : (i - (n - 1) / 2) / ((n - 1) / 2);
      const x = 400 + tx * (maxSpread / 2);
      const y = 690 - prog * 530;
      const r = n >= 7 ? 25 : 30;
      // A small climbing trail behind each avatar.
      const trail = ctx.createLinearGradient(x, y + 20, x, y + 96);
      trail.addColorStop(0, "rgba(248,230,189,0.35)");
      trail.addColorStop(1, "rgba(248,230,189,0)");
      ctx.strokeStyle = trail;
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x, y + r + 4);
      ctx.lineTo(x, y + r + 62);
      ctx.stroke();
      if (p.memberId === leaderId) {
        ctx.save();
        ctx.shadowColor = "rgba(232,184,92,0.75)";
        ctx.shadowBlur = 20;
        ctx.beginPath();
        ctx.arc(x, y, r + 6, 0, TAU);
        ctx.lineWidth = 4;
        ctx.strokeStyle = "#E8B85C";
        ctx.stroke();
        ctx.restore();
      }
      this.avatar.draw(ctx, x, y, r, p, { ring: "#FFFFFF", ringWidth: 4, fontScale: 0.92 });
      if (p.memberId === leaderId) {
        ctx.save();
        ctx.font = '700 28px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        ctx.textAlign = "center";
        ctx.fillText("👑", x, y - r - 14);
        ctx.restore();
      }
    }
    // fireflies drifting in the forest
    if (!snap) {
      for (let i = 0; i < 10; i += 1) {
        const fx = 60 + ((i * 131 + timeSec * 16) % 690);
        const fy = 200 + ((i * 79 + Math.sin(timeSec + i) * 40 + 330) % 520);
        ctx.fillStyle = `rgba(248,230,189,${0.18 + 0.12 * Math.sin(timeSec * 2 + i)})`;
        ctx.beginPath();
        ctx.arc(fx, fy, 3.2, 0, TAU);
        ctx.fill();
      }
    }
  }
}
