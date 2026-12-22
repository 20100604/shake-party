# 摇摇派对 · 现场互动 MVP

一个面向年会、团建、婚礼现场等场景的多人互动小程序 MVP：**扫码入场 → 头像上墙 → 幸运转盘 / 摇一摇赛马 / 爬松树**。

本仓库包含：

- 可运行的 Node.js 后端（REST + WebSocket + SQLite）
- 可直接在浏览器打开的**演示端**（完整走通主持人与参与者流程）
- 原生**微信小程序源码**（9 个页面，使用 Canvas 2D、`wx.login`、`chooseAvatar` 和加速度计）
- 自动化测试：后端 API、实时通道、抽奖公平性、游戏引擎、小程序共享逻辑、浏览器端到端流程

![首页](docs/screenshots/01-home.png)

| 转盘中奖 | 摇一摇赛马 | 松树登顶 |
| --- | --- | --- |
| ![转盘结果](docs/screenshots/07-wheel-result.png) | ![赛马](docs/screenshots/09-game-horse-running.png) | ![爬松树](docs/screenshots/11-game-tree-running.png) |

> **当前验证范围（请先读）**
>
> - 后端与浏览器演示端已在本机跑通：**30 个自动化测试通过**，另有一次完整浏览器 E2E（主持人 + 两位参与者，包含头像上传、抽奖、两款小游戏、记录页）通过。
> - **原生微信小程序尚未在微信开发者工具或真机中编译运行**（制作环境没有安装微信开发者工具）。小程序源码已做 JS/JSON 语法检查、WXML 结构/事件/数据字段静态检查，并通过了 4 个共享逻辑测试；但 Canvas 2D、加速度计、`chooseAvatar`、`wx.login` 和官方小程序码仍需在真机上验收。详见「已知边界与上线前清单」。

---

## 1. 快速启动（浏览器演示端）

环境要求：Node.js **24+**（依赖内置的 `node:sqlite`；本项目在 Node 24.22.3 验证）。

```powershell
cd shake-party
Copy-Item .env.example .env
npm install
npm start
```

浏览器打开：<http://127.0.0.1:3000/demo/>

Windows 用户也可以直接双击项目根目录的 [启动游戏.cmd](启动游戏.cmd) 来启动（需要 Node.js 24+；缺少依赖时脚本会尝试 `npm install`）。压缩包的用法见 [使用说明.txt](使用说明.txt)。

> 也可以用 pnpm：`pnpm install`（仓库已带 `pnpm-workspace.yaml`，`nodeLinker: hoisted`）后再 `pnpm start`。若你的 pnpm 版本忽略该设置，使用 `pnpm install --config.node-linker=hoisted`。

### 一个人怎么演示

1. 打开一个标签页作为**主持人**：首页点「创建一场活动」→ 填名称/奖品 → 创建并开放入场。
2. 复制主持台的邀请链接（形如 `http://127.0.0.1:3000/demo/?room=XXXXXXXX`），在**另两个标签页**分别打开并加入。演示端的开发身份保存在各标签页的 `sessionStorage` 中，所以多个标签页会自动成为不同参与者。
3. 回到主持台：选择奖品点「抽这一项」→ 所有人自动进入转盘页，看到同一结果；中奖者与库存会实时变化。
4. 主持台点「开放赛马」或「开放爬松树」→ 参与者在活动大厅点的舞台卡片进入游戏 → 点「上阵参赛」→ 主持人在游戏页点开始。
5. 游戏倒计时结束后：参与者**快速点击/连点「用力摇」按钮**（浏览器版不依赖真实传感器），直到冲线。手机浏览器可尝试真实摇动，但 iOS 上需要动作权限且仅 HTTPS 可用；Web 端默认的可靠玩法是点按加速。
6. 可以试用「撤销 / 重抽」（需要填写原因）、「截止入场」「重置房间码」「结束活动」等主持台操作。
7. 顶栏「我的记录」可查看中奖与小游戏战绩。

