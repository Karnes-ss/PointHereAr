<h1 align="center"><img src="public/brand/wordmark.svg" width="360" alt="PointHereAr" /></h1>

<h2 align="center">Live app · <a href="https://ar.tingyangxie.com">https://ar.tingyangxie.com</a></h2>

<p align="center"><strong>See their view. Point right at it.</strong><br />Freeze a live camera view in your browser and put an AR arrow on the object you mean.</p>

<p align="center">
  <a href="docs/assets/demo.mp4?raw=true">Full demo · 1:06</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="docs/assets/demo.mp4?raw=true">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/still.webp" />
      <img src="docs/assets/demo.webp" width="100%" alt="A remote viewer circles two router ports and marks components on a circuit board. The same blue arrows appear on the phone." />
    </picture>
  </a>
  <br />
  <sub>Viewer on the left · Camera phone on the right · Select the preview for the full silent recording (MP4, 7.5 MB).</sub>
</p>

## Which port do I plug this into?

1. On a phone, choose *Share my camera* and send the room link or code. Only the room creator needs an account. The camera operator approves sharing before anyone can see the feed.
2. On a computer or another phone, select *Freeze*. Tap the socket with *Arrow* or circle it with *Draw*. The camera keeps tracking while you work on the still.
3. Move the phone slowly. The blue marker follows the socket as the angle changes. If it drifts, include a textured edge or label in the frame and try again.

By default, up to three viewers can talk with the camera operator. One viewer annotates at a time. After the first approval, other guests can enter automatically unless the operator enables individual approval.

## Quick start

Use Node.js 24. The development server listens on your computer by default.

```bash
git clone https://github.com/Karnes-ss/PointHereAr.git
cd PointHereAr
cp .env.example .env    # PowerShell: Copy-Item .env.example .env
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173) and register. To guide someone from your computer, choose *Create room → Watch & annotate*. For a real phone, use one of the network setups below. A localhost link only works on the computer running the server.

| To try | Setup |
| --- | --- |
| Two windows on one computer | Open the [camera simulator](http://localhost:5173/phone.html?simulate=1) in one window. Join with the room code in another. This tests the controls without physical AR tracking. |
| A phone on the same Wi-Fi | Install OpenSSL, stop the dev server and run `npm run dev:mobile`. Open [mobile setup](http://localhost:5173/mobile-setup) on the computer. Verify the local certificate before trusting it on the phone, then scan the QR code. |
| Devices on different networks | Use `npm run dev:tunnel` for a temporary public URL. Configure [TURN](docs/engineering/部署文档.md) for devices that cannot connect directly. |

## How it works

![The phone and viewer exchange media over WebRTC. Both send room events and annotation commands through a Node.js WebSocket server.](docs/assets/session.svg)

### Video and voice

The phone streams a canvas containing the camera image and rendered marks. WebRTC uses a direct connection or a coturn relay with temporary credentials. The room server checks membership, sharing consent and annotation rights before forwarding messages.

### From a click to a 3D arrow

Suppose you click at (320, 360) on an 800 × 600 image. The viewer sends the frame ID and coordinates as fractions of the image size. In this example the preview and reference frame match.

```json
{"type":"annotate","id":"F1","x":0.4,"y":0.6}
```

If the phone moves during capture, the [viewer](src/client/expert/freeze.js) matches the preview to the reference image before sending the point. The [phone](src/client/phone/markers.js) checks that the frame is still valid and accounts for camera movement. An 8th Wall hit test finds a 3D position. Three.js draws the arrow, and [nearby visual features](src/client/ar/feature-anchor.js) help keep it in place.

### After a connection drops

The [media client](src/client/phone/media.js) tries an ICE restart and then a new peer connection. If WebSocket still works, viewers can receive occasional still frames without voice. Room members have five minutes to rejoin.

<details>
<summary>Technology and source directories</summary>

| Area | Technology |
| --- | --- |
| Pages | Next.js 16 (Pages Router), React 19, TypeScript |
| Server | Node.js 24 custom server `server.js`, `ws`, `node:sqlite` |
| Media | WebRTC, with STUN/TURN from coturn |
| AR | 8th Wall engine (loaded from jsDelivr, pinned to 1.0.0), Three.js |
| Testing | Playwright, Node assertion scripts, GitHub Actions |
| Deployment | Docker Compose: app, Caddy (HTTPS), coturn |

```
src/
  pages/        Next.js routes and page styles
  components/   Shared UI, branding and legal notices
  client/
    phone/      Camera, AR capture and outgoing media
    expert/     Viewer controls, annotations and voice
    ar/         Feature anchors, frame alignment and stroke projection
    shared/     WebRTC, room connections and invitations
  shared/       WebSocket protocol for the browser and server
  lib/          Session and UI utilities
  locales/      CLI and mobile messages
  styles/       Global CSS and Tailwind
  types/        Type declarations
