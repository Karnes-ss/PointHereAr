<h1 align="center"><img src="public/brand/wordmark.svg" width="360" alt="PointHereAr" /></h1>

<h2 align="center">在线体验 · <a href="https://ar.tingyangxie.com">https://ar.tingyangxie.com</a></h2>

<p align="center"><strong>看见对方的画面，指出具体位置。</strong><br />在浏览器里定格手机画面，点一下，让 AR 箭头指向实物。</p>

<p align="center">
  <a href="docs/assets/demo.mp4?raw=true">完整演示 · 1:06</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#工作原理">工作原理</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <a href="docs/assets/demo.mp4?raw=true">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/still.webp" />
      <img src="docs/assets/demo.webp" width="100%" alt="观看者圈出路由器的两个接口，再标出电路板上的元件。右侧手机画面同步显示蓝色箭头。" />
    </picture>
  </a>
  <br />
  <sub>左侧为观看端，右侧为拍摄手机。点击预览查看完整无声录屏（MP4，7.5 MB）。</sub>
</p>

## 网线该插哪个口？

1. 在手机上选择 *Share my camera*，把链接或房间码发给对方。只有创建房间的人需要账号。拍摄者同意共享后，观看者才能看到画面。
2. 观看者用电脑或另一部手机点击 *Freeze* 定格画面，再用 *Arrow* 点选网口，或用 *Draw* 把它圈出来。此时手机仍在跟踪现场。
3. 缓慢移动手机，观察蓝色箭头是否仍指向同一个网口。如果箭头漂移，试着把接口旁的文字或边缘也拍进去，再重新标注。

默认最多有三名观看者可以和拍摄者通话，同一时间只有一人能标注。拍摄者同意首位观看者加入后，其他访客默认可直接进入，也可以改为逐人确认。

## 快速开始

使用 Node.js 24。开发服务默认只接受本机连接。

```bash
git clone https://github.com/Karnes-ss/PointHereAr.git
cd PointHereAr
cp .env.example .env    # PowerShell: Copy-Item .env.example .env
npm ci
npm run dev
```

