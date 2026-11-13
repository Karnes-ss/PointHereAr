# PointHereAr

[English](README.md) | **简体中文**

[![CI](https://github.com/Karnes-ss/PointHereAr/actions/workflows/ci.yml/badge.svg)](https://github.com/Karnes-ss/PointHereAr/actions/workflows/ci.yml)

**在浏览器里远程指导：对方用手机拍现场，你暂停画面点一下，箭头就钉在实物上。**

一方用手机共享摄像头，其他人在手机或电脑上看实时画面、语音沟通，并在画面上放箭头、画线；手机移动时，箭头会尽量停在对应的实物上。所有人只需要浏览器，不用装 App，受邀者也不用注册。适合亲友远程帮忙、商品安装指导和售后排障。

在线体验：<https://45.77.32.69>（界面为英文）

<p align="center">
  <img src="public/showcase/viewer.webp" alt="电脑端：暂停画面后在螺丝上放了箭头" width="62%" />
  <img src="public/showcase/phone-arrow.webp" alt="手机端：同一个箭头出现在实时画面里" width="22%" />
</p>
<p align="center"><sub>截图来自桌面模拟模式</sub></p>

## 功能

- **共享摄像头**：手机打开 AR 相机，求助者点同意后才开始共享；音视频走 WebRTC，不录制。
- **暂停与标注**：观看者暂停画面，点一下放箭头，或用画笔画线；标注实时出现在手机画面上，大小按距离自动调整。
- **空间定位**：基于 8th Wall SLAM，箭头锚定在附近的特征点上，手机移动时停在实物上；跟踪不稳时会提示，不显示错位的标注。
- **多人观看**：一部手机最多 3 名观看者，同一时间只有一人标注；求助者同意第一位后，其余人直接加入（也可改为逐个同意）。
- **免注册加入**：发起者需要账号；受邀者打开链接或输入房间码即可加入，系统按设备自动判断是拍摄还是观看。
- **断线恢复**：网络中断后 5 分钟内自动重连，恢复音视频和已有标注；跨网络时通过自建 TURN 中继转发。
- **账号与后台**：注册、登录、改密、自助注销；管理员后台可停用账号、重置密码、结束房间。

## 工作原理

```mermaid
flowchart LR
  Phone["手机（拍摄端）<br/>8th Wall + Three.js"]
  Viewer["手机或电脑（观看端）"]
  subgraph Server["Node.js 服务 server.js"]
    Pages["Next.js 页面"]
    API["HTTP 接口 + SQLite 账号"]
    Rooms["WebSocket 房间"]
  end
  Phone <-->|"信令、暂停、标注"| Rooms
  Viewer <-->|"信令、暂停、标注"| Rooms
  Phone <-.->|"WebRTC 音视频（直连或经 coturn 中继）"| Viewer
```

1. 手机运行 8th Wall 的 SLAM，一边识别周围环境，一边把相机画面通过 WebRTC 发给观看者。
2. 观看者暂停时，手机发回一张清晰的暂停画面；观看者在上面点的位置发回手机。
3. 手机把这个位置对应到 AR 空间里，做命中测试，把三维箭头锚定到附近的特征点上，然后把结果同步给所有人。

架构图、数据流和模块划分见[技术框架](docs/技术框架.md)。

## 技术栈

| 部分 | 技术 |
| --- | --- |
| 页面 | Next.js 16（Pages Router）、React 19、TypeScript |
| 服务 | Node.js 24 自定义服务 `server.js`、`ws`、`node:sqlite` |
| 音视频 | WebRTC；STUN/TURN 由 coturn 提供 |
| AR | 8th Wall 引擎（从 jsDelivr 加载，固定 1.0.0）、Three.js |
| 测试 | Playwright、Node 断言脚本、GitHub Actions |
| 部署 | Docker Compose：应用、Caddy（HTTPS）、coturn |

## 快速开始

需要 Node.js 24。

```bash
git clone https://github.com/Karnes-ss/PointHereAr.git
cd PointHereAr
cp .env.example .env        # Windows PowerShell：Copy-Item .env.example .env
npm install
npm run dev
```

打开 <http://localhost:5173>，注册一个账号：

- 点 **Create room** 后明确选择 **Share my camera**（手机拍摄）或 **Watch & annotate**（手机、电脑均可观看和标注）；
- 在手机上点 **Share my camera** 开房间，把邀请链接发给观看的人；
- 手头没有手机时，可以打开 <http://localhost:5173/phone.html?simulate=1> 用桌面模拟调试界面（不能验证空间跟踪）。

**用真手机测试**：手机浏览器只允许 HTTPS 页面使用摄像头，局域网的 `http://` 地址不行。临时测试可以用 `cloudflared tunnel --url http://localhost:5173` 拿到一个 HTTPS 地址，填进 `.env` 的 `PUBLIC_BASE_URL` 后重启。手机和电脑不在同一个网络时还需要 TURN，详见[部署文档](docs/部署文档.md#不同网络测试不部署服务器时)。

**生产模式**：

```bash
npm run build
NODE_ENV=production npm start   # PowerShell：$env:NODE_ENV='production'; npm start
```

**创建管理员**：`npm run admin:create -- <用户名>`，按提示输入两次密码（不回显）。用这个账号登录后，首页右上角会出现 **Dashboard** 入口。

## 配置

所有配置都通过环境变量设置，本地开发写在 `.env` 里（`npm run dev` 和 `npm start` 会自动读取）。完整说明见 [`.env.example`](.env.example)。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | `5173` / `127.0.0.1` | 监听端口和地址 |
| `PUBLIC_BASE_URL` | 空 | 邀请链接使用的公网 HTTPS 地址；不填时用当前页面地址，在 `localhost` 上会拒绝复制别人打不开的本地链接 |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | STUN 地址，逗号分隔 |
| `TURN_URLS` | 空 | TURN 地址，逗号分隔；跨网络通话需要 |
| `TURN_SECRET` / `TURN_TTL` | 空 / `86400` | coturn 共享密钥，每个浏览器拿到各自的临时凭据（推荐） |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | 空 | 固定 TURN 账号，与 `TURN_SECRET` 二选一 |
| `TRUST_PROXY` | 空 | 只有放在自己的反向代理后面时才设为 `1`，此时读取 `X-Forwarded-For` 最右一项和 `X-Forwarded-Proto` |
| `DATABASE_FILE` | `data/pointhere.db` | SQLite 账号库位置 |
| `MAX_ROOMS_PER_USER` | `3` | 每个账号同时未结束的房间数 |
| `MAX_VIEWERS` | `3` | 每个房间的观看者上限 |
| `ANNOTATION_IDLE_MS` | `60000` | 标注权无操作后自动释放的时间 |
| `INVITE_LIFETIME_MS` | `900000` | 第一位观看者获准前，邀请的有效期 |
| `TEMP_PASSWORD_TTL_MS` | `86400000` | 管理员重置的临时密码有效期 |
| `PUBLIC_IP` / `ALERT_URL` | 空 | 仅 Docker 部署使用，见[部署文档](docs/部署文档.md) |

## 测试

```bash
npm test                          # 启动独立测试服务，依次运行全部已注册测试组
npm test -- --only=rooms,invite   # 只运行指定的几组（名称不带 test:）
npm run build && npm test -- --prod   # 用生产构建运行
npx tsc --noEmit -p .             # 类型检查
```

- 首次运行浏览器测试前执行 `npx playwright install chromium`；也可以用环境变量 `PW_EXECUTABLE` 指向本机的 Chrome 或 Edge。
- `npm test` 会自己启动开发服务，运行前先停掉 `npm run dev`，两者会争用 Next.js 的开发锁；不想停可以改用 `--prod`。
- 每次推送后，GitHub Actions 在 Linux / Node 24 上运行类型检查、构建和全部生产模式测试。

测试分为白盒（单元）、集成、黑盒（端到端）三类，说明见[答辩分工](docs/答辩分工.md)，各任务与测试文件的对应关系见[开发任务](docs/开发任务.md)。

## 部署

生产环境用 Docker Compose 运行三个容器：应用、Caddy（自动申请 Let's Encrypt IP 证书）和 coturn（TURN 中继）。当前部署在新加坡 Vultr 的 Ubuntu 24.04 上，使用固定公网 IP，没有域名。

```bash
# 服务器上，代码放在 /opt/pointhere
printf 'PUBLIC_IP=<公网 IP>\nTURN_SECRET=%s\nALERT_URL=https://ntfy.sh/<主题>\n' "$(openssl rand -hex 32)" > .env
docker compose up -d --build

# 更新（会结束进行中的房间）
git pull && docker compose up -d --build
```

防火墙端口、部署密钥、证书、巡检告警和 TURN 验证等完整步骤见[部署文档](docs/部署文档.md)。

## 项目结构

```
pages/          Next.js 页面：首页、登录注册、账号、拍摄端、观看端、后台、条款
components/     页面共用组件：房间码表单、条款页面、微信提示等
lib/            前端会话工具
src/            浏览器端逻辑
  phone/        拍摄端：相机与 AR、暂停、标注、媒体、界面
  expert/       观看端：大厅、画面、标注、成员、语音、缩放
  protocol.js   WebSocket 消息类型（前后端共用）
server/         房间（WebSocket）、HTTP 接口、账号（SQLite）、TURN 凭据
server.js       入口：同一个端口提供页面、接口和 WebSocket
tests/          Node 与 Playwright 测试
scripts/        测试运行器、创建管理员、TURN 测试凭据
deploy/         Caddy、coturn 配置和巡检脚本
docs/           项目文档
```

## 文档

| 文档 | 内容 |
| --- | --- |
| [需求文档](docs/需求文档.md) | 需求基线和实现状态 |
| [需求调研](docs/需求调研.md) | 用户场景与市场观察 |
| [功能文档](docs/功能文档.md) | 交互规则和各功能的细节 |
| [技术框架](docs/技术框架.md) | 架构图、数据流、模块说明 |
| [接口文档](docs/接口文档.md) | HTTP 接口、WebSocket 消息、页面列表 |
| [部署文档](docs/部署文档.md) | 服务器部署、更新、TURN 验证 |
| [开发任务](docs/开发任务.md) | 任务、提交与测试的对应关系 |
| [答辩分工](docs/答辩分工.md) | 课程答辩的分工与讲解安排 |

## 已知限制

- 房间只保存在服务器内存里，服务重启或更新会结束进行中的房间；账号数据保存在 SQLite，不受影响。
- 空间定位依赖 8th Wall 的 SLAM 引擎，在白墙、纯色桌面这类纹理少的地方，箭头可能漂移。
- AR 相机需要兼容的手机浏览器（iPhone 用 Safari，Android 用 Chrome）；电脑只能当观看端。微信内置浏览器里摄像头和语音可能不可用，页面会提示用浏览器打开。
- 网络打不通时，画面可以退回低帧率的图片预览，但语音没有后备通道。

## 许可

私有项目，暂未开源。8th Wall 的 SLAM 引擎是[单独授权的闭源二进制](https://8thwall.org/docs/open-source)，遵循其自身条款。