public/         Shared brand assets and product screenshots
server/         Rooms, HTTP API, SQLite accounts and TURN credentials
server.js       Custom Next.js and WebSocket server
tests/          Unit, integration, end-to-end and performance tests
scripts/        Test runner, local development and admin commands
deploy/         Caddy, coturn and health checks
docs/           Product specs, engineering guides, reports and test evidence
```

[Browse the documentation index](docs/README.md)

</details>

## Tests and device limits

[![CI](https://github.com/Karnes-ss/PointHereAr/actions/workflows/ci.yml/badge.svg)](https://github.com/Karnes-ss/PointHereAr/actions/workflows/ci.yml)

The final course presentation reported 113/113 black-box checks, 150/150 white-box tests and 36/36 integration checks. The [December retest](docs/testing/2026-12-13-retest/README.md) covers 42 production suites. The [resume experiment](docs/testing/2026-12-13-resume/README.md) measures local WebRTC loopback, so its timings do not predict public-network latency.

Use Safari on iPhone or Chrome on Android for the camera. In-app browsers can block camera or microphone access. On real phones, the team observed drift on plain surfaces, heat during extended use and occasional frozen video during concurrent actions.

<details>
<summary>Run locally and reproduce CI checks</summary>

```bash
npm test                              # starts its own test server and runs all registered suites
npm test -- --only=rooms,invite       # run selected suites (names without "test:")
npm run build && npm test -- --prod   # run against a production build
npx tsc --noEmit -p .                 # type check
```

- Before the first browser test run, install the browser with `npx playwright install chromium`, or point `PW_EXECUTABLE` at a local Chrome or Edge.
- `npm test` starts its own dev server, so stop `npm run dev` first because both processes need the Next.js development lock. Alternatively, run with `--prod`.
- On every push, GitHub Actions runs the type check, the build and all suites in production mode on Linux with Node 24.

</details>

## Configuration and deployment

The [deployment guide](docs/engineering/部署文档.md) covers the app, Caddy for HTTPS and coturn for media relay. Set the public invitation URL and relay credentials using the [environment template](.env.example). Restarting the server ends active rooms. SQLite retains accounts and sessions on persistent storage.

<details>
<summary>Environment variables and defaults</summary>

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` / `HOST` | `5173` / `127.0.0.1` | Port and address to listen on |
| `PUBLIC_BASE_URL` | empty | Public HTTPS address used in invite links. When empty, the current page address is used, and on `localhost` the app refuses to copy links others can’t open |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | STUN servers, comma-separated |
| `TURN_URLS` | empty | TURN servers, comma-separated. Used when peers cannot connect directly |
| `TURN_SECRET` / `TURN_TTL` | empty / `86400` | coturn shared secret. Each browser gets its own temporary login (recommended) |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | empty | A fixed TURN login, as an alternative to `TURN_SECRET` |
| `TRUST_PROXY` | empty | Set to `1` only behind your own reverse proxy. The app then reads the rightmost `X-Forwarded-For` address and `X-Forwarded-Proto` |
| `DATABASE_FILE` | `data/pointhere.db` | Location of the SQLite account database |
| `MAX_ROOMS_PER_USER` | `3` | Open rooms one account can have at once |
| `MAX_VIEWERS` | `3` | Viewers allowed per room |
| `ANNOTATION_IDLE_MS` | `60000` | Idle time before an unused annotation turn is released |
| `INVITE_LIFETIME_MS` | `900000` | How long an invite stays valid until the first viewer is let in |
| `TEMP_PASSWORD_TTL_MS` | `86400000` | How long an admin-issued temporary password lasts |
| `PUBLIC_IP` / `PUBLIC_HOST` / `ALERT_URL` | empty | Docker deployment only. See the [deployment guide](docs/engineering/部署文档.md) |

