const kit = require("./canvas-kit");

const W = 800;
const H = 820;
const TAU = Math.PI * 2;
const HORSE_BODIES = ["#B88045", "#7A5239", "#D39B4C", "#657B6D", "#C78142", "#8B5E3C", "#A8783D", "#5F7566"];
const HORSE_MANES = ["#5C3A22", "#3F2C20", "#6A4A26", "#31453D", "#6A3C22", "#493021", "#4F3522", "#283D35"];

function drawCrown(ctx, x, y, s) {
  ctx.save();
  ctx.fillStyle = "#E8B85C";
  ctx.strokeStyle = "#B9832B";
  ctx.lineWidth = Math.max(2, s * 0.08);
  ctx.beginPath();
  ctx.moveTo(x - s, y + s * 0.55);
  ctx.lineTo(x - s * 1.05, y - s * 0.35);
  ctx.lineTo(x - s * 0.35, y + s * 0.08);
  ctx.lineTo(x, y - s * 0.65);
  ctx.lineTo(x + s * 0.35, y + s * 0.08);
  ctx.lineTo(x + s * 1.05, y - s * 0.35);
  ctx.lineTo(x + s, y + s * 0.55);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * 赛马 / 爬松树 Canvas 2D 渲染器。逻辑坐标 800×820，按 dpr 缩放。
 * game 为 /api/games/:id 或 activeStage.game 的快照；tick 通过 updateProgress 更新。
 */
class RaceArt {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.avatar = new kit.CanvasAvatars(canvas);
    this.type = "horse";
    this.participants = [];
    this.targetProgress = 100;
    this.targets = {};
    this.shown = {};
    this.bg = null;
    this.bgKey = "";
    this.raf = 0;
    this.running = false;
    this.lastTime = 0;
    this.avatar.onImageLoad = () => {
      if (!this.running) this.drawStatic();
    };
  }

  resize(dpr) {
    this.canvas.width = W * dpr;
    this.canvas.height = H * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  stop() {
    if (this.raf) {
      try {
        this.canvas.cancelAnimationFrame(this.raf);
      } catch (e) {
        // ignore
      }
    }
    this.raf = 0;
    this.running = false;
  }

  setGame(game, reset) {
    if (!game) return;
    this.type = game.type === "tree" ? "tree" : "horse";
    this.targetProgress = Number(game.targetProgress) || 100;
    this.participants = (game.participants || []).slice().sort((a, b) => a.slotNo - b.slotNo);
    if (reset !== false) {
      this.targets = {};
      this.shown = {};
      for (const p of this.participants) {
        this.targets[p.memberId] = { progress: Number(p.progress) || 0, finishMs: p.finishMs === undefined ? null : p.finishMs };
        this.shown[p.memberId] = Number(p.progress) || 0;
      }
    }
    this.ensureBackground();
    if (!this.running) this.drawStatic();
  }

  updateProgress(players) {
    if (!players) return;
    for (const p of players) {
      const item = this.targets[p.memberId] || { progress: 0, finishMs: null };
      item.progress = Number(p.progress) || 0;
      if (p.finishMs !== undefined) item.finishMs = p.finishMs;
      this.targets[p.memberId] = item;
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = Date.now();
    const loop = () => {
      if (!this.running) return;
      const now = Date.now();
      const dt = Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000));
      this.lastTime = now;
      const k = Math.min(1, dt * 13);
      for (const p of this.participants) {
        const target = this.targets[p.memberId] || { progress: 0 };
        const current = this.shown[p.memberId] || 0;
        this.shown[p.memberId] = target.progress <= current ? target.progress : current + (target.progress - current) * k;
      }
      this.draw(now / 1000, false);
      this.raf = this.canvas.requestAnimationFrame(loop);
    };
    this.raf = this.canvas.requestAnimationFrame(loop);
  }

  drawStatic() {
    this.draw(Date.now() / 1000, true);
  }

  ensureBackground() {
    const n = Math.max(2, this.participants.length);
    const key = `${this.type}:${n}`;
    if (this.bg && this.bgKey === key) return;
    this.bgKey = key;
    // 小程序 Canvas 2D 支持 Canvas 实例创建离屏画布；不支持时退回每帧直接绘制静态背景。
    try {
      const off = wx.createOffscreenCanvas({ type: "2d", width: W, height: H });
      const ctx = off.getContext("2d");
      if (this.type === "tree") this._paintTreeBg(ctx);
      else this._paintHorseBg(ctx, n);
      this.bg = off;
    } catch (e) {
      this.bg = null;
    }
  }

  _paintHorseBg(ctx, n) {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#FBF3E1");
    sky.addColorStop(0.62, "#E7F1E1");
    sky.addColorStop(1, "#D4EADD");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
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
    kit.roundRect(ctx, 26, 30, W - 52, H - 60, 34);
    ctx.fillStyle = "rgba(255,255,255,0.84)";
    ctx.fill();
    ctx.strokeStyle = "rgba(183,218,203,0.8)";
    ctx.lineWidth = 3;
    kit.roundRect(ctx, 26, 30, W - 52, H - 60, 34);
    ctx.stroke();
    const gap = 8;
    const avail = H - 60 - 68;
    const laneH = Math.min(100, (avail - gap * (n - 1)) / n);
    const totalH = laneH * n + gap * (n - 1);
    const top = 30 + 40 + (avail - totalH) / 2;
    for (let i = 0; i < n; i += 1) {
      const y = top + i * (laneH + gap);
      kit.roundRect(ctx, 50, y, W - 100, laneH, 20);
      ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.92)" : "rgba(241,248,239,0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(183,218,203,0.45)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(102,117,111,0.85)";
    ctx.font = "600 19px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("起点", 54, 56);
    ctx.textAlign = "right";
    ctx.fillText("终点", W - 100, 56);
  }

  _paintTreeBg(ctx) {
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
    const stars = [[70, 86, 3], [160, 153, 2], [255, 66, 2], [645, 95, 3], [730, 175, 2], [702, 300, 2], [110, 260, 2], [92, 450, 2], [720, 470, 2], [580, 52, 2]];
    for (const s of stars) {
      ctx.beginPath();
      ctx.arc(s[0], s[1], s[2], 0, TAU);
      ctx.fillStyle = "rgba(248,230,189,0.46)";
      ctx.fill();
    }
    ctx.fillStyle = "#795537";
    kit.roundRect(ctx, 380, 430, 40, 330, 16);
    ctx.fill();
    const tiers = [
      [420, 735, 335, "#165646"],
      [380, 650, 280, "#1C6753"],
      [330, 565, 225, "#25795F"],
      [280, 480, 172, "#338F71"],
      [225, 402, 122, "#51AE8B"],
      [160, 350, 98, "#78C6A1"]
    ];
    for (const t of tiers) {
      ctx.beginPath();
      ctx.moveTo(400, t[0]);
      ctx.lineTo(400 - t[2], t[1]);
      ctx.quadraticCurveTo(400, t[1] + 14, 400 + t[2], t[1]);
      ctx.closePath();
      ctx.fillStyle = t[3];
      ctx.fill();
    }
    ctx.save();
    ctx.shadowColor = "rgba(232,184,92,0.65)";
    ctx.shadowBlur = 30;
    ctx.fillStyle = "#E8B85C";
    ctx.beginPath();
    ctx.ellipse(400, 136, 27, 34, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = "#B9832B";
    kit.roundRect(ctx, 371, 94, 58, 28, 12);
    ctx.fill();
    ctx.fillStyle = "rgba(248,230,189,0.93)";
    ctx.font = "700 22px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("松果终点", 442, 132);
  }

  _drawHorse(ctx, x, cy, body, mane, person, scale) {
    const s = scale || 1.12;
    ctx.save();
    ctx.translate(x, cy);
    ctx.scale(s, s);
    ctx.strokeStyle = mane;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(12, 1);
    ctx.quadraticCurveTo(-4, -8, -2, 8);
    ctx.quadraticCurveTo(0, 16, 8, 13);
    ctx.stroke();
    const legs = [[22, 8, 10, 26, 17, 28], [31, 9, 34, 28], [47, 8, 54, 25, 61, 25], [54, 7, 67, 22, 74, 22]];
    for (const leg of legs) {
      ctx.beginPath();
      ctx.moveTo(leg[0], leg[1]);
      ctx.lineTo(leg[2], leg[3]);
      if (leg.length > 4) ctx.lineTo(leg[4], leg[5]);
      ctx.stroke();
    }
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.ellipse(36, 2, 27, 12, 0, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(46, -3);
    ctx.lineTo(63, -26);
    ctx.lineTo(81, -29);
    ctx.lineTo(64, 6);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = mane;
    ctx.beginPath();
    ctx.moveTo(58, -5);
    ctx.lineTo(65, -25);
    ctx.lineTo(77, -30);
    ctx.lineTo(71, -20);
    ctx.lineTo(63, -1);
    ctx.closePath();
    ctx.fill();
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
    this.avatar.draw(ctx, 32, -22, 15, person, { ring: "#FFFFFF", ringWidth: 3 });
    ctx.restore();
  }

  draw(timeSec, snap) {
    const ctx = this.ctx;
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    if (this.bg) {
      // 已有离屏静态背景，直接复制动态内容。
      ctx.drawImage(this.bg, 0, 0, W, H);
      this._drawDynamic(ctx, timeSec, snap);
    } else {
      if (this.type === "tree") this._paintTreeBg(ctx);
      else this._paintHorseBg(ctx, Math.max(2, this.participants.length));
      this._drawDynamic(ctx, timeSec, snap);
    }
    ctx.restore();
  }

  _drawDynamic(ctx, timeSec, snap) {
    const n = this.participants.length;
    if (!n) return;
    if (this.type === "tree") this._drawClimbers(ctx, timeSec, snap);
    else this._drawHorses(ctx, timeSec, snap);
  }

  _drawHorses(ctx, timeSec, snap) {
    const n = this.participants.length;
    const gap = 8;
    const avail = H - 60 - 68;
    const laneH = Math.min(100, (avail - gap * Math.max(1, n - 1)) / n);
    const totalH = laneH * n + gap * Math.max(0, n - 1);
    const top = 30 + 40 + (avail - totalH) / 2;
    const finishX = W - 70;
    for (let row = 0; row * 15 < H - 110; row += 1) {
      ctx.fillStyle = row % 2 === 0 ? "#0C3B30" : "#FFFFFF";
      ctx.fillRect(finishX, 72 + row * 15, 16, 15);
    }
    ctx.fillStyle = "rgba(9,45,37,0.25)";
    ctx.fillRect(finishX - 2, 68, 2, H - 98);
    for (let i = 0; i < n; i += 1) {
      const p = this.participants[i];
      const y = top + i * (laneH + gap);
      const cy = y + laneH / 2 + 2;
      const shown = kit.clamp(this.shown[p.memberId] || 0, 0, this.targetProgress);
      const prog = shown / this.targetProgress;
      ctx.fillStyle = "rgba(102,117,111,0.62)";
      ctx.font = "700 16px sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), 66, y + 22);
      const maxTravel = finishX - 64 - 102;
      const x = 64 + prog * maxTravel;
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
      this._drawHorse(ctx, x, cy + 5, HORSE_BODIES[i % HORSE_BODIES.length], HORSE_MANES[i % HORSE_MANES.length], p, n >= 7 ? 1.05 : 1.16);
    }
    if (!snap) {
      for (let i = 0; i < 8; i += 1) {
        const p = this.participants[i % n];
        const prog = kit.clamp((this.shown[p.memberId] || 0) / this.targetProgress, 0, 1);
        if (prog > 0.05) {
          ctx.fillStyle = `rgba(232,184,92,${0.10 + 0.04 * Math.sin(timeSec * 2 + i)})`;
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
    const list = this.participants.map((p) => ({ p, prog: kit.clamp((this.shown[p.memberId] || 0) / this.targetProgress, 0, 1) }));
    let leader = list[0];
    for (const item of list) {
      if (item.prog > leader.prog || (item.prog === leader.prog && item.p.slotNo < leader.p.slotNo)) leader = item;
    }
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      const tx = n === 1 ? 0 : (i - (n - 1) / 2) / ((n - 1) / 2);
      const x = 400 + tx * (maxSpread / 2);
      const y = 690 - item.prog * 530;
      const r = n >= 7 ? 25 : 30;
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
      const isLeader = item.p.memberId === leader.p.memberId;
      if (isLeader) {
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
      this.avatar.draw(ctx, x, y, r, item.p, { ring: "#FFFFFF", ringWidth: 4, fontScale: 0.92 });
      if (isLeader) drawCrown(ctx, x, y - r - 22, 18);
    }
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

module.exports = { RaceArt };
