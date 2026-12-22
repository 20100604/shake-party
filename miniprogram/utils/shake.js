/**
 * 加速度计摇动检测（WeChat Mini Program）。
 * - 使用 interval: 'game'（官方说明约 20ms 一次，实际随机型略有差异）
 * - 以低通估计重力，取线性加速度幅值的上升沿计数，并加 130ms 冷却
 * - 阈值与冷却为初版标定值，需用目标机型真机调参
 */
class ShakeDetector {
  constructor(onShake, options) {
    const opts = options || {};
    this.onShake = onShake;
    this.threshold = opts.threshold || 0.85;
    this.cooldown = opts.cooldown || 130;
    this.running = false;
    this.above = false;
    this.lastTrigger = 0;
    this.gravity = null;
    this.bound = this.handle.bind(this);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.above = false;
    this.gravity = null;
    this.lastTrigger = 0;
    try {
      wx.startAccelerometer({ interval: "game", fail: () => {} });
      wx.onAccelerometerChange(this.bound);
    } catch (e) {
      // 部分模拟器不支持加速度计：页面仍可用点按助力
    }
  }

  handle(res) {
    if (!this.running) return;
    const x = Number(res.x) || 0;
    const y = Number(res.y) || 0;
    const z = Number(res.z) || 0;
    if (!this.gravity) {
      this.gravity = { x, y, z };
      return;
    }
    const g = this.gravity;
    const dx = x - g.x;
    const dy = y - g.y;
    const dz = z - g.z;
    const linear = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const now = Date.now();
    if (linear > this.threshold && !this.above) {
      this.above = true;
      if (now - this.lastTrigger >= this.cooldown) {
        this.lastTrigger = now;
        if (this.onShake) this.onShake();
      }
    } else if (linear < this.threshold * 0.55) {
      this.above = false;
    }
    // 低通估计重力，alpha=0.9，约 200ms 时间常数（game 采样下）
    g.x = g.x * 0.9 + x * 0.1;
    g.y = g.y * 0.9 + y * 0.1;
    g.z = g.z * 0.9 + z * 0.1;
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    try {
      if (wx.offAccelerometerChange) wx.offAccelerometerChange(this.bound);
      wx.stopAccelerometer({ fail: () => {} });
    } catch (e) {
      // ignore
    }
  }
}

module.exports = { ShakeDetector };
