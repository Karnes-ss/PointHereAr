# PointHereAr

浏览器远程指导：一方用手机拍现场，其他人看实时画面、语音指导，并在画面上放箭头、画线，箭头会尽量钉在实物上。参与者都只需要浏览器，不用装 App。面向亲友互助和商品安装、售后；空间定位效果仍需真机实测。

**技术栈**：Next.js + React + TypeScript 页面；一个 Node.js 服务（`server.js`）同时提供页面、账号接口（SQLite）和 WebSocket 房间；音视频走浏览器之间的 WebRTC；手机端空间定位用 8th Wall + Three.js。

**界面语言**：英文（文档为中文）。

**页面**：首页 `/`，登录注册 `/login`、`/register`，账号管理 `/account`，手机拍现场 `/phone`，查看与标注 `/expert`（手机或电脑），管理员后台 `/admin`。

## 功能状态

任务 1–7、9–16 已实现：账号与免登录邀请、共享确认、音视频、冻结批注与触摸缩放、断线恢复、连接重试、管理员后台及临时密码重置、自助账号管理，以及一手机多观看者、逐人审批、互斥标注、个人撤销与多人语音。之后又加入“我开的房间”列表、创建者结束房间、按账号识别创建者、音视频断线自动修复、手机回到前台重开相机和受邀手机页面恢复。逐项提交和测试见[开发任务](./docs/开发任务.md)，交互规则见[功能文档](./docs/功能文档.md)。