打开 [localhost:5173](http://localhost:5173) 注册。要从电脑发起指导，选择 *Create room → Watch & annotate*。本机地址只能在运行服务的电脑上使用。手机加入时，请先按下表设置网络。

| 试用方式 | 操作 |
| --- | --- |
| 一台电脑，两个窗口 | 在第一个窗口打开[模拟拍摄端](http://localhost:5173/phone.html?simulate=1)，在第二个窗口用房间码加入。可以测试交互，无法验证真实空间跟踪。 |
| 手机和电脑连接同一 Wi-Fi | 安装 OpenSSL，停止原来的开发服务，运行 `npm run dev:mobile`。在电脑打开[真机设置页](http://localhost:5173/mobile-setup)，手机核对并信任本地证书后扫码。 |
| 两台设备位于不同网络 | 用 `npm run dev:tunnel` 生成临时公网地址。若设备无法直连，还需[配置 TURN 中继](docs/engineering/部署文档.md)。 |

## 工作原理

![手机和观看端通过 WebRTC 传输音视频，双方通过 Node.js 的 WebSocket 服务交换房间事件和标注指令。](docs/assets/session.svg)

### 音视频传输

 手机将相机画面和已绘制的标注合成视频，通过 WebRTC 直连或使用临时凭据经 coturn 中继。房间服务器在转发消息前检查成员身份、共享授权和标注权。

### 从点击位置到三维箭头

 假设画面宽 800、高 600 像素，点击位置为 (320, 360)，预览图与参考帧一致。观看端将点击位置换算为宽高比例，连同帧编号一起发送。

```json
{"type":"annotate","id":"F1","x":0.4,"y":0.6}
```

[观看端](src/client/expert/freeze.js)会先匹配预览图与手机返回的参考帧。[手机端](src/client/phone/markers.js)检查帧编号是否有效，并根据镜头移动修正位置。8th Wall 通过命中测试找出三维坐标，Three.js 绘制箭头，再利用[附近的视觉特征点](src/client/ar/feature-anchor.js)修正漂移。

### 断线恢复

 [媒体模块](src/client/phone/media.js)先尝试 ICE 重启，失败后再重建连接。若 WebSocket 仍可用，观看者能收到低帧率图片，但此时没有语音。房间保留五分钟的重新加入时间。

<details>
<summary>技术栈与源码目录</summary>

| 部分 | 技术 |
| --- | --- |
| 页面 | Next.js 16（Pages Router）、React 19、TypeScript |
| 服务 | Node.js 24 自定义服务 `server.js`、`ws`、`node:sqlite` |
| 音视频 | WebRTC，STUN/TURN 由 coturn 提供 |
| AR | 8th Wall 引擎（从 jsDelivr 加载，固定 1.0.0）、Three.js |
| 测试 | Playwright、Node 断言脚本、GitHub Actions |
| 部署 | Docker Compose：应用、Caddy（HTTPS）、coturn |

```
src/
  pages/        Next.js 页面和页面样式
  components/   共用界面、品牌和条款组件
  client/
    phone/      拍摄端、AR 相机和媒体发送
    expert/     观看端、标注和语音
    ar/         特征锚点、帧匹配和笔迹投影
    shared/     WebRTC、房间连接和邀请链接
  shared/       浏览器与服务端共用的 WebSocket 协议
  lib/          会话与界面工具
  locales/      命令行和移动端语言资源
  styles/       全局样式和 Tailwind
  types/        类型声明
public/         共用品牌资源和产品截图
server/         房间、HTTP 接口、SQLite 账号库与 TURN 凭据
server.js       Next.js 和 WebSocket 服务入口
tests/          单元、集成、端到端与性能测试
scripts/        测试运行器、本地开发和管理命令
deploy/         Caddy、coturn 和健康检查
docs/           产品文档、工程指南、报告与原始测试记录
```

[查看项目文档目录](docs/README.md)

</details>

## 测试与设备限制

[![CI](https://github.com/Karnes-ss/PointHereAr/actions/workflows/ci.yml/badge.svg)](https://github.com/Karnes-ss/PointHereAr/actions/workflows/ci.yml)

课程答辩记录的结果为黑盒检查 113/113、白盒测试 150/150、集成检查 36/36。另有 [12 月的 42 组生产模式复测](docs/testing/2026-12-13-retest/README.md)和[恢复直播延迟实验](docs/testing/2026-12-13-resume/README.md)。延迟实验使用本机 WebRTC 回环，数据不能直接代表公网通话延迟。

拍摄端建议使用 iPhone Safari 或 Android Chrome。应用内置浏览器可能限制相机或麦克风。真机测试中曾出现纯色表面标注漂移、持续使用发热及多人同时操作时偶发画面卡住。

<details>
<summary>本地测试与持续集成命令</summary>

```bash
npm test                          # 启动独立测试服务，依次运行全部已注册测试组
npm test -- --only=rooms,invite   # 只运行指定的几组（名称不带 test:）
npm run build && npm test -- --prod   # 用生产构建运行
npx tsc --noEmit -p .             # 类型检查
```

- 首次运行浏览器测试前执行 `npx playwright install chromium`。也可以用环境变量 `PW_EXECUTABLE` 指向本机的 Chrome 或 Edge。
- `npm test` 会自己启动开发服务，运行前先停掉 `npm run dev`，两者会争用 Next.js 的开发锁。不想停可以改用 `--prod`。
- 每次推送后，GitHub Actions 在 Linux / Node 24 上运行类型检查、构建和全部生产模式测试。

</details>

## 配置与部署

[部署文档](docs/engineering/部署文档.md)介绍如何运行应用、Caddy HTTPS 反向代理和 coturn 中继。参考[配置示例](.env.example)配置邀请地址和中继凭据。重启服务会结束所有进行中的房间，持久化保存的 SQLite 账号和登录会话仍然保留。

<details>
<summary>环境变量与默认值</summary>

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | `5173` / `127.0.0.1` | 监听端口和地址 |
| `PUBLIC_BASE_URL` | 空 | 邀请链接使用的公网 HTTPS 地址。不填时用当前页面地址，在 `localhost` 上会拒绝复制别人打不开的本地链接 |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | STUN 地址，逗号分隔 |
| `TURN_URLS` | 空 | TURN 地址，逗号分隔。用于设备无法直连的情况 |
| `TURN_SECRET` / `TURN_TTL` | 空 / `86400` | coturn 共享密钥，每个浏览器拿到各自的临时凭据（推荐） |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | 空 | 固定 TURN 账号，与 `TURN_SECRET` 二选一 |
| `TRUST_PROXY` | 空 | 只有放在自己的反向代理后面时才设为 `1`，此时读取 `X-Forwarded-For` 最右一项和 `X-Forwarded-Proto` |
| `DATABASE_FILE` | `data/pointhere.db` | SQLite 账号库位置 |
| `MAX_ROOMS_PER_USER` | `3` | 每个账号同时未结束的房间数 |
| `MAX_VIEWERS` | `3` | 每个房间的观看者上限 |
| `ANNOTATION_IDLE_MS` | `60000` | 标注权无操作后自动释放的时间 |
| `INVITE_LIFETIME_MS` | `900000` | 第一位观看者获准前，邀请的有效期 |
| `TEMP_PASSWORD_TTL_MS` | `86400000` | 管理员重置的临时密码有效期 |
| `PUBLIC_IP` / `PUBLIC_HOST` / `ALERT_URL` | 空 | 仅 Docker 部署使用，见[部署文档](docs/engineering/部署文档.md) |

</details>

<details>
<summary>生产构建、管理员账号与 Docker Compose</summary>

```bash
npm run build
NODE_ENV=production npm start   # PowerShell：$env:NODE_ENV='production'; npm start
```

创建管理员时，运行 `npm run admin:create -- <用户名>`，按提示输入两次密码（不回显）。登录该账号后，首页右上角会出现 *Dashboard* 入口。

```bash
# 仅首次部署时在 /opt/pointhere 中创建 .env
printf 'PUBLIC_IP=<公网 IP>\nPUBLIC_HOST=\nTURN_SECRET=%s\nALERT_URL=https://ntfy.sh/<主题>\n' "$(openssl rand -hex 32)" >> .env
# 如需域名访问，启动前在 .env 中填写 PUBLIC_HOST。
docker compose up -d --build

# 更新（会结束进行中的房间）
git pull --ff-only && docker compose up -d --build
```

防火墙端口、域名解析、证书、巡检告警和 TURN 验证等完整步骤见[部署文档](docs/engineering/部署文档.md)。

</details>

## 项目资料

可以从[技术框架](docs/engineering/技术框架.md)、[接口与消息格式](docs/engineering/接口文档.md)或[性能优化报告](docs/reports/性能优化报告-2026-12-12.md)开始阅读。

<details>
<summary>需求、开发记录与历次测试报告</summary>

| 文档 | 内容 |
| --- | --- |
| [需求文档](docs/product/需求文档.md) | 需求基线和实现状态 |
| [需求调研](docs/product/需求调研.md) | 用户场景与市场观察 |
| [功能文档](docs/product/功能文档.md) | 交互规则和各功能的细节 |
| [技术框架](docs/engineering/技术框架.md) | 架构图、数据流、模块说明 |
| [接口文档](docs/engineering/接口文档.md) | HTTP 接口、WebSocket 消息、页面列表 |
| [部署文档](docs/engineering/部署文档.md) | 服务器部署、更新、TURN 验证 |
| [开发任务](docs/course/开发任务.md) | 任务、提交与测试的对应关系 |
| [答辩分工](docs/course/答辩分工.md) | 课程答辩的分工与讲解安排 |
| [黑盒与白盒测试](docs/reports/测试报告-2026-11-12.md) | 测试截图、断言与复现步骤 |
| [联合测试](docs/reports/联合测试报告-2026-11-12.md) | 跨模块验证及后续失败记录 |
| [联合测试问题](docs/reports/联合测试问题记录-2026-11-12.md) | 失败断言和问题记录 |
| [联合验收清单](docs/reports/联合测试清单与待验收项.md) | 待验收项目与覆盖范围 |
| [黑盒补充测试](docs/reports/黑盒测试补充报告-2026-11-12.md) | 边界场景与补测结果 |
| [真机验收](docs/reports/黑盒补充用例与真机验收.md) | 补充用例和设备检查 |
| [白盒测试](docs/reports/白盒测试报告-2026-11-12.md) | 覆盖率和测试结果 |
| [完整测试与手工验收](docs/reports/完整测试报告与手工验收清单-2026-11-15.md) | 汇总结果、已知失败和人工检查 |
| [补充测试](docs/reports/测试补充报告-2026-11-15.md) | 白盒补测与回归结果 |
| [移动端修复与回归](docs/testing/2026-11-13-mobile-fixes.md) | 相机控制、重新入房与邀请角色 |
| [交互问题审查](docs/testing/2026-11-13-interaction-audit.md) | 角色选择、授权和恢复操作 |

</details>

## 许可

本仓库暂未提供开源许可证。8th Wall 的 SLAM 引擎是[单独授权的闭源二进制](https://8thwall.org/docs/open-source)，遵循其自身条款。
