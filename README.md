# PointHereAr

浏览器远程指导原型：一端用手机展示实物，另一端通过语音、实时视频和空间标注指出操作位置。面向亲友互助和实体商品安装、售后；真实 AR 定位效果仍需手机实测。

前端页面已迁至 React、Next.js 和 TypeScript，并配置 Tailwind CSS 与 shadcn/ui 按钮基础组件。Node.js 自定义服务器承载页面与 WebSocket 房间；部署时须运行本项目的 `server.js`。现有 AR、WebRTC 和标注逻辑仍是 JavaScript。页面入口为 `/`、`/phone`、`/expert`，旧邀请链接中的 `.html` 路径继续可用。

界面采用“日光”风格：白底和浅灰底、只有按钮是圆的、标注统一为钴蓝 `#2f5cff`。电脑端创建房间后显示二维码和邀请链接，对方允许共享后切到全屏；竖拍画面两侧用模糊画面铺满。浮在相机画面上的提示条按背后亮度自动切换浅色或深色玻璃（`src/glass-tone.js`）。样式写在 `src/style.css`，shadcn/ui 颜色令牌在 `src/tailwind.css`。

## 当前 demo

- **账号**：发起者在任一端创建房间都要先注册登录；受邀者在任一端打开链接或输入房间码均免登录。账号保存在 `data/pointhere.db`（SQLite，可用 `DATABASE_FILE` 改路径），密码用 scrypt 加盐散列；同一 IP 对同一用户名连续输错 5 次锁 10 分钟。
- **邀请**：任一端可以先创建房间。电脑端邀请卡片显示二维码、房间码、复制链接、三步进度和失效倒计时（默认 15 分钟，可用 `INVITE_LIFETIME_MS` 调整），过期后可重新创建。同一 IP 连续输错房间码 10 次锁 10 分钟。
- **同意共享**：相机端**允许共享后**才转发音视频和标注消息。同意页列出对方能做的三件事，相机未开时显示“相机未开启”占位；同意页称呼发起者的用户名。
- **会话**：WebRTC 传输相机画面和双方语音，双方可静音。电脑端进入全屏，竖拍画面两侧用模糊画面铺满，右上可切换浏览器全屏；连接失败或 15 秒未接通时两端显示“重新连接”。WebRTC 视频失败时退回低帧率图片预览，**语音没有图片中继后备**。
- **标注**：标注端点“暂停画面”后放置或拖动箭头、画线及撤销，双方可清除标注；相机端画面保持实时。新放的箭头会落下回弹。手机当标注端时可双指缩放、移动暂停的画面，标注坐标不受影响。
- **空间定位**：手机端用 8th Wall World Tracking 和 Three.js 尝试将标注放在静止实物附近。暂停后轻微手抖会先尝试画面对齐；跟踪短暂波动时，标注等待约 1.8 秒恢复后自动放置；镜头明显移开、目标离开画面或手机页面在后台时，会提示原因并请对方重新暂停画面。无纹理表面无法可靠对齐，标注位置应由双方核对。
- **断线与结束**：房间保存在服务器内存，服务器重启后失效；断网后两端在 5 分钟内自动重连，恢复画面、语音和已有标注。求助者结束后房间失效，手机停止相机和麦克风。
- **管理员后台**：查看账号与房间元数据、停用账号、重置密码及结束房间，不接入音视频。

## 本地运行

已用 Node.js 24 验证。仓库提供 [`.env.example`](./.env.example)；首次运行先复制为 `.env`，按需填写 TURN，启动命令会自动读取。真实凭据只写在 `.env`。

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

主要配置：`PORT` 是应用端口，`HOST` 是监听地址；`STUN_URLS` 可留默认值。跨网络通话需要同时填写 `TURN_URLS`、`TURN_USERNAME`、`TURN_CREDENTIAL`，缺少其中一项时服务会明确报错。

正式启动前先运行 `npm run build`，再把运行环境中的 `NODE_ENV` 设为 `production` 并执行 `npm run start`。放进 Docker 时将 `HOST` 设为 `0.0.0.0`；公网入口仍需 HTTPS 反向代理。

```powershell
npm run build
$env:NODE_ENV='production'
npm run start
```

