const api = require("./api");

/**
 * 房间 WebSocket 客户端：一次性 ticket + 自动重连 + 心跳。
 * 页面只需在 onLoad 创建，onUnload 调用 close()。
 */
class RoomSocket {
  constructor(options) {
    const opts = options || {};
    this.roomCode = opts.roomCode;
    this.onEvent = opts.onEvent || function () {};
    this.onStatus = opts.onStatus || function () {};
    this.onFatal = opts.onFatal || function () {};
    this.closed = false;
    this.task = null;
    this.attempts = 0;
    this.connecting = false;
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
  }

  wsBase() {
    const config = require("../config");
    return config.apiBase.replace(/^http/, "ws") + "/ws";
  }

  async connect() {
    if (this.closed || this.connecting) return;
    this.connecting = true;
    this.onStatus("connecting");
    try {
      const ticket = await api.request("/api/realtime/ticket", {
        method: "POST",
        data: { roomCode: this.roomCode }
      });
      if (this.closed) return;
      const task = wx.connectSocket({
        url: `${this.wsBase()}?ticket=${ticket.ticket}`,
        fail: () => {}
      });
      this.task = task;
      task.onOpen(() => {
        if (this.task !== task || this.closed) return;
        this.attempts = 0;
        this.onStatus("connected");
        this.clearHeartbeat();
        this.heartbeatTimer = setInterval(() => {
          this.send({ type: "ping" });
        }, 15000);
      });
      task.onMessage((res) => {
        if (this.task !== task || this.closed) return;
        let message;
        try {
          message = JSON.parse(res.data);
        } catch (e) {
          return;
        }
        if (!message || message.type === "pong") return;
        this.onEvent(message.type, message.payload, message);
      });
      task.onClose((res) => {
        if (this.task !== task) return;
        this.clearHeartbeat();
        this.task = null;
        if (this.closed) return;
        if (res && res.code === 4003) {
          this.closed = true;
          this.onStatus("closed");
          const err = new Error("你已被移出该房间");
          err.code = "MEMBER_REMOVED";
          this.onFatal(err);
          return;
        }
        this.scheduleReconnect();
      });
      task.onError(() => {
        // onClose 会触发重连
      });
    } catch (err) {
      if (this.closed) return;
      if ([401, 403, 404].includes(err.status)) {
        this.closed = true;
        this.onStatus("closed");
        this.onFatal(err);
        return;
      }
      this.onStatus("error");
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  scheduleReconnect() {
    if (this.closed) return;
    this.onStatus("reconnecting");
    this.attempts += 1;
    const delay = Math.min(10000, 500 * Math.pow(2, Math.min(this.attempts - 1, 5)));
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  send(message) {
    if (!this.task) return false;
    try {
      this.task.send({ data: JSON.stringify(message) });
      return true;
    } catch (e) {
      return false;
    }
  }

  clearHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  close() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.clearHeartbeat();
    const task = this.task;
    this.task = null;
    if (task) {
      try {
        task.close({ code: 1000 });
      } catch (e) {
        // ignore
      }
    }
  }
}

module.exports = { RoomSocket };