### 用手机加入本地演示

让手机与电脑处于同一局域网，把 `.env` 改为：

```dotenv
HOST=0.0.0.0
PUBLIC_BASE_URL=http://<电脑的局域网IP>:3000
```

重启后，演示二维码/邀请链接会使用局域网地址。注意：**DEV_MODE 下的二维码是普通二维码，内容是 `/demo/?room=房间码` 的网页链接，不是微信小程序码。**

### 扫码/手机打不开？先检查这三处

1. **链接不能是 `127.0.0.1` / `localhost`**：手机上的 `127.0.0.1` 指向手机自己。`.env` 必须是 `HOST=0.0.0.0`，且 `PUBLIC_BASE_URL` 是电脑的**局域网 IP**（例如 `http://192.168.1.10:3000`）。改完要重启服务并**刷新主持台页面**，旧页面里已经生成的二维码不会自动变。主持台在检测到回环地址时也会显示警告。
2. **手机与电脑在同一 Wi-Fi**：不要使用访客网络/开启了客户端隔离的 Wi-Fi；Windows 的 WLAN 网络类型显示为“公用/Public”并不影响入站规则，但需要显式允许端口。
3. **Windows 防火墙**：即使 `HOST=0.0.0.0`，Windows 也可能对 `node.exe` 有入站 **Block** 规则（尤其是 Public 网络），或默认阻止未放行程序。本机检测到针对当前 Node 运行时的 TCP 阻止规则。
   - Windows 下可右键以管理员身份运行 [`scripts/enable-lan-demo.cmd`](scripts/enable-lan-demo.cmd)（或双击后确认 UAC）。脚本只做两件事：停用针对该 `node.exe` 的 TCP/Public 入站阻止规则，并添加 `TCP 3000` 入站允许规则，**远程地址限制为 LocalSubnet（仅本机局域网）**。日志在 `data/firewall-fix.log`。
   - 如要手动执行或 Node 路径不同：`.\scripts\enable-lan-demo.ps1 -NodePath (Get-Command node).Source`（管理员 PowerShell）。
   - 不再需要时可在管理员 PowerShell 中移除放行规则：`Remove-NetFirewallRule -DisplayName "Shake Party Local Demo TCP 3000 (LAN only)"`；之前在脚本日志里被停用的 Node 阻止规则可在防火墙恢复启用。
   - 在 Linux/macOS 上无需此脚本，只需放行对应防火墙端口并把 `PUBLIC_BASE_URL` 设为可被手机访问的地址。
4. 如果以上都正确但仍打不开，可能是路由器开启了 Wi-Fi 客户端隔离，或电脑处于没有与手机互通的路由/虚拟网络中。此时局域网 IP 不可达，需要更换网络，或使用你自己可控的内网穿透/反代把服务发布为 HTTPS 地址，并把 `PUBLIC_BASE_URL` 改成该地址。

---

## 2. 项目结构