打开 `http://localhost:5173/`，先注册一个账号。用手机点“手机打开相机”会创建房间，可把邀请链接发给要查看画面的人；在电脑上点“创建房间”会显示邀请卡片，让对方用手机扫码或打开链接。被邀请的一方不用登录。受邀相机端只需点“允许共享并打开相机”，页面会请求相机和麦克风权限；标注端可点“开启语音”授权麦克风。浏览器若已记住授权，可能不会再次弹窗，以页面上的麦克风状态为准。

**当前标注权限：**每个房间各有一个相机端和标注端。只有标注端能新增、拖动或撤销箭头和线；双方都能清除标注。进入哪一端由打开的页面或邀请链接决定，和设备、账号身份无关。相机端也能标注、双方同时标注是否要做，记录在[功能文档](./docs/功能文档.md)的待讨论项中。

真实空间 AR 相机请用兼容手机：iPhone 优先 Safari，Android 优先 Chrome，并允许 HTTPS 页面使用相机和麦克风。**电脑打开相机页时，房间码和麦克风可能正常，但 AR 相机无法启动；这不代表房间创建失败。**电脑可创建房间、查看和标注，请把相机邀请链接发到手机。

手机若一直停在“正在打开相机…”，请检查相机权限、其他页面是否占用相机和浏览器兼容性；页面约 25 秒后会提示失败。桌面模拟仅供测试时用 `phone.html?simulate=1` 启用，不能验证真实空间跟踪。

## 管理员与忘记密码

创建独立管理员：`npm run admin:create -- <用户名>`，然后交互输入两次密码（输入不回显）。用户名规则同注册，已存在用户名不会被覆盖或提升权限。管理员通过 `/login?next=/admin` 登录后进入后台，查看用户或房间，执行停用/启用、重置密码、结束房间操作。

忘记密码由管理员重置。后台生成的12位临时密码仅显示一次，请当面或私信告知用户；有效24小时、只能成功登录一次，重置时所有旧登录会话失效。用户登录后会先进入“设置新密码”，完成后回到原页面；新密码不能与临时密码相同。数据库只存密码哈希。测试可用 `TEMP_PASSWORD_TTL_MS` 缩短有效期，实际默认86400000毫秒。

## 不同网络测试

可用公网 HTTPS 域名部署，或用 [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) 临时测试：保持 `npm run dev` 运行，另开终端执行：

```powershell
cloudflared tunnel --url http://localhost:5173
```

把终端显示的 `https://…trycloudflare.com` 地址填入 `.env` 的 `PUBLIC_BASE_URL`，重启 `npm run dev` 并新建房间。此后即使在 `localhost` 页面点击“复制邀请链接”，复制的也是公网 HTTPS 地址；未配置公网入口时，页面会阻止复制无法供别人打开的本地链接。每次临时隧道地址变化后都要更新该配置。也可以直接从公网地址打开首页。临时链接在隧道进程停止后失效。

WebRTC 跨网络语音与视频需要可用的 TURN 服务；仅靠公共 STUN 不能保证连通。可在 `.env` 中填写 TURN 地址和凭据，也可由部署环境直接提供同名变量。当前仓库不包含 TURN 服务；没有 TURN 时，复杂 NAT 下可能只剩低帧率画面，语音可能无法接通。

## 验证与文档

单元测试可直接执行 `npm run test:anchors`、`npm run test:alignment`、`npm run test:stroke`。服务器运行时可执行 `npm run test:accounts`、`npm run test:invite`、`npm run test:camera`、`npm run test:ar-startup`、`npm run test:smoke` 、`npm run test:rooms`、`npm run test:reconnect`、`npm run test:touch-zoom`、`npm run test:admin`、`npm run test:admin-ui`、`npm run test:media-retry`、`npm run test:details` 和 `npm run test:freeze`；再执行 `npm run build` 检查打包。浏览器测试当前使用本机 Microsoft Edge。

第一版目标与尚未实现的功能见[需求文档](./docs/需求文档.md)、[功能文档](./docs/功能文档.md)和[技术架构](./docs/技术框架.md)（含架构图和数据流）；前后端接口见[接口文档](./docs/接口文档.md)；市场观察见[需求调研](./docs/需求调研.md)。8th Wall 的 SLAM 仍是[单独授权的闭源二进制](https://8thwall.org/docs/open-source)。