部署（任务 8）配置已完成，服务器为新加坡 Vultr（Ubuntu 24.04，`45.77.32.69`），步骤见下文[部署](#部署)；上线与跨网络通话仍待在服务器上实际验收。真实手机的空间定位效果仍需验收；房间在服务器内存中，重启后失效。音视频默认不录制，图片后备只能提供画面，不能代替语音通话。

## 本地运行

已用 Node.js 24 验证。仓库提供 [`.env.example`](./.env.example)；首次运行先复制为 `.env`，按需填写 TURN，启动命令会自动读取。真实凭据只写在 `.env`。

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

主要配置：`PORT` 是应用端口，`HOST` 是监听地址；`STUN_URLS` 可留默认值。跨网络通话需要同时填写 `TURN_URLS`、`TURN_USERNAME`、`TURN_CREDENTIAL`，缺少其中一项时服务会明确报错。

`TRUST_PROXY` 默认空，不信任转发头；只有应用放在自己管理的反向代理后、且应用端口不直接对外开放时才设为 `1`。这时限流地址取 `X-Forwarded-For` 的最右一项，HTTPS 状态取 `X-Forwarded-Proto`。WebSocket 浏览器请求只接受本次请求同源地址或 `PUBLIC_BASE_URL` 的 origin，无 Origin 的非浏览器客户端可连接。

`MAX_ROOMS_PER_USER` 默认 `3`（正整数），同一账号创建的等待、进行中、等待重连房间合计受限；恢复原房间不占新名额，结束或过期后可再创建。8th Wall 的 xrextras、landing-page、engine-binary 现固定为 `1.0.0`，升级后必须进行真机回归。

正式启动前先运行 `npm run build`，再把运行环境中的 `NODE_ENV` 设为 `production` 并执行 `npm run start`。公网入口仍需 HTTPS；正式部署见下文[部署](#部署)。

```powershell
npm run build
$env:NODE_ENV='production'
npm run start
```

打开 `http://localhost:5173/`，发起者先注册或登录；受邀者无需此步骤。用手机点“手机打开相机”会创建房间，可把邀请链接发给要查看画面的人；在电脑上点“创建房间”会显示邀请卡片，让对方用手机扫码或打开链接。受邀相机端只需点“允许共享并打开相机”，页面会请求相机和麦克风权限；标注端可点“开启语音”授权麦克风。浏览器若已记住授权，可能不会再次弹窗，以页面上的麦克风状态为准。

标注权限、触摸手势和跟踪异常处理见[功能文档](./docs/功能文档.md)。

真实空间 AR 相机请用兼容手机：iPhone 优先 Safari，Android 优先 Chrome，并允许 HTTPS 页面使用相机和麦克风。**电脑直接打开相机页时，因为打不开 AR 相机，不会创建房间**（以免占用账号的房间名额），页面会引导改用“在电脑上创建房间”；通过邀请链接加入的情况不受影响。电脑可创建房间、查看和标注，请把相机邀请链接发到手机。在微信内置浏览器里打开任何页面，顶部都会提示“在浏览器中打开”。

手机若一直停在“正在打开相机…”，请检查相机权限、其他页面是否占用相机和浏览器兼容性；页面约 25 秒后会提示失败。桌面模拟仅供测试时用 `phone.html?simulate=1` 启用，不能验证真实空间跟踪。

`MAX_VIEWERS` 默认 `3`（最小 1），在线及等待重连的观看者均占座位。`ANNOTATION_IDLE_MS` 默认 `60000`，持有标注权后超过此时间没有标注操作将释放；用于测试时可缩短。多人两端均已适配，逐人审批、独立媒体、观看者管理、互斥标注与个人撤销，以及观看者之间的语音均已实现；任务 14、15 的过渡兼容已移除。

## 管理员与忘记密码

登录后点击首页的用户名进入 `/account`，可输入当前密码修改密码；当前设备保持登录，其他设备的登录会话失效。普通账号可再次输入密码并确认后自助注销，删除账号及会话，并结束自己创建的全部房间；管理员账号不能自助注销。

创建独立管理员：`npm run admin:create -- <用户名>`，然后交互输入两次密码（输入不回显）。用户名规则同注册，已存在用户名不会被覆盖或提升权限。管理员通过 `/login?next=/admin` 登录后进入后台，查看用户或房间，执行停用/启用、重置密码、结束房间操作。

忘记密码请联系管理员重置。临时密码仅显示一次，有效 24 小时且只能登录一次；登录后需先设置自己的新密码。详细规则与接口见[接口文档](./docs/接口文档.md#管理员接口)。

## 不同网络测试

可用公网 HTTPS 域名部署，或用 [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) 临时测试：保持 `npm run dev` 运行，另开终端执行：

```powershell
cloudflared tunnel --url http://localhost:5173
```

把终端显示的 `https://…trycloudflare.com` 地址填入 `.env` 的 `PUBLIC_BASE_URL`，重启 `npm run dev` 并新建房间。此后即使在 `localhost` 页面点击“复制邀请链接”，复制的也是公网 HTTPS 地址；未配置公网入口时，页面会阻止复制无法供别人打开的本地链接。每次临时隧道地址变化后都要更新该配置。也可以直接从公网地址打开首页。临时链接在隧道进程停止后失效。

画面和声音短暂中断时，手机会先自动在原连接上重新寻找网络通路，不行再自动重建一次；手机从其他应用或锁屏回来、网络恢复时也会立即修复，“重新连接”按钮始终可用。但两端网络本身打不通（开着 VPN、手机走移动网络而电脑走家庭网络等）时，自动修复无能为力。

WebRTC 跨网络语音与视频需要可用的 TURN 服务；仅靠公共 STUN 不能保证连通。可在 `.env` 中填写 TURN 地址和凭据，也可由部署环境直接提供同名变量。当前仓库不包含 TURN 服务；没有 TURN 时，复杂 NAT 下可能只剩低帧率画面，语音可能无法接通。

## 部署

一台 Ubuntu 24.04 服务器（当前为新加坡 Vultr，固定公网 IPv4，不使用域名）用 Docker Compose 运行三个容器：应用、Caddy（Let's Encrypt IP 证书，约 6 天一张，自动续期）、coturn（TURN 中继）。云防火墙放行 TCP 22、80、443、3478 和 UDP 3478、49160–49200。Docker 发布的端口会绕过本机 ufw，以云防火墙为准。

1. 安装 Docker：`curl -fsSL https://get.docker.com | sh`。内存只有 1GB 时先加 2GB 交换空间，否则构建可能因内存不足失败：`fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab`。
2. 拉取代码（仓库是私有的，服务器用一把只读的部署密钥）：
   - 在服务器上生成：`ssh-keygen -t ed25519 -f ~/.ssh/github_deploy -N "" -C pointhere-server`，然后 `cat ~/.ssh/github_deploy.pub`，把这一行发给仓库主人；
   - 仓库主人在 GitHub 仓库 **Settings → Deploy keys → Add deploy key** 粘贴，**不要勾** Allow write access；
   - 克隆：`GIT_SSH_COMMAND="ssh -i ~/.ssh/github_deploy" git clone git@github.com:Karnes-ss/PointHereAr.git /opt/pointhere && cd /opt/pointhere && git config core.sshCommand "ssh -i ~/.ssh/github_deploy"`（首次连接 GitHub 时输入 yes）。
3. 写 `.env`（只需这三项）：

   ```bash
   printf 'PUBLIC_IP=45.77.32.69\nTURN_SECRET=%s\nALERT_URL=https://ntfy.sh/%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 12)" > .env
   ```

   `ALERT_URL` 是告警地址：手机装 ntfy 应用并订阅同一个主题名即可收到推送（主题名就是密钥，不要外传）。
4. 启动：`docker compose up -d --build`；`docker compose logs -f caddy` 看到证书申请成功后，浏览器打开 `https://45.77.32.69` 应显示安全锁。
5. 创建管理员：`docker compose exec app node scripts/create-admin.mjs <用户名>`。
6. 每小时检查网站和证书：`crontab -e` 加入 `0 * * * * /opt/pointhere/deploy/check.sh`。证书剩余不足 36 小时（续期失败）或网站打不开时，会推送到 `ALERT_URL`。
7. 验证 TURN：`docker compose exec app node scripts/turn-credential.mjs` 生成一组临时用户名和密码，并打印下面第二项的测试命令。
   - 在电脑浏览器打开 [Trickle ICE](https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/)，填 `turn:45.77.32.69:3478` 和这组用户名、密码，点 Gather candidates，出现 `relay` 类型即中继可用；
   - 在服务器上运行脚本打印的 `turnutils_uclient -y …` 命令，测试“两端都走中继”，结果里丢包接近 0 为正常（见下方网桥风险）；
   - 实际通话：页面地址后加 `?turn-only=1`（如 `https://45.77.32.69/expert.html?create=1&turn-only=1`，手机打开的邀请链接也加上），只走中继仍能看到画面、听到声音即正常。

更新：`git pull && docker compose up -d --build`。**重启或更新会结束进行中的房间**，请选没人使用的时间。账号数据在 Docker 卷 `app_data`；Vultr 自动备份覆盖整台服务器，单独备份可用 `docker compose cp app:/app/data ./backup`。

coturn 按办法二运行在 Docker 网桥里（公网 IP → 主机 → 容器 172.30.0.10，两层 NAT 由 `external-ip` 声明）。两端**都只能走中继**时，中继之间的流量要绕回同一台主机（发夹 NAT）；coturn 启动时会把 `external-ip` 的容器地址加入白名单，2026-11-11 在本服务器上用第 7 步的 `turnutils_uclient -y` 实测 20 包全收、丢包 0%。以后若该测试丢包接近 100%，把 coturn 改为 `network_mode: host`（删掉 networks/ports，`external-ip` 只写公网 IP，`listening-ip`、`relay-ip` 改为公网 IP），这也是 coturn 官方推荐的方式。

## 验证与文档

联合测试的首轮与续测结果见[联合测试报告](./docs/联合测试报告-2026-11-12.md)。续测已复现两项问题并保留失败断言，`integration-faults`、`integration-browser` 当前返回非零退出码；具体原因见[问题记录](./docs/联合测试问题记录-2026-11-12.md)。[联合测试清单](./docs/联合测试清单与待验收项.md)列出已有覆盖、源码依据、隔离代理/TURN 工具准备及单独的真人真机验收。执行 `npm test -- --prod --only=integration` 可复测首轮 6 项流程。

黑盒、白盒测试记录及复现步骤见[2026-11-12 测试报告](./docs/测试报告-2026-11-12.md)。报告包含界面截图、覆盖率口径、一次回归超时及补跑结果，并列出尚未完成的 computer use 和真机验收。

后续累计新增 57 个黑盒测试条目的结果见[黑盒补充报告](./docs/黑盒测试补充报告-2026-11-12.md)，输入边界、异常恢复、并发业务、过期与跨功能流程，以及 16 组真机验收步骤见[补充用例清单](./docs/黑盒补充用例与真机验收.md)。报告保留结束房间后旧邀请卡残留的失败用例。

运行 `npm test` 即可启动独立测试服务、依次执行全部 `test:*` 脚本，并在退出时清理服务和临时数据库；无需手动启动服务。类型检查使用 `npx tsc --noEmit -p .`。各任务与测试文件的对应关系见[开发任务](./docs/开发任务.md)。

浏览器测试默认使用 Playwright Chromium（首次运行 `npx playwright install chromium`）；可用环境变量 `PW_EXECUTABLE` 指定本机浏览器，例如 PowerShell 中设置 `$env:PW_EXECUTABLE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'`。运行 `npm run build` 后，`npm test -- --prod` 用生产模式验证；`npm test -- --only=anchors,rooms` 只运行指定测试（名称不带 `test:`）。CI 在 Linux / Node 24 上执行类型检查、构建及全部生产模式测试。

需求基线、交互规则和技术设计分别见[需求文档](./docs/需求文档.md)、[功能文档](./docs/功能文档.md)和[技术架构](./docs/技术框架.md)（含架构图和数据流）；前后端接口见[接口文档](./docs/接口文档.md)；市场观察见[需求调研](./docs/需求调研.md)。8th Wall 的 SLAM 仍是[单独授权的闭源二进制](https://8thwall.org/docs/open-source)。