```text
shake-party/
├─ server/
│  ├─ src/
│  │  ├─ index.js          启动入口
│  │  ├─ config.js         环境变量 / 默认配置
│  │  ├─ db.js             node:sqlite 表结构与事务
│  │  ├─ app.js            REST API、静态站点、房间状态机、抽奖调度
│  │  ├─ draw-core.js      等概率抽选 / 均衡分组（CSPRNG）
│  │  ├─ game-engine.js    游戏状态机、令牌桶限速、排名与恢复
│  │  ├─ room-hub.js       WebSocket：一次性 ticket、房间广播、心跳
│  │  ├─ wechat.js         code2Session、官方小程序码、msgSecCheck
│  │  └─ http-utils.js     JSON / 错误处理
│  └─ public/demo/         浏览器演示端（原生 ES 模块 + Canvas 2D）
├─ miniprogram/            原生微信小程序源码
│  ├─ app.js / app.json / app.wxss / config.js
│  ├─ utils/               api / auth / socket / format / shake / canvas
│  ├─ pages/
│  │  ├─ home/             首页
│  │  ├─ host/setup/       创建活动
│  │  ├─ host/console/     主持台
│  │  ├─ join/             扫码/房间码加入（支持 scene）
│  │  ├─ room/             活动大厅 / 头像墙
│  │  ├─ wheel/            幸运转盘
│  │  ├─ game/             赛马 / 爬松树
│  │  ├─ records/          我的记录
│  │  └─ rules/            规则与隐私说明
│  └─ project.config.json
├─ tests/
│  ├─ *.test.js            后端与共享逻辑测试
│  ├─ e2e.mjs              浏览器端到端验收
│  └─ fixtures/            测试头像
├─ docs/screenshots/       本 README 与演示用的真实截图
├─ .env.example
├─ package.json
└─ pnpm-workspace.yaml
```

---

## 3. 已实现功能

### 房间与入场

- 房主创建活动（标题、多个奖品、初始数量、规则、是否允许房主参与）、开放/结束、修改标题与规则、截止/重新开放入场、重置房间码、移除成员。
- 8 位房间码；预览接口不泄露成员信息。
- 参与者以昵称（1–16 字符）+ 可选头像加入；头像上传校验 magic bytes、格式（PNG/JPEG/WEBP）与 5MB 上限。
- 同一用户在同一房间的成员关系、被移除状态、容量上限（默认 100）与重复加入处理。
- 演示登录：`POST /api/auth/dev-login`，开发者在浏览器/小程序中使用稳定的本地 `devId`。
- 微信登录：`POST /api/auth/wx-login` → 服务端 `jscode2session`；不向前端返回 `session_key`。

### 抽奖

- 由服务端 `crypto.randomInt` + Fisher–Yates 均匀洗牌确定赢家；**结果在开奖时即锁定**，动画只负责展示。
- 2–12 人直接抽取；13–100 人自动均衡分组（每组 ≤12、组间人数差 ≤1），先转中奖组再在组内抽人，每人总概率仍为 1/n。
- 规则：`once_per_event`（全场每人限中一次，默认）、`once_per_prize`、`none`。
- 开奖前在同一事务中扣减库存并落库 `draws` / `draw_candidates`；支持定时结算、重启恢复、幂等键防重复。
- 撤销：仅房主、仅已结算轮次；必须填写原因；回补库存并保留已撤销审计记录（不计入中奖）。
- 同一时刻仅允许一个舞台事件（转盘或小游戏）。

### 小游戏

- 两种主题：`horse`（骏马赛跑）与 `tree`（松树登顶）。每局 2–8 人上阵，其余用户观战。
- 状态：`lobby → countdown → running → finished`；也支持主持人取消（`cancelled`）。
- 输入走 WebSocket `game.input`；服务端校验 `seq`（必须严格递增/不重复）、令牌桶限速（默认容量 2、每秒 8 次）、进度目标与截止时间。
- 权威结算：先完成目标者优先，其次按完成时间、进度、先达到该进度的时间；超时按当时进度排名。
- 进度节流落库与崩溃恢复；实时 `game.tick` 以 10Hz 广播，前端做平滑插值。

### 实时同步与演示端

- `POST /api/realtime/ticket` 为每次 WebSocket 连接签发短期一次性 ticket。
- 房间事件：成员加入/更新/移除、房间更新、抽奖开始/结算/撤销、小游戏大厅/倒计时/运行/结束/取消。
- **降级通道**：如果当前隧道/代理不转发 WebSocket Upgrade（例如部分免费 HTTPS 隧道），演示端会自动退化为 HTTP 轮询房间状态，并通过 `POST /api/games/:id/input` 上报摇动输入；已在不支持 WebSocket 的临时隧道上实测完整抽奖与赛马流程。使用局域网直连或支持 WebSocket 的隧道时仍走 WebSocket。
- 演示端：响应式布局（桌面主持台 + 手机端）、二维码展示、结果弹窗、转盘/赛马/爬松树 Canvas 动画、记录页、WebSocket 断线重连。
- 截图全部来自实际运行的演示端（见 `docs/screenshots/`）。

