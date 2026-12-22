import { clearIdentity, ensureLogin, renameIdentity, session } from "./api.js";
import { avatarHtml, charLength, esc, escAttr, modal, toast } from "./ui.js";
import { renderFatalState } from "./shared.js";
import { HomeView, HostSetupView, JoinView, RecordsView } from "./views/home.js";
import { LobbyView } from "./views/lobby.js";
import { HostConsoleView } from "./views/console.js";
import { WheelView } from "./views/wheel.js";
import { GameView } from "./views/game.js";

const ROUTES = [
  { regex: /^\/home\/?$/, view: HomeView, keys: [] },
  { regex: /^\/host\/setup\/?$/, view: HostSetupView, keys: [] },
  { regex: /^\/host\/([^/]+)\/?$/, view: HostConsoleView, keys: ["id"] },
  { regex: /^\/join\/([^/]+)\/?$/, view: JoinView, keys: ["code"] },
  { regex: /^\/room\/([^/]+)\/?$/, view: LobbyView, keys: ["id"] },
  { regex: /^\/wheel\/([^/]+)\/?$/, view: WheelView, keys: ["id"] },
  { regex: /^\/game\/([^/]+)\/([^/]+)\/?$/, view: GameView, keys: ["roomId", "gameId"] },
  { regex: /^\/records\/?$/, view: RecordsView, keys: [] },
];

class App {
  constructor() {
    this.root = document.getElementById("app");
    this.currentView = null;
    this.currentHash = "";
    this.routeId = 0;
    window.addEventListener("hashchange", () => this.handleRoute());
    window.addEventListener("unhandledrejection", (event) => {
      // 不把内部细节暴露到页面；开发时输出到控制台便于排查。
      console.error("Unhandled rejection:", event.reason);
    });
  }

  async boot() {
    this.bindTopbar();
    try {
      await ensureLogin();
      this.updateTopbar();
    } catch (err) {
      this.updateTopbar();
      renderFatalState(this.root, err, this, {
        title: err.code === "DEV_LOGIN_DISABLED" ? "演示登录未开启" : "连接服务失败",
        backHash: "#/home",
      });
      return;
    }
    const params = new URLSearchParams(location.search);
    const roomCode = params.get("room");
    if (roomCode) {
      try {
        history.replaceState(null, "", location.pathname);
      } catch {
        // ignore
      }
      const code = roomCode.trim().toUpperCase();
      if (/^[A-Z0-9]{8}$/.test(code)) {
        location.hash = `#/join/${code}`;
      } else {
        location.hash = "#/home";
      }
      return; // hashchange 会触发 handleRoute
    }
    if (!location.hash || location.hash === "#" || location.hash === "#/") {
      location.hash = "#/home";
      return; // hashchange 会触发 handleRoute
    }
    await this.handleRoute();
  }

  bindTopbar() {
    const chip = document.getElementById("user-chip");
    chip?.addEventListener("click", () => this.openProfileModal());
    const brand = document.getElementById("brand-link");
    brand?.addEventListener("click", (event) => {
      if (location.hash === "#/home") {
        event.preventDefault();
        this.reload();
      }
    });
  }

  updateTopbar() {
    const chip = document.getElementById("user-chip");
    if (!chip) return;
    if (!session.user) {
      chip.innerHTML = `<span class="user-chip-name">未登录</span>`;
      return;
    }
    chip.innerHTML = `${avatarHtml(session.user, { size: "sm" })}<span class="user-chip-copy"><b>${esc(session.user.nickname || "来宾")}</b><small>${session.user.canHost ? "可主持活动" : "参与者"}</small></span><span class="user-caret">⌄</span>`;
  }

  async openProfileModal() {
    if (!session.user) return;
    const current = session.user;
    const html = `
      <div class="profile-modal">
        <div class="profile-head">${avatarHtml(current, { size: "xl" })}<div><b>${esc(current.nickname || "来宾")}</b><p>这是你在本地演示中的微信身份。每个浏览器标签页拥有独立的演示身份，方便模拟主持人与多位参与者。</p></div></div>
        <label class="field"><span>显示昵称</span><input class="input input-lg" id="profile-nickname" type="text" maxlength="16" value="${escAttr(current.nickname || "")}" autocomplete="off"><small class="hint">会作为你创建或加入活动时的默认昵称。</small></label>
        <div class="profile-alt"><span>想换个身份体验？</span><button type="button" class="link-btn" id="new-identity-btn">成为一个新用户并返回首页 →</button></div>
      </div>`;
    let cardRef = null;
    modal({
      title: "你的演示身份",
      bodyHtml: html,
      width: 520,
      actions: [
        { label: "取消", value: null },
        {
          label: "保存昵称",
          kind: "primary",
          onClick: async ({ card, done, button }) => {
            const value = card.querySelector("#profile-nickname").value.trim();
            const len = charLength(value);
            if (len < 1 || len > 16) {
              toast("昵称需要 1–16 个字符", "error");
              return;
            }
            button.disabled = true;
            try {
              await renameIdentity(value);
              this.updateTopbar();
              done(value);
            } catch (err) {
              button.disabled = false;
              toast(err.message || "昵称保存失败", "error");
            }
          },
        },
      ],
      onOpen: ({ card }) => {
        cardRef = card;
        card.querySelector("#new-identity-btn")?.addEventListener("click", () => {
          clearIdentity();
          location.hash = "#/home";
          location.reload();
        });
        setTimeout(() => card.querySelector("#profile-nickname")?.focus(), 60);
      },
    }).then((value) => {
      if (typeof value === "string") {
        toast("昵称已更新", "ok");
        this.reload();
      }
    });
  }

  parseRoute() {
    const raw = (location.hash || "#/home").slice(1);
    const path = raw.startsWith("/") ? raw : `/${raw}`;
    for (const route of ROUTES) {
      const match = route.regex.exec(path);
      if (!match) continue;
      const params = {};
      route.keys.forEach((key, index) => {
        try {
          params[key] = decodeURIComponent(match[index + 1]);
        } catch {
          params[key] = match[index + 1];
        }
      });
      return { view: route.view, params };
    }
    return null;
  }

  async handleRoute() {
    const routeId = ++this.routeId;
    const route = this.parseRoute();
    if (!route) {
      this.navigate("/home", { replace: true });
      return;
    }
    try {
      if (this.currentView?.unmount) this.currentView.unmount();
    } catch (err) {
      console.error("unmount error", err);
    }
    this.currentView = null;
    this.root.innerHTML = "";
    const ViewClass = route.view;
    const view = new ViewClass(this, route.params);
    this.currentView = view;
    window.scrollTo(0, 0);
    try {
      await view.mount(this.root);
    } catch (err) {
      if (routeId === this.routeId) {
        console.error("view mount error", err);
        renderFatalState(this.root, err, this);
      }
    }
  }

  navigate(path, { replace = false } = {}) {
    if (!path.startsWith("/")) path = `/${path}`;
    const targetHash = `#${path}`;
    if (location.hash === targetHash) return;
    if (replace) {
      const url = `${location.pathname}${location.search}${targetHash}`;
      history.replaceState(null, "", url);
      this.handleRoute();
    } else {
      location.hash = targetHash;
    }
  }

  reload() {
    this.handleRoute();
  }
}

const app = new App();
window.__shakeParty = { app };
app.boot();
