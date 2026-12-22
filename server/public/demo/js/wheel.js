import { createAvatarDrawer, roundRect, truncate } from "./ui.js";

const TAU = Math.PI * 2;
const W = 800;
const H = 840;
const CX = W / 2;
const CY = 430;
const OUTER_R = 350;
const SECTOR_R = 318;
const HUB_R = 92;
const POINTER_BASE_Y = 56;
const POINTER_TIP_Y = 124;

const SECTOR_COLORS = [
  ["#F4C96A", "#092D25"],
  ["#EC7057", "#FFFFFF"],
  ["#4DB398", "#FFFFFF"],
  ["#F9E8C5", "#092D25"],
  ["#E3A547", "#092D25"],
  ["#2E8E77", "#FFFFFF"],
  ["#F2B655", "#092D25"],
  ["#E66552", "#FFFFFF"],
];

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function easeOutQuint(t) {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 5);
}

function normalizeAngle(a) {
  return ((a % TAU) + TAU) % TAU;
}

function tangentRotation(mid) {
  let r = mid + Math.PI / 2;
  if (Math.cos(r) < -0.001) r += Math.PI;
  return r;
}

export class WheelRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = canvas.getContext("2d");
    this.avatar = createAvatarDrawer();
    this.raf = 0;
    this.active = null;
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.active = null;
  }

  _drawSectorShape(i, n, rotation, fill) {
    const ctx = this.ctx;
    const angle = TAU / n;
    const start = -Math.PI / 2 + rotation + i * angle;
    const end = start + angle;
    ctx.beginPath();
    ctx.moveTo(CX, CY);
    ctx.arc(CX, CY, SECTOR_R, start, end);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = "rgba(9,45,37,0.32)";
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  _drawRingAndHub(hubLabel, spinning = true) {
    const ctx = this.ctx;
    ctx.save();
    // Outer ring
    ctx.beginPath();
    ctx.arc(CX, CY, OUTER_R - 10, 0, TAU);
    ctx.lineWidth = 20;
    ctx.strokeStyle = "#E8B85C";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(CX, CY, SECTOR_R + 5, 0, TAU);
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.stroke();
    // Hub
    ctx.shadowColor = "rgba(0,0,0,0.28)";
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 8;
    ctx.beginPath();
    ctx.arc(CX, CY, HUB_R, 0, TAU);
    ctx.fillStyle = "#092D25";
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.lineWidth = 6;
    ctx.strokeStyle = "#E8B85C";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(CX, CY, HUB_R - 14, 0, TAU);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(232,184,92,0.38)";
    ctx.stroke();
    ctx.fillStyle = "#F8E6BD";
    ctx.font = '700 29px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(hubLabel, CX, CY - 6);
    for (let i = -1; i <= 1; i += 1) {
      ctx.beginPath();
      ctx.arc(CX + i * 20, CY + 31, 3.2, 0, TAU);
      ctx.fillStyle = i === 0 ? "#F8E6BD" : "rgba(248,230,189,0.5)";
      ctx.fill();
    }
    ctx.restore();
  }

  _drawPointer() {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(CX, POINTER_TIP_Y);
    ctx.lineTo(CX - 30, POINTER_BASE_Y);
    ctx.lineTo(CX + 30, POINTER_BASE_Y);
    ctx.closePath();
    ctx.fillStyle = "#FFF3D6";
    ctx.shadowColor = "rgba(0,0,0,0.25)";
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 6;
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#092D25";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(CX, POINTER_BASE_Y - 8, 13, 0, TAU);
    ctx.fillStyle = "#EC7057";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#FFF3D6";
    ctx.stroke();
    ctx.restore();
  }

  _drawShadow() {
    const ctx = this.ctx;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.24)";
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 18;
    ctx.beginPath();
    ctx.arc(CX, CY, OUTER_R, 0, TAU);
    ctx.fillStyle = "#0B342B";
    ctx.fill();
    ctx.restore();
  }

  drawStage(stage, rotation, hubLabel = "转动中") {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);
    this._drawShadow();
    const sectors = stage.sectors;
    const n = sectors.length;
    const angle = TAU / n;
    for (let i = 0; i < n; i += 1) {
      const [bg] = SECTOR_COLORS[i % SECTOR_COLORS.length];
      this._drawSectorShape(i, n, rotation, bg);
    }
    // A soft radial highlight on the upper part of the wheel.
    const shine = ctx.createRadialGradient(CX - 90, CY - 160, 10, CX, CY, 320);
    shine.addColorStop(0, "rgba(255,255,255,0.16)");
    shine.addColorStop(0.45, "rgba(255,255,255,0)");
    ctx.save();
    ctx.beginPath();
    ctx.arc(CX, CY, SECTOR_R, 0, TAU);
    ctx.clip();
    ctx.fillStyle = shine;
    ctx.fillRect(CX - SECTOR_R, CY - SECTOR_R, SECTOR_R * 2, SECTOR_R * 2);
    ctx.restore();

    const outerR = Math.min(HUB_R + 46, SECTOR_R * (n <= 4 ? 0.55 : n <= 8 ? 0.6 : 0.58));
    const nameR = Math.min(150, outerR - 44);
    const hubClearR = HUB_R + 24;
    const avatarR = clamp(SECTOR_R * 0.365, 30, 46);
    for (let i = 0; i < n; i += 1) {
      const mid = -Math.PI / 2 + rotation + (i + 0.5) * angle;
      const [, fg] = [SECTOR_COLORS[i % SECTOR_COLORS.length][0], (SECTOR_COLORS[i % SECTOR_COLORS.length][1] || "#092D25")];
      if (stage.kind === "group") {
        const g = sectors[i];
        const textAngle = tangentRotation(mid);
        const tx = CX + Math.cos(mid) * Math.max(hubClearR + 56, SECTOR_R * 0.48);
        const ty = CY + Math.sin(mid) * Math.max(hubClearR + 56, SECTOR_R * 0.48);
        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(textAngle);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = fg;
        ctx.font = `800 ${n <= 4 ? 36 : n <= 6 ? 32 : 27}px "Noto Sans SC", "Microsoft YaHei", sans-serif`;
        ctx.fillText(g.label || `第 ${i + 1} 组`, 0, -10);
        ctx.font = `600 ${n <= 4 ? 24 : 21}px "Noto Sans SC", "Microsoft YaHei", sans-serif`;
        ctx.fillStyle = fg === "#FFFFFF" ? "rgba(255,255,255,0.86)" : "rgba(9,45,37,0.72)";
        ctx.fillText(`${g.members.length} 人`, 0, 24);
        ctx.restore();
        continue;
      }
      const m = sectors[i];
      const ax = CX + Math.cos(mid) * Math.max(outerR + 42, 225);
      const ay = CY + Math.sin(mid) * Math.max(outerR + 42, 225);
      const r = n <= 4 ? 42 : n <= 8 ? 35 : 26;
      ctx.save();
      ctx.shadowColor = "rgba(9,45,37,0.2)";
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 4;
      this.avatar.draw(ctx, ax, ay, r, m, { ring: "#FFFDF5", ringWidth: 3, fontScale: 0.9 });
      ctx.restore();
      const name = truncate(m.displayName || "来宾", n <= 4 ? 6 : n <= 8 ? 5 : 4);
      const labelR = Math.max(hubClearR + 28, 146);
      const nx = CX + Math.cos(mid) * labelR;
      const ny = CY + Math.sin(mid) * labelR;
      ctx.save();
      ctx.translate(nx, ny);
      ctx.rotate(tangentRotation(mid));
      ctx.fillStyle = fg;
      ctx.font = `700 ${n <= 4 ? 30 : n <= 8 ? 25 : 20}px "Noto Sans SC", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(name, 0, 0);
      ctx.restore();
    }
    this._drawRingAndHub(hubLabel, true);
    if (hubLabel !== "幸运转盘") this._drawPointer();
  }

  drawIdle() {
    this.stop();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);
    this._drawShadow();
    const n = 8;
    for (let i = 0; i < n; i += 1) this._drawSectorShape(i, n, -Math.PI * 0.0625, SECTOR_COLORS[i % SECTOR_COLORS.length][0]);
    // Decorative sparkles in place of names.
    const glyphs = ["✦", "✧", "✦", "✧", "✦", "✧", "✦", "✧"];
    for (let i = 0; i < n; i += 1) {
      const mid = -Math.PI / 2 + (i + 0.5) * (TAU / n) - Math.PI * 0.0625;
      const ax = CX + Math.cos(mid) * 210;
      const ay = CY + Math.sin(mid) * 210;
      ctx.save();
      ctx.fillStyle = SECTOR_COLORS[i % SECTOR_COLORS.length][1];
      ctx.font = '700 44px "Noto Sans SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(glyphs[i], ax, ay);
      ctx.restore();
    }
    this._drawRingAndHub("幸运转盘", false);
  }

  _plan(draw) {
    const grouped = draw.groups.length > 1;
    const total = Math.max(600, (draw.settleDueAt || draw.startedAt + 7000) - draw.startedAt);
    const groupPart = grouped ? total * 0.42 : 0;
    const pausePart = grouped ? total * 0.08 : 0;
    const memberPart = total - groupPart - pausePart;
    const g1 = draw.groups.length;
    const angle1 = TAU / g1;
    const target1 = normalizeAngle(-(draw.winningGroupIndex + 0.5) * angle1);
    const final1 = Math.ceil(6) * TAU + target1;
    const groupStage = {
      kind: "group",
      sectors: draw.groups.map((g, i) => ({ label: g.label || `第 ${i + 1} 组`, members: g.members })),
    };
    const finalGroup = draw.groups[draw.winningGroupIndex] || draw.groups[0];
    const members = finalGroup.members;
    const n2 = members.length;
    const angle2 = TAU / n2;
    const target2 = normalizeAngle(-(draw.winnerIndexInGroup + 0.5) * angle2);
    const delta2 = normalizeAngle(target2 - normalizeAngle(final1));
    const final2 = final1 + 5 * TAU + delta2;
    const memberStage = { kind: "members", sectors: members };
    return { grouped, total, groupPart, pausePart, memberPart, groupStage, memberStage, final1, final2, angle1, angle2, spins1: 6, spins2: 5, target2, target1 };
  }

  animate(draw, { elapsedMs = 0, onStage = () => {}, onDone = () => {} } = {}) {
    this.stop();
    const plan = this._plan(draw);
    const startPerf = performance.now() - Math.max(0, elapsedMs);
    let lastStage = null;
    this.active = plan;
    const frame = (now) => {
      const t = clamp((now - startPerf) / plan.total, 0, 1);
      let stage, rotation, hubLabel;
      if (plan.grouped) {
        if (t < plan.groupPart / plan.total) {
          const p = t * plan.total / plan.groupPart;
          const rotation = (plan.spins1 * TAU + plan.target1) * easeOutQuint(p);
          stage = plan.groupStage;
          rotationOut = rotation;
          hubLabel = "抽组中";
          onStage("group", "先抽出中奖组");
        } else if (t < (plan.groupPart + plan.pausePart) / plan.total) {
          stage = plan.groupStage;
          rotationOut = plan.final1;
          hubLabel = "中奖组";
          onStage("pause", "中奖组已锁定，准备组内抽人");
        } else {
          const p = clamp((t * plan.total - plan.groupPart - plan.pausePart) / plan.memberPart, 0, 1);
          rotationOut = plan.final1 + ((plan.spins2 * TAU + normalizeAngle(plan.target2 - normalizeAngle(plan.final1))) * easeOutQuint(p));
          stage = plan.memberStage;
          hubLabel = "抽人中";
          onStage("members", "组内抽人，幸运即将揭晓");
        }
      } else {
        const p = t;
        const rotation = plan.final2 * easeOutQuint(p);
        rotationOut = rotation;
        stage = plan.memberStage;
        hubLabel = "转动中";
        onStage("members", "幸运转盘转动中");
      }
      const stableStageKind = stage === plan.groupStage ? "group" : "members";
      if (lastStage !== stableStageKind) lastStage = stableStageKind;
      this.drawStage(stage, rotationOut, hubLabel);
      if (t >= 1) {
        this.raf = 0;
        this.active = null;
        onDone();
        return;
      }
      this.raf = requestAnimationFrame(frame);
    };
    let rotationOut = 0;
    this.raf = requestAnimationFrame(frame);
  }

  showFinal(draw) {
    this.stop();
    const plan = this._plan(draw);
    if (plan.grouped) {
      // Briefly show the winning group (not all groups) with the member stage, pointer on winner.
      this.drawStage(plan.memberStage, plan.final2, "已开奖");
    } else {
      this.drawStage(plan.memberStage, plan.final2, "已开奖");
    }
  }
}