### 原生微信小程序

- 首页、创建活动、主持台、加入页、活动大厅、转盘、游戏、记录、规则页共 9 页。
- `chooseAvatar` 选微信头像（可选）、`input type="nickname"` 昵称、`wx.login`（正式模式）。
- 官方无限小程序码由后端 `getUnlimitedQRCode` 生成；加入页同时解析 `scene` 与 `code` 查询参数。
- Canvas 2D 转盘（与演示端同一抽选展示逻辑）、赛马/松树画布与头像绘制。
- `wx.startAccelerometer({ interval: "game" })` 摇动检测：低通估计重力、线性加速度上升沿计数、130ms 冷却；同时保留「点这里助力」按钮，方便模拟器和无障碍场景。
- 小程序 `config.js` 可切换开发登录（`devLogin: true`）或真实微信登录（`devLogin: false`）。

---

## 4. 配置项

复制 `.env.example` 为 `.env` 后按需调整。服务端使用 Node 的 `--env-file-if-exists=.env` 读取。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP / WebSocket 端口 |
| `HOST` | `127.0.0.1` | 监听地址；局域网访问改 `0.0.0.0` |
| `PUBLIC_BASE_URL` | 由 HOST/PORT 推导 | 邀请链接、演示二维码、官方码路径使用的公网/局域网地址 |
| `DATA_DIR` | `./data` | SQLite 数据库与 `uploads/avatars/` 所在目录 |
| `DB_PATH` | `DATA_DIR/shake-party.sqlite` | 可单独指定数据库文件 |
| `DEV_MODE` | `true`（无微信凭据时） | 开启演示登录与演示二维码；**上线必须设为 `false`** |
| `WECHAT_APPID` / `WECHAT_SECRET` | 空 | 微信小程序凭据；只在服务端 `.env` 中保存，切勿放进小程序端 |
| `WECHAT_ENV_VERSION` | `release` | 小程序码指向的版本：`release` / `trial` / `develop` |
| `ALLOW_SELF_HOST` | `true` | 是否允许任意新用户成为房主（演示方便；正式运营可关） |
| `MAX_ROOM_MEMBERS` | `100` | 房间人数上限 |
| `DRAW_DURATION_MS` | `7000` | 单人选人转盘时长 |
| `DRAW_GROUP_EXTRA_MS` | `4000` | 分组抽奖额外时长 |
| `GAME_COUNTDOWN_MS` | `3000` | 小游戏倒计时 |
| `GAME_DURATION_MS` | `35000` | 小游戏单局上限 |
| `GAME_TARGET_PROGRESS` | `100` | 冲线目标进度 |
| `GAME_REFILL_PER_SEC` | `8` | 摇动输入令牌桶补充速率 |
| `GAME_BUCKET_CAPACITY` | `2` | 摇动输入令牌桶容量 |
| `ROOM_TTL_MS` | `86400000` | 房间有效期配置 |
| `LOG_LEVEL` | `info` | 日志级别 |

浏览器演示端的开发身份、token 保存在各标签页 `sessionStorage`；关闭标签页后需要重新登录。数据持久化在 `DATA_DIR` 下，测试使用的 `data/e2e*` 目录被 `.gitignore` 忽略。

---

## 5. 测试

### 5.1 后端 + 小程序共享逻辑（无需浏览器）

```powershell
npm test
```

当前结果：**30 passed / 0 failed**。覆盖：

