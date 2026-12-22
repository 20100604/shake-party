const API_BASE = "https://api.weixin.qq.com";

export class WechatError extends Error {
  constructor(message, { errcode, errmsg } = {}) {
    super(message);
    this.name = "WechatError";
    this.errcode = errcode;
    this.errmsg = errmsg;
  }
}

/**
 * 微信开放接口的薄适配层。只在服务端调用，不把 AppSecret / session_key 暴露给客户端。
 * 本地开发模式不会实例化或使用本类；配置 WECHAT_APPID 与 WECHAT_SECRET 后启用。
 */
export class WechatClient {
  constructor({ appId, appSecret, envVersion = "release", joinPage = "pages/join/join", fetchImpl = fetch, now = () => Date.now() }) {
    this.appId = appId;
    this.appSecret = appSecret;
    this.envVersion = envVersion;
    this.joinPage = joinPage;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  get configured() {
    return Boolean(this.appId && this.appSecret);
  }

  async _request(url, options = {}) {
    const res = await this.fetchImpl(url, options);
    return res;
  }

  async _json(url, options = {}) {
    const res = await this._request(url, options);
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new WechatError(`微信接口返回非 JSON 响应（HTTP ${res.status}）`);
    }
    if (!res.ok) throw new WechatError(`微信接口 HTTP ${res.status}`, data);
    return data;
  }

  async getAccessToken(forceRefresh = false) {
    if (!this.configured) throw new WechatError("尚未配置微信 AppID / AppSecret");
    if (!forceRefresh && this.token && this.now() < this.tokenExpiresAt - 5 * 60 * 1000) return this.token;
    // 优先使用稳定版接口调用凭据；如果失败，再回退到普通 access_token 接口。
    let data;
    try {
      data = await this._json(`${API_BASE}/cgi-bin/stable_token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ grant_type: "client_credential", appid: this.appId, secret: this.appSecret, force_refresh: false }),
      });
    } catch {
      data = null;
    }
    if (!data || !data.access_token) {
      const query = new URLSearchParams({
        grant_type: "client_credential",
        appid: this.appId,
        secret: this.appSecret,
      });
      data = await this._json(`${API_BASE}/cgi-bin/token?${query}`);
    }
    if (!data.access_token) throw new WechatError(`获取 access_token 失败：${data.errmsg || "unknown"}`, data);
    this.token = data.access_token;
    this.tokenExpiresAt = this.now() + (Number(data.expires_in) || 7200) * 1000;
    return this.token;
  }

  async code2Session(code) {
    if (!this.configured) throw new WechatError("尚未配置微信 AppID / AppSecret");
    const query = new URLSearchParams({
      appid: this.appId,
      secret: this.appSecret,
      js_code: code,
      grant_type: "authorization_code",
    });
    const data = await this._json(`${API_BASE}/sns/jscode2session?${query}`);
    if (!data.openid || data.errcode) {
      throw new WechatError(`微信登录失败：${data.errmsg || "unknown"}`, data);
    }
    return { openid: data.openid, unionid: data.unionid || null };
  }

  async getUnlimitedQRCode({ scene, page = this.joinPage, envVersion = this.envVersion }) {
    const token = await this.getAccessToken();
    const res = await this._request(`${API_BASE}/wxa/getwxacodeunlimit?access_token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scene,
        page,
        env_version: envVersion,
        check_path: envVersion === "release",
        width: 430,
        auto_color: false,
        line_color: { r: 0, g: 0, b: 0 },
        is_hyaline: false,
      }),
    });
    const contentType = res.headers.get("content-type") || "";
    if (!res.ok) throw new WechatError(`生成小程序码 HTTP ${res.status}`);
    if (contentType.includes("application/json")) {
      const data = await res.json();
      throw new WechatError(`生成小程序码失败：${data.errmsg || "unknown"}`, data);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 100) throw new WechatError("生成小程序码返回内容异常");
    return buffer;
  }

  /** v2 文本内容安全检查。接口异常时返回 checked:false，由业务决定是否降级放行。 */
  async msgSecCheck({ content, openid, scene = 1 }) {
    if (!this.configured) return { allowed: true, checked: false };
    try {
      const token = await this.getAccessToken();
      const data = await this._json(`${API_BASE}/wxa/msg_sec_check?access_token=${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: String(content || "").slice(0, 2500), version: 2, scene, openid }),
      });
      if (data.errcode === 87014) return { allowed: false, checked: true, suggest: "risky" };
      if (data.errcode && data.errcode !== 0) return { allowed: true, checked: false, errcode: data.errcode };
      const suggest = data.result?.suggest || "pass";
      return { allowed: suggest === "pass", checked: true, suggest };
    } catch (err) {
      return { allowed: true, checked: false, error: err.message };
    }
  }
}