</details>

<details>
<summary>Production build, admin account and Docker Compose</summary>

```bash
npm run build
NODE_ENV=production npm start   # PowerShell: $env:NODE_ENV='production'; npm start
```

To create an admin account, run `npm run admin:create -- <username>` and enter the password twice (it isn’t echoed). After signing in with that account, a *Dashboard* link appears at the top right of the home page.

```bash
# First setup only, in /opt/pointhere. This creates a new .env.
printf 'PUBLIC_IP=<public IP>\nPUBLIC_HOST=\nTURN_SECRET=%s\nALERT_URL=https://ntfy.sh/<topic>\n' "$(openssl rand -hex 32)" >> .env
# Optional: set PUBLIC_HOST in .env to your DNS name before starting.
docker compose up -d --build

# Update (ends any rooms in progress)
git pull --ff-only && docker compose up -d --build
```

Firewall ports, DNS, certificates, monitoring alerts and TURN checks are covered step by step in the [deployment guide](docs/engineering/部署文档.md) (in Chinese).

</details>

## Project notes

The design and test reports are in Chinese. Start with the [architecture](docs/engineering/技术框架.md), [API and message formats](docs/engineering/接口文档.md) or [performance report](docs/reports/性能优化报告-2026-12-12.md).

<details>
<summary>Requirements, implementation notes and earlier test reports</summary>

The project documents are written in Chinese.

| Document | Contents |
| --- | --- |
| [Requirements](docs/product/需求文档.md) | Requirement baseline and implementation status |
| [User research](docs/product/需求调研.md) | Use cases and market notes |
| [Feature spec](docs/product/功能文档.md) | Interaction rules and feature details |
| [Technical design](docs/engineering/技术框架.md) | Architecture diagrams, data flow, modules |
| [API reference](docs/engineering/接口文档.md) | HTTP API, WebSocket messages, pages |
| [Deployment guide](docs/engineering/部署文档.md) | Server setup, updates, TURN checks |
| [Development tasks](docs/course/开发任务.md) | Tasks, commits and their tests |
| [Defense plan](docs/course/答辩分工.md) | Course defense roles and presentation plan |
| [Test report](docs/reports/测试报告-2026-11-12.md) | Black-box and white-box results, screenshots and reproduction steps |
| [Integration report](docs/reports/联合测试报告-2026-11-12.md) | Integration results and follow-up failures |
| [Integration issues](docs/reports/联合测试问题记录-2026-11-12.md) | Recorded issues and failed assertions |
| [Integration checklist](docs/reports/联合测试清单与待验收项.md) | Coverage and outstanding acceptance checks |
| [Black-box supplement](docs/reports/黑盒测试补充报告-2026-11-12.md) | Additional cases and results |
| [Black-box cases and device checks](docs/reports/黑盒补充用例与真机验收.md) | Supplemental cases and physical-device acceptance |
| [White-box report](docs/reports/白盒测试报告-2026-11-12.md) | White-box coverage and results |
| [Complete test report and manual acceptance checklist](docs/reports/完整测试报告与手工验收清单-2026-11-15.md) | Consolidated results, known failures and acceptance checks |
| [Supplementary test report](docs/reports/测试补充报告-2026-11-15.md) | Additional white-box tests and regression results |
| [Mobile fixes and regression checks](docs/testing/2026-11-13-mobile-fixes.md) | Camera controls, room re-entry, invitation roles and robustness fixes |
| [Interaction ambiguity audit](docs/testing/2026-11-13-interaction-audit.md) | Explicit role choices, camera states, consent wording and recovery actions |

</details>

## License

This repository does not include an open-source license. The 8th Wall SLAM engine is a [separately licensed closed-source binary](https://8thwall.org/docs/open-source) and follows its own terms.