- `tests/draw-core.test.js`：分组边界、映射与均匀分布、种子复现、非法输入
- `tests/game-engine.test.js`：倒计时、令牌桶、防重复 seq、排名、节流、取消、恢复
- `tests/api.test.js`：权限、抽奖、撤销、库存、幂等、并发、上传、成员等
- `tests/realtime.test.js`：WSS ticket、抽奖广播 seq、完整游戏流程、13 人分组
- `tests/wechat.test.js`：token 缓存、code2Session、小程序码参数、未配置拒绝
- `tests/miniprogram-unit.test.js`：小程序 `format`/`api`/`shake` 及转盘动画计划（4 个测试）
- `tests/demo-client.test.js`：局域网 HTTP 非安全上下文下 `crypto.randomUUID` 不可用的回归测试

> 在部分受限 Windows 环境（如本制作环境）里，普通 `node --test` 子进程可能报 `spawn EPERM`。`npm test` 已带 `--test-isolation=none`，可以直接运行。

### 5.2 浏览器端到端验收

`tests/e2e.mjs` 使用 Puppeteer 连接已开启 CDP 的 Chrome/Edge，模拟主持人 + 两位参与者，完成：

首页/主持人改名 → 创建房间（含二维码）→ 两位参与者上传头像并加入 → 抽奖并核对三人结果与头像居中 → 赛马 → 爬松树 → 最近结果 → 记录页 → 移动端首页截图。

它要求一个已启动的服务和一个可连接的 Chrome/Edge：

```powershell
# 终端 A：启动演示服务（示例：3000 端口，默认计时；想更快可缩短时长）
npm start

# 终端 B：启动带 CDP 的 Edge（路径按本机调整；普通 Windows 不需要 --single-process）
& "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" `
  --headless=new --remote-debugging-port=9336 `
  --user-data-dir="$env:TEMP\shake-party-edge" about:blank

# 终端 C：
$env:E2E_CDP_URL = "http://127.0.0.1:9336"
$env:E2E_BASE_URL = "http://127.0.0.1:3000"
npm run test:e2e
```

本次交付的截图为加速计时的验收结果（`DRAW_DURATION_MS=900`、`DRAW_GROUP_EXTRA_MS=600`、`GAME_COUNTDOWN_MS=800`、`GAME_DURATION_MS=6000`、`GAME_TARGET_PROGRESS=16`、`GAME_REFILL_PER_SEC=20`、`GAME_BUCKET_CAPACITY=4`，端口 3100）。E2E 的等待上限按默认计时也留足了余量。若你的 Edge/Chrome 是普通版本，用 `--remote-debugging-port` 启动即可；受限沙箱里需要 `--single-process`，这属于环境限制，不是应用要求。

### 5.3 小程序静态校验

制作环境没有微信开发者工具，所以对 `miniprogram/` 做了：

```powershell
# 全部 .js 语法检查
Get-ChildItem miniprogram -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }

# 全部 .json 可解析 + app.json 列出的页面四件套是否存在
# WXML 标签闭合、事件处理函数存在性、require 路径可解析、WXML 数据字段基本检查
```

**以上检查不能替代**微信开发者工具中的 WXML/WXSS 编译、组件属性（`chooseAvatar`、`type="nickname"`）、Canvas 2D API、网络域名校验与真机传感器测试。

---

## 6. 接入真实微信（上线前流程）

1. **小程序主体与配置**
   - 在微信公众平台注册/认证小程序（按当前平台要求完成主体、类目与备案），取得 AppID/AppSecret。
   - 把 `miniprogram/project.config.json` 的 `appid` 改为真实 AppID（`touristappid` 仅用于无 AppID 的游客模式）。
   - 配置服务器域名：`request`、`downloadFile`（头像远程图、官方小程序码获取等）、`uploadFile`（如后续改用文件上传）、`socket`（`wss://你的域名`）。所有域名必须为 HTTPS/WSS 或平台允许的本地调试地址。
