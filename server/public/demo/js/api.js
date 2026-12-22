export class ApiError extends Error {
  constructor(message, { status = 0, code = "UNKNOWN", details = undefined } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function readStorage(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null || value === undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // 浏览器禁用 sessionStorage 时，身份只在当前页面生命周期内有效
  }
}

function parseJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function makeDevId() {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return `web_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const session = {
  token: readStorage("sp_token") || null,
  user: parseJson(readStorage("sp_user")),
  devId: readStorage("sp_devId") || null,
};

function persistSession() {
  writeStorage("sp_token", session.token);
  writeStorage("sp_user", session.user ? JSON.stringify(session.user) : null);
  writeStorage("sp_devId", session.devId);
}

export function clearIdentity() {
  session.token = null;
  session.user = null;
  session.devId = null;
  persistSession();
}

export async function ensureLogin(preferredNickname = undefined) {
  if (!session.devId) {
    session.devId = makeDevId();
    persistSession();
  }
  if (session.token) {
    try {
      const me = await api("/api/me", { auth: true });
      session.user = me.user;
      persistSession();
      return session.user;
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 401) throw err;
      session.token = null;
      session.user = null;
    }
  }
  const result = await api("/api/auth/dev-login", {
    method: "POST",
    auth: false,
    body: { devId: session.devId, ...(preferredNickname ? { nickname: preferredNickname } : {}) },
  });
  session.token = result.token;
  session.user = result.user;
  persistSession();
  return session.user;
}

export async function renameIdentity(nickname) {
  const result = await api("/api/auth/dev-login", {
    method: "POST",
    auth: false,
    body: { devId: session.devId, nickname },
  });
  session.token = result.token;
  session.user = result.user;
  persistSession();
  return session.user;
}

export function updateSessionUser(patch) {
  if (!session.user) return;
  session.user = { ...session.user, ...patch };
  persistSession();
}

export async function api(path, { method = "GET", body, auth = true, headers = {} } = {}) {
  const finalHeaders = { Accept: "application/json", ...headers };
  if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
  if (auth && session.token) finalHeaders.Authorization = `Bearer ${session.token}`;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw new ApiError("网络连接失败，请确认本地服务仍在运行", { code: "NETWORK_ERROR" });
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const error = data?.error || {};
    throw new ApiError(error.message || `请求失败（HTTP ${res.status}）`, {
      status: res.status,
      code: error.code || "HTTP_ERROR",
      details: error.details,
    });
  }
  return data;
}

export function makeIdempotencyKey(prefix = "op") {
  // crypto.randomUUID() 只在安全上下文（HTTPS / localhost）可用；手机用局域网 HTTP 访问时
  // 它是 undefined。getRandomValues 在非安全上下文同样可用，因此这里自己拼 128 位随机值。
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const random = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}-${random}`;
}

/**
 * 房间 WebSocket：每次连接前换取一次性短时 ticket；断线自动退避重连；
 * 连接后服务端会先下发 room.snapshot。
 */
export class RoomSocket {
  constructor({ roomCode, roomId = "", onEvent, onStatus = () => {}, onFatal = () => {} }) {
    this.roomCode = roomCode;
    this.roomId = roomId;
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.onFatal = onFatal;
    this.ws = null;
    this.closed = false;
    this.attempts = 0;
    this.reconnectTimer = null;
    this.heartbeat = null;
    this.connecting = false;
    this.polling = false;
    this.pollTimer = null;
    this.pollInFlight = false;
    this._pollConnected = false;
    this.openTimer = null;
    this._inputQueue = null;
    this._lastInputSeq = 0;
  }

  async connect() {
    if (this.closed || this.connecting || this.polling) return;
    this.connecting = true;
    this.onStatus("connecting");
    try {
      const ticket = await api("/api/realtime/ticket", { method: "POST", body: { roomCode: this.roomCode } });
      if (this.closed) return;
      const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${ticket.path}`;
      const ws = new WebSocket(url);
      this.ws = ws;
      clearTimeout(this.openTimer);
      // WebSocket 可能被不支持/过滤 Upgrade 的隧道挂起；超时后退化为 HTTP 轮询。
      this.openTimer = setTimeout(() => {
        if (this.ws !== ws || this.closed) return;
        if (ws.readyState !== WebSocket.OPEN) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          this.ws = null;
          this._afterTransportFailure();
        }
      }, 6000);
      ws.addEventListener("open", () => {
        if (this.ws !== ws) return;
        clearTimeout(this.openTimer);
        this.attempts = 0;
        this.onStatus("connected");
        clearInterval(this.heartbeat);
        this.heartbeat = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
        }, 15000);
      });
      ws.addEventListener("message", (event) => {
        if (this.ws !== ws || this.closed) return;
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!message || message.type === "pong") return;
        this.onEvent(message.type, message.payload, message);
      });
      ws.addEventListener("close", (event) => {
        if (this.ws !== ws) return;
        clearInterval(this.heartbeat);
        clearTimeout(this.openTimer);
        this.ws = null;
        if (this.closed) return;
        if (event.code === 4003) {
          this.closed = true;
          this.onStatus("closed", event);
          this.onFatal(new ApiError("你已被移出该房间", { code: "MEMBER_REMOVED" }));
          return;
        }
        this._afterTransportFailure();
      });
      ws.addEventListener("error", () => {
        // close 事件会负责重连
      });
    } catch (err) {
      if (this.closed) return;
      if (err instanceof ApiError && [401, 403, 404].includes(err.status)) {
        this.closed = true;
        this.onStatus("closed", err);
        this.onFatal(err);
        return;
      }
      this.onStatus("error", err);
      this._afterTransportFailure(err);
    } finally {
      this.connecting = false;
    }
  }

  /**
   * 某些隧道（例如免费的 Tunnelmole）只转发普通 HTTP，WebSocket Upgrade 会 404/200。
   * 改用 HTTP 轮询房间 state，并用 POST /api/games/:id/input 上报摇动输入，界面事件仍然
   * 以 room.snapshot 的形式送入各视图，从而保持可用。
   */
  _afterTransportFailure() {
    if (this.closed) return;
    if (this.roomId) this.startPolling();
    else this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (this.closed) return;
    this.onStatus("reconnecting");
    this.attempts += 1;
    const delay = Math.min(10000, 500 * 2 ** Math.min(this.attempts - 1, 5));
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  startPolling() {
    if (this.closed || this.polling) return;
    this.polling = true;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.openTimer);
    clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.onStatus("reconnecting");
    this._pollOnce();
    clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => this._pollOnce(), 550);
  }

  async _pollOnce() {
    if (this.closed || !this.polling || this.pollInFlight || !this.roomId) return;
    this.pollInFlight = true;
    try {
      const state = await api(`/api/rooms/${encodeURIComponent(this.roomId)}/state`);
      if (this.closed || !this.polling) return;
      if (!this._pollConnected) {
        this._pollConnected = true;
        this.onStatus("connected");
      }
      this.onEvent("room.snapshot", state, { ts: state.serverNow || Date.now() });
    } catch (err) {
      if (this.closed) return;
      if (err instanceof ApiError && [401, 403, 404].includes(err.status)) {
        this.polling = false;
        clearInterval(this.pollTimer);
        this.pollTimer = null;
        this.closed = true;
        this.onStatus("closed", err);
        this.onFatal(err);
        return;
      }
      if (this._pollConnected) this.onStatus("reconnecting");
      this._pollConnected = false;
    } finally {
      this.pollInFlight = false;
    }
  }

  _queuePollingInput(payload) {
    if (!this._inputQueue) this._inputQueue = { gameId: "", count: 0, inFlight: false, timer: null };
    const q = this._inputQueue;
    if (payload.gameId) q.gameId = String(payload.gameId);
    q.count = Math.min(60, q.count + Math.max(0, Number(payload.count) || 0));
    if (!q.inFlight && !q.timer) {
      q.timer = setTimeout(() => {
        q.timer = null;
        this._flushPollingInput();
      }, 120);
    }
  }

  async _flushPollingInput() {
    const q = this._inputQueue;
    if (!q || q.inFlight || q.count <= 0 || !this.polling || this.closed || !q.gameId) return;
    const count = Math.min(20, q.count);
    q.count -= count;
    q.inFlight = true;
    const seq = Math.max(this._lastInputSeq + 1, Date.now());
    this._lastInputSeq = seq;
    const gameId = q.gameId;
    try {
      await api(`/api/games/${encodeURIComponent(gameId)}/input`, { method: "POST", body: { seq, count } });
    } catch (err) {
      // 网络失败则把次数放回队列；业务拒绝不重试。
      if (!(err instanceof ApiError)) q.count = Math.min(60, q.count + count);
    } finally {
      q.inFlight = false;
      if (q.count > 0 && this.polling && !this.closed && !q.timer) {
        q.timer = setTimeout(() => {
          q.timer = null;
          this._flushPollingInput();
        }, 120);
      }
    }
  }

  send(message) {
    if (this.polling) {
      if (message && message.type === "game.input") {
        this._queuePollingInput(message.payload || {});
        return true;
      }
      return false;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (message?.type === "game.input" && Number(message.payload?.seq)) {
        this._lastInputSeq = Math.max(this._lastInputSeq, Number(message.payload.seq));
      }
      this.ws.send(JSON.stringify(message));
      return true;
    }
    return false;
  }

  close() {
    this.closed = true;
    this.polling = false;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeat);
    clearInterval(this.pollTimer);
    clearTimeout(this.openTimer);
    this.pollTimer = null;
    if (this._inputQueue?.timer) clearTimeout(this._inputQueue.timer);
    if (this._inputQueue) this._inputQueue.timer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(1000);
      } catch {
        // ignore
      }
    }
  }
}
