import crypto from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";

/**
 * 房间级 WebSocket 广播中心：
 * - 一次性短时 ticket 鉴权，不在 URL 中传长期会话令牌
 * - 每个房间独立自增 seq，客户端可据此发现事件缺口
 * - 只负责订阅/广播与上行输入，所有写命令走 HTTPS API
 */
export class RoomHub {
  constructor({ buildSnapshot, validateTicket, onInput, ticketTtlMs = 60_000, now = () => Date.now() }) {
    this.buildSnapshot = buildSnapshot;
    this.validateTicket = validateTicket;
    this.onInput = onInput;
    this.ticketTtlMs = ticketTtlMs;
    this.now = now;
    this.clients = new Map();
    this.seqByRoom = new Map();
    this.tickets = new Map();
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
    this.wss.on("connection", (ws, _req, ctx) => this._onConnection(ws, ctx));
    this.heartbeat = setInterval(() => this._heartbeat(), 30_000);
    this.heartbeat.unref?.();
  }

  issueTicket({ userId, roomId, memberId }) {
    const now = this.now();
    for (const [key, value] of this.tickets) {
      if (value.expiresAt <= now) this.tickets.delete(key);
    }
    const ticket = crypto.randomBytes(24).toString("hex");
    this.tickets.set(ticket, {
      userId,
      roomId,
      memberId,
      expiresAt: now + this.ticketTtlMs,
    });
    return { ticket, expiresAt: now + this.ticketTtlMs, expiresIn: Math.floor(this.ticketTtlMs / 1000) };
  }

  handleUpgrade(req, socket, head) {
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    const ticket = url.searchParams.get("ticket") || "";
    const data = this.tickets.get(ticket);
    if (!data || data.expiresAt <= this.now()) {
      this.tickets.delete(ticket);
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    this.tickets.delete(ticket);
    const member = this.validateTicket(data);
    if (!member) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit("connection", ws, req, {
        userId: data.userId,
        roomId: data.roomId,
        memberId: member.id,
      });
    });
  }

  _onConnection(ws, ctx) {
    ws.isAlive = true;
    ws.memberCtx = ctx;
    if (!this.clients.has(ctx.roomId)) this.clients.set(ctx.roomId, new Set());
    this.clients.get(ctx.roomId).add(ws);

    ws.on("pong", () => {
      ws.isAlive = true;
    });
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "ping") {
        this._send(ws, ctx.roomId, "pong", { serverNow: this.now(), ts: this.now() });
        return;
      }
      if (msg.type === "game.input") {
        const p = msg.payload || {};
        const seq = Number(p.seq);
        const count = Number(p.count);
        if (!p.gameId || !Number.isInteger(seq) || seq <= 0 || !Number.isInteger(count) || count < 0 || count > 50) return;
        try {
          this.onInput({ ...ctx, payload: { gameId: String(p.gameId), seq, count } });
        } catch (err) {
          console.error("[ws] input error:", err.message);
        }
      }
    });
    ws.on("close", () => {
      const set = this.clients.get(ctx.roomId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) this.clients.delete(ctx.roomId);
      }
    });
    ws.on("error", () => {});

    try {
      const snapshot = this.buildSnapshot(ctx.roomId, ctx.userId);
      this._send(ws, ctx.roomId, "room.snapshot", snapshot);
    } catch (err) {
      console.error("[ws] snapshot error:", err.message);
      ws.close(1011, "snapshot failed");
    }
  }

  _nextSeq(roomId) {
    const seq = (this.seqByRoom.get(roomId) || 0) + 1;
    this.seqByRoom.set(roomId, seq);
    return seq;
  }

  _send(ws, roomId, type, payload) {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ v: 1, type, seq: this._nextSeq(roomId), ts: this.now(), payload }));
  }

  broadcastRoom(roomId, type, payload) {
    const set = this.clients.get(roomId);
    if (!set || set.size === 0) return;
    const envelope = JSON.stringify({ v: 1, type, seq: this._nextSeq(roomId), ts: this.now(), payload });
    for (const ws of set) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(envelope);
        } catch {
          // 单个连接失败不影响房间广播
        }
      }
    }
  }

  isOnline(roomId, userId) {
    const set = this.clients.get(roomId);
    if (!set) return false;
    for (const ws of set) {
      if (ws.memberCtx?.userId === userId && ws.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  kickUser(roomId, userId) {
    const set = this.clients.get(roomId);
    if (!set) return;
    for (const ws of [...set]) {
      if (ws.memberCtx?.userId === userId) {
        try {
          ws.close(4003, "removed from room");
        } catch {
          // ignore
        }
      }
    }
  }

  _heartbeat() {
    for (const set of this.clients.values()) {
      for (const ws of set) {
        if (!ws.isAlive) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        try {
          ws.ping();
        } catch {
          // ignore
        }
      }
    }
  }

  close() {
    clearInterval(this.heartbeat);
    for (const set of this.clients.values()) {
      for (const ws of set) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    }
    this.clients.clear();
    this.tickets.clear();
    this.wss.close();
  }
}