2. **服务端上线**
   - 部署到一个有公网 HTTPS 的进程/容器，反向代理需支持 WebSocket Upgrade（`/ws`）和 `/uploads/` 静态文件。
   - 在服务端 `.env` 中设置：`DEV_MODE=false`、`HOST=0.0.0.0`、`PORT=3000`、`PUBLIC_BASE_URL=https://你的域名`、`WECHAT_APPID=...`、`WECHAT_SECRET=...`、`WECHAT_ENV_VERSION=release`。
   - 确认 `server/src/wechat.js` 中的 API 调用符合当前微信服务端接口版本，并核对 `msgSecCheck` 场景值与返回码。
3. **小程序端配置**
   - 修改 `miniprogram/config.js`：`apiBase` 改为 HTTPS 域名，`devLogin` 改为 `false`。
   - 在微信开发者工具中导入 `shake-party/miniprogram`，先用模拟器走通：登录 → 首页 → 创建活动 → 生成官方小程序码 → 另一账号扫码/输入房间码加入 → 抽奖 → 小游戏。
   - 用真机预览/体验版验证：昵称输入、头像选择/拒绝、Canvas 排版、倒计时误差、摇动阈值与冷却、切后台再回来、弱网重连、iOS/Android 差异。
4. **官方小程序码**
   - 只有服务端 `DEV_MODE=false` 且 AppID/Secret 可用时，主持台的 `/api/rooms/:id/qrcode` 才调用微信 `getUnlimitedQRCode`（默认 `check_path=release`，页面 `pages/join/join`，`scene=房间码`，`env_version` 来自 `WECHAT_ENV_VERSION`）。
   - **必须先在微信公众平台发布包含 `pages/join/join` 的对应版本**；开发/体验阶段可把 `WECHAT_ENV_VERSION` 改为 `trial`/`develop`，否则微信接口会拒绝或扫码无法命中页面。
   - 生成结果在内存缓存；重置房间码后前端会重新生成。

### 开发模式与正式模式对照

| | 本地开发（默认） | 正式微信 |
| --- | --- | --- |
| 登录 | `dev-login` 本地 `devId` | 小程序 `wx.login` → 服务端 `code2Session` |
| 二维码 | 普通二维码，指向 `/demo/?room=CODE` 网页 | 官方小程序码，指向 `pages/join/join?scene=CODE` |
| 演示端 | 可完整使用 | 仍可保留作为大屏/主持台备用，但登录需走正式流程或另行接入 |
| 内容安全 | 不调用 | 加入/修改昵称时调用 `msgSecCheck`（详见代码） |
| 域名校验 | 开发者工具可关闭 | 必须配置合法 HTTPS/WSS 域名 |

---

## 7. 数据模型与主要接口（速查）

SQLite 表：`users`、`sessions`、`rooms`、`room_members`、`prizes`、`draws`、`draw_candidates`、`games`、`game_participants`、`audit_logs`、`idempotency_keys`。

主要接口（均以 `/api` 开头，除认证、预览、健康检查外需要 `Authorization: Bearer <token>`）：

- 认证：`POST /auth/dev-login`、`POST /auth/wx-login`、`GET /me`、`GET /me/rooms`、`GET /me/records`
- 房间：`POST /rooms`、`GET /rooms/:id/state`、`PATCH /rooms/:id`、`POST /rooms/:id/open`、`POST /rooms/:id/end`、`POST /rooms/:id/reset-code`、`GET /rooms/:id/results`、`GET /rooms/:id/qrcode`
- 入场：`GET /rooms/code/:code/preview`、`POST /rooms/code/:code/join`、`PATCH /rooms/:id/me`、`DELETE /rooms/:id/members/:memberId`
- 奖品与抽奖：`POST /rooms/:id/prizes`、`DELETE /prizes/:id`、`POST /rooms/:id/draws`、`POST /draws/:id/void`
- 小游戏：`POST /rooms/:id/games`、`GET /games/:id`、`POST /games/:id/join`、`POST /games/:id/leave`、`POST /games/:id/start`、`POST /games/:id/cancel`
- 实时：`POST /realtime/ticket` → `GET /ws?ticket=...`（WebSocket）
- 其他：`POST /media/avatar`、`GET /health`

