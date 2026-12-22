const kit = require("./canvas-kit");
const format = require("./format");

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
  ["#E66552", "#FFFFFF"]
];

function tangentRotation(mid) {
  let r = mid + Math.PI / 2;
  if (Math.cos(r) < -0.001) r += Math.PI;
  return r;
}

/**
 * 幸运转盘 Canvas 2D 渲染与动画。逻辑坐标 800×840，按 dpr 缩放。
 * draw 数据为服务端 /api/rooms/:id/state 的 activeStage.draw（含 groups / winner）。
 */
class WheelArt {
  constructor(canvas) {
    this.canvas = canvas;
    this.width = W;
    this.height = H;
    this.ctx = canvas.getContext("2d");
    this.avatar = new kit.CanvasAvatars(canvas);
    this.raf = 0;
    this.lastRender = null;
    this.avatar.onImageLoad = () => {
      if (!this.raf && this.lastRender) this.lastRender();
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
  }

  _begin() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);
  }

  _drawSector(i, n, rotation, fill) {
    const ctx = this.ctx;
    const angle = TAU / n;
    const start = -Math.PI / 2 + rotation + i * angle;
    ctx.beginPath();
    ctx.moveTo(CX, CY);
    ctx.arc(CX, CY, SECTOR_R, start, start + angle);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = "rgba(9,45,37,0.32)";
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  _drawShadow() {
    const ctx = this.ctx;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.24)";
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 16;
    ctx.beginPath();
    ctx.arc(CX, CY, OUTER_R, 0, TAU);
    ctx.fillStyle = "#0B342B";
    ctx.fill();
    ctx.restore();
  }

  _drawRingAndHub(hubLabel, withPointer) {
    const ctx = this.ctx;
    ctx.save();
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
    ctx.font = '700 28px sans-serif';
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
    if (withPointer) {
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
  }

  _drawStage(stage, rotation, hubLabel) {
    const ctx = this.ctx;
    this._begin();
    this._drawShadow();
    const sectors = stage.sectors || [];
    const n = sectors.length || 1;
    const angle = TAU / n;
    for (let i = 0; i < n; i += 1) this._drawSector(i, n, rotation, SECTOR_COLORS[i % SECTOR_COLORS.length][0]);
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
    for (let i = 0; i < n; i += 1) {
      const mid = -Math.PI / 2 + rotation + (i + 0.5) * angle;
      const fg = SECTOR_COLORS[i % SECTOR_COLORS.length][1] || "#092D25";
      const textAngle = tangentRotation(mid);
      if (stage.kind === "group") {
        const g = sectors[i];
        const radius = Math.max(HUB_R + 78, SECTOR_R * 0.47);
        ctx.save();
        ctx.translate(CX + Math.cos(mid) * radius, CY + Math.sin(mid) * radius);
        ctx.rotate(textAngle);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = fg;
        ctx.font = `800 ${n <= 4 ? 34 : n <= 6 ? 30 : 25}px sans-serif`;
        ctx.fillText(g.label || `第${i + 1}组`, 0, -10);
        ctx.font = `600 ${n <= 4 ? 23 : 20}px sans-serif`;
        ctx.fillStyle = fg === "#FFFFFF" ? "rgba(255,255,255,0.86)" : "rgba(9,45,37,0.72)";
        ctx.fillText(`${g.members.length} 人`, 0, 22);
        ctx.restore();
      } else {
        const m = sectors[i];
        const ar = n <= 4 ? 40 : n <= 8 ? 33 : 25;
        const ax = CX + Math.cos(mid) * 232;
        const ay = CY + Math.sin(mid) * 232;
        this.avatar.draw(ctx, ax, ay, ar, m, { ring: "#FFFDF5", ringWidth: 3, fontScale: 0.9 });
        const name = format.truncate(m.displayName || "来宾", n <= 4 ? 6 : n <= 8 ? 5 : 4);
        const labelR = HUB_R + 54;
        ctx.save();
        ctx.translate(CX + Math.cos(mid) * labelR, CY + Math.sin(mid) * labelR);
        ctx.rotate(textAngle);
        ctx.fillStyle = fg;
        ctx.font = `700 ${n <= 4 ? 29 : n <= 8 ? 24 : 19}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(name, 0, 0);
        ctx.restore();
      }
    }
    this._drawRingAndHub(hubLabel, hubLabel !== "幸运转盘");
    this.lastRender = () => this._drawStage(stage, rotation, hubLabel);
  }

  drawIdle() {
    this.stop();
    this._begin();
    this._drawShadow();
    const n = 8;
    const offset = -Math.PI / 16;
    for (let i = 0; i < n; i += 1) this._drawSector(i, n, offset, SECTOR_COLORS[i % SECTOR_COLORS.length][0]);
    for (let i = 0; i < n; i += 1) {
      const mid = -Math.PI / 2 + offset + (i + 0.5) * (TAU / n);
      this.ctx.save();
      this.ctx.fillStyle = SECTOR_COLORS[i % SECTOR_COLORS.length][1];
      this.ctx.font = "700 42px sans-serif";
      this.ctx.textAlign = "center";
      this.ctx.textBaseline = "middle";
      this.ctx.fillText(i % 2 === 0 ? "✦" : "✧", CX + Math.cos(mid) * 210, CY + Math.sin(mid) * 210);
      this.ctx.restore();
    }
    this._drawRingAndHub("幸运转盘", false);
    this.lastRender = () => this.drawIdle();
  }

  _plan(draw) {
    const grouped = draw.groups.length > 1;
    const total = Math.max(600, (draw.settleDueAt || draw.startedAt + 7000) - draw.startedAt);
    const groupPart = grouped ? total * 0.42 : 0;
    const pausePart = grouped ? total * 0.08 : 0;
    const memberPart = total - groupPart - pausePart;
    const n1 = draw.groups.length;
    const target1 = kit.normalizeAngle(-(draw.winningGroupIndex + 0.5) * (TAU / n1));
    const final1 = 6 * TAU + target1;
    const finalGroup = draw.groups[draw.winningGroupIndex] || draw.groups[0];
    const n2 = finalGroup.members.length;
    const target2 = kit.normalizeAngle(-(draw.winnerIndexInGroup + 0.5) * (TAU / n2));
    const delta2 = kit.normalizeAngle(target2 - kit.normalizeAngle(final1));
    const final2 = final1 + 5 * TAU + delta2;
    return {
      grouped, total, groupPart, pausePart, memberPart,
      groupStage: { kind: "group", sectors: draw.groups },
      memberStage: { kind: "members", sectors: finalGroup.members },
      final1, final2
    };
  }

  animate(draw, elapsedMs, handlers) {
    this.stop();
    const cb = handlers || {};
    const plan = this._plan(draw);
    const startPerf = Date.now() - Math.max(0, elapsedMs || 0);
    let lastStageKey = "";
    const frame = () => {
      const t = kit.clamp((Date.now() - startPerf) / plan.total, 0, 1);
      let stage;
      let rotation;
      let hubLabel;
      let stageKey;
      let stageText;
      if (plan.grouped) {
        if (t < plan.groupPart / plan.total) {
          const p = (t * plan.total) / plan.groupPart;
          rotation = (6 * TAU + kit.normalizeAngle(-(draw.winningGroupIndex + 0.5) * (TAU / draw.groups.length))) * kit.easeOutQuint(p);
          stage = plan.groupStage;
          hubLabel = "抽组中";
          stageKey = "group";
          stageText = "先抽出中奖组";
        } else if (t < (plan.groupPart + plan.pausePart) / plan.total) {
          stage = plan.groupStage;
          rotation = plan.final1;
          hubLabel = "中奖组";
          stageKey = "pause";
          stageText = "中奖组已锁定，准备组内抽人";
        } else {
          const p = kit.clamp((t * plan.total - plan.groupPart - plan.pausePart) / plan.memberPart, 0, 1);
          rotation = plan.final1 + (plan.final2 - plan.final1) * kit.easeOutQuint(p);
          stage = plan.memberStage;
          hubLabel = "抽人中";
          stageKey = "members";
          stageText = "组内抽人，幸运即将揭晓";
        }
      } else {
        rotation = plan.final2 * kit.easeOutQuint(t);
        stage = plan.memberStage;
        hubLabel = "转动中";
        stageKey = "members";
        stageText = "幸运转盘转动中";
      }
      this._drawStage(stage, rotation, hubLabel);
      if (stageKey !== lastStageKey) {
        lastStageKey = stageKey;
        if (cb.onStage) cb.onStage(stageKey, stageText);
      }
      if (t >= 1) {
        this.raf = 0;
        if (cb.onDone) cb.onDone();
        return;
      }
      this.raf = this.canvas.requestAnimationFrame(frame);
    };
    this.raf = this.canvas.requestAnimationFrame(frame);
  }

  showFinal(draw) {
    this.stop();
    const plan = this._plan(draw);
    this._drawStage(plan.memberStage, plan.final2, "已开奖");
  }
}

module.exports = { WheelArt };