WebSocket 帧格式：`{ v: 1, type, seq, ts, payload }`；客户端发送 `{ type: "ping" }` 或 `{ type: "game.input", payload: { gameId, seq, count } }`。

---

## 8. 已知边界与上线前清单

这是可运行的 MVP，不是生产完备系统。上线前请至少处理：

- **小程序真机验收未完成**：本机没有微信开发者工具；WXML/WXSS、Canvas 2D（转盘/赛马/松树）、`canvas.createImage` 加载远程头像、`wx.request` 到本地 IP 的调试域名设置、`chooseAvatar` 临时文件读取与 mime 推断都需要在真实环境逐项验证。加速度计的阈值/冷却只是初版参数，必须用目标机型（尤其 iOS 与低端 Android）调参。
- **单进程架构**：SQLite + 进程内 `RoomHub` / `GameEngine` / 定时器只支持单实例。水平扩展需要把房间事件、ticket、游戏输入、抽奖调度迁移到 Redis 等共享存储/消息总线；数据层按方案迁移到 MySQL 等。进程崩溃后，代码会从数据库恢复进行中的抽奖与游戏，但 WebSocket 连接需客户端重连。
- **安全与内容**：头像只校验格式/大小，**没有**做图片压缩、EXIF 清除、人工/机审；昵称在开发模式不审核，仅在真实微信模式下调用 `msgSecCheck`。正式运营需补齐隐私政策、用户协议、未成年人保护、数据删除、举报与审核机制、访问日志与审计。官方 `msgSecCheck` 的返回码与场景值需按当前平台文档核对。
- **登录与会话**：开发登录不具真实身份；会话/令牌存储与过期策略为 MVP 简化实现，正式上线应评估 HttpOnly cookie / 刷新令牌 / 账号封禁等。`ALLOW_SELF_HOST=true` 只适合演示，正式运营应关闭并建立主持人授权流程。
- **网络与协议**：本地演示用 HTTP/WS；正式环境必须 HTTPS/WSS，并配置反向代理 WebSocket、上传文件上限、跨域与防火墙。微信合法域名/备案不由代码自动完成。
- **小程序头像上传载荷**：当前原生小程序通过 `wx.request` 将头像以 base64 data URL 提交（后端上限 5MB）。真实高分辨率头像可能受请求体/内存限制，建议上线前改为 `wx.uploadFile` 或先压缩到 256×256。`wx.getImageInfo` 的 `type` 推断 mime 也需真机验证。
- **浏览器摇动**：Web 演示端提供点按加速作为主要/保底方式；DeviceMotion 在 iOS 上需 HTTPS+用户授权且兼容性有限，不适合作为唯一输入。小程序端有加速度计，但仍需真机阈值验收。
- **运营能力**：未包含后台管理、支付、奖品发货、风控报表、多语言、大屏独立端等；删除了基础 CRUD 外的运营工作流。
- **E2E 环境**：浏览器 E2E 依赖外部 Chrome/Edge 的 CDP 端口与已启动的演示服务；在不允许 Node 直接拉起浏览器的受限环境里，用单独的 Edge 进程与 `--single-process` 启动。`tests/e2e.mjs` 的截图断言只覆盖演示端，不覆盖小程序。

---

## 9. 备注

- 原始产品方案：`../摇摇派对方案/摇摇派对-互动小程序方案-V1.0.docx`（及 PDF）。
- 界面配色：松林绿 / 暖金 / 珊瑚红；字体使用系统字体回退。
- 所有截图来自 `docs/screenshots/`，由 `tests/e2e.mjs` 在真实浏览器中生成；不是效果图。
