# PointHereAr

**English** | [简体中文](README.zh-CN.md)

[![CI](https://github.com/Karnes-ss/PointHereAr/actions/workflows/ci.yml/badge.svg)](https://github.com/Karnes-ss/PointHereAr/actions/workflows/ci.yml)

**Remote guidance in the browser: they point their phone at the problem, you freeze the view and tap, and an arrow sticks to the real object.**

One person shares their phone camera. Everyone else watches the live view on a phone or computer, talks it through, and places arrows or draws lines on the image. As the phone moves, arrows stay on the objects they point at. Everyone uses a browser — no app to install, and invited people don’t need an account. It’s built for helping family and friends from afar, walking customers through product setup, and after-sales troubleshooting.

Live demo: <https://45.77.32.69>

<p align="center">
  <img src="public/showcase/viewer.webp" alt="Computer: an arrow placed on a screw in the frozen view" width="62%" />
  <img src="public/showcase/phone-arrow.webp" alt="Phone: the same arrow in the live camera view" width="22%" />
</p>
<p align="center"><sub>Screenshots taken in desktop simulation mode</sub></p>

## Features

- **Camera sharing** — The phone opens an AR camera and shares nothing until the person filming allows it. Video and voice go over WebRTC and are never recorded.
- **Freeze and annotate** — Viewers freeze the image, tap to place an arrow, or draw lines. Annotations appear on the phone’s live view right away and are sized by distance.
- **Spatial anchoring** — Built on 8th Wall SLAM. Arrows anchor to nearby feature points and stay on real objects as the phone moves; when tracking is unreliable the app says so instead of showing a misplaced arrow.
- **Multiple viewers** — Up to 3 viewers per camera, one annotating at a time. Once the person filming allows the first viewer, others join straight away (or they can switch to approving each one).
- **No sign-up to join** — Only the person starting a room needs an account. Others join from a link or a room code, and the app works out whether their device should share the camera or watch.
- **Reconnects on its own** — After a network drop, both sides rejoin within 5 minutes with video, voice and existing annotations restored. A self-hosted TURN relay covers calls across different networks.
- **Accounts and admin** — Sign up, sign in, change password and delete your account. Admins can disable accounts, reset passwords and end rooms.

## How it works

```mermaid
flowchart LR
  Phone["Phone (camera)<br/>8th Wall + Three.js"]
  Viewer["Phone or computer (viewer)"]
  subgraph Server["Node.js server: server.js"]
    Pages["Next.js pages"]
    API["HTTP API + SQLite accounts"]
    Rooms["WebSocket rooms"]
  end
  Phone <-->|"signaling, freeze, annotations"| Rooms
  Viewer <-->|"signaling, freeze, annotations"| Rooms
  Phone <-.->|"WebRTC video and voice (direct or via coturn)"| Viewer
```

1. The phone runs 8th Wall SLAM to map its surroundings while streaming the camera to viewers over WebRTC.
2. When a viewer freezes the view, the phone sends back a sharp still image. The viewer taps on it, and the tap position goes back to the phone.
3. The phone maps that position into AR space, runs a hit test, anchors a 3D arrow to the nearby feature points, and syncs the result to everyone.

The architecture diagrams, data flow and module layout are in the [technical design](docs/技术框架.md) (in Chinese).

## Tech stack

| Area | Technology |
| --- | --- |
| Pages | Next.js 16 (Pages Router), React 19, TypeScript |
| Server | Node.js 24 custom server `server.js`, `ws`, `node:sqlite` |
| Media | WebRTC, with STUN/TURN from coturn |
| AR | 8th Wall engine (loaded from jsDelivr, pinned to 1.0.0), Three.js |
| Testing | Playwright, Node assertion scripts, GitHub Actions |
| Deployment | Docker Compose: app, Caddy (HTTPS), coturn |

## Getting started

Requires Node.js 24.

```bash
git clone https://github.com/Karnes-ss/PointHereAr.git
cd PointHereAr
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
npm install
npm run dev
```

Open <http://localhost:5173> and create an account. Then:

- Click **Create room** and choose **Share my camera** (on a phone) or **Watch & annotate** (on a phone or computer).
- On a phone, tap **Share my camera** to start a room, and send the invite link to whoever will watch.
- No phone at hand? Open <http://localhost:5173/phone.html?simulate=1> for a desktop simulation. It’s for working on the interface and can’t test spatial tracking.

**Testing with a real phone** — Phone browsers only allow the camera on HTTPS pages, so a plain `http://` LAN address won’t work. For a quick test, run `cloudflared tunnel --url http://localhost:5173`, put the HTTPS address it prints into `PUBLIC_BASE_URL` in `.env`, and restart. If the phone and the computer are on different networks you’ll also need TURN; see the [deployment guide](docs/部署文档.md#不同网络测试不部署服务器时) (in Chinese).

**Production mode**:

```bash
npm run build
NODE_ENV=production npm start   # PowerShell: $env:NODE_ENV='production'; npm start
```

**Creating an admin** — Run `npm run admin:create -- <username>` and enter the password twice (it isn’t echoed). After signing in with that account, a **Dashboard** link appears at the top right of the home page.

## Configuration

Everything is configured with environment variables. For local development, put them in `.env`; `npm run dev` and `npm start` load it automatically. See [`.env.example`](.env.example) for the full notes.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` / `HOST` | `5173` / `127.0.0.1` | Port and address to listen on |
| `PUBLIC_BASE_URL` | empty | Public HTTPS address used in invite links. When empty, the current page address is used, and on `localhost` the app refuses to copy links others can’t open |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | STUN servers, comma-separated |
| `TURN_URLS` | empty | TURN servers, comma-separated; needed for calls across networks |
| `TURN_SECRET` / `TURN_TTL` | empty / `86400` | coturn shared secret; each browser gets its own temporary login (recommended) |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | empty | A fixed TURN login, as an alternative to `TURN_SECRET` |
| `TRUST_PROXY` | empty | Set to `1` only behind your own reverse proxy; the app then reads the rightmost `X-Forwarded-For` address and `X-Forwarded-Proto` |
| `DATABASE_FILE` | `data/pointhere.db` | Location of the SQLite account database |
| `MAX_ROOMS_PER_USER` | `3` | Open rooms one account can have at once |
| `MAX_VIEWERS` | `3` | Viewers allowed per room |
| `ANNOTATION_IDLE_MS` | `60000` | Idle time before an unused annotation turn is released |
| `INVITE_LIFETIME_MS` | `900000` | How long an invite stays valid until the first viewer is let in |
| `TEMP_PASSWORD_TTL_MS` | `86400000` | How long an admin-issued temporary password lasts |
| `PUBLIC_IP` / `ALERT_URL` | empty | Docker deployment only; see the [deployment guide](docs/部署文档.md) |

## Testing

```bash
npm test                              # starts its own test server and runs all registered suites
npm test -- --only=rooms,invite       # run selected suites (names without "test:")
npm run build && npm test -- --prod   # run against a production build
npx tsc --noEmit -p .                 # type check
```

- Before the first browser test run, install the browser with `npx playwright install chromium`, or point `PW_EXECUTABLE` at a local Chrome or Edge.
- `npm test` starts its own dev server, so stop `npm run dev` first — both want the Next.js dev lock. Alternatively, run with `--prod`.
- On every push, GitHub Actions runs the type check, the build and all suites in production mode on Linux with Node 24.

Tests fall into three groups: white-box (unit), integration and black-box (end-to-end). The [defense plan](docs/答辩分工.md) describes the groups, and the [development tasks](docs/开发任务.md) map each task to its tests (both in Chinese).

## Deployment

Production runs three containers with Docker Compose: the app, Caddy (which obtains a Let’s Encrypt certificate for the IP address) and coturn (the TURN relay). The live instance runs on Ubuntu 24.04 at Vultr in Singapore, on a fixed public IP with no domain name.

```bash
# On the server, with the code in /opt/pointhere
printf 'PUBLIC_IP=<public IP>\nTURN_SECRET=%s\nALERT_URL=https://ntfy.sh/<topic>\n' "$(openssl rand -hex 32)" > .env
docker compose up -d --build

# Update (ends any rooms in progress)
git pull && docker compose up -d --build
```

Firewall ports, the deploy key, certificates, monitoring alerts and TURN checks are covered step by step in the [deployment guide](docs/部署文档.md) (in Chinese).

## Project structure

```
pages/          Next.js pages: home, sign-in, account, camera, viewer, admin, legal
components/     Shared components: room-code form, legal pages, WeChat notice
lib/            Client session helpers
src/            Browser logic
  phone/        Camera side: camera and AR, freeze, annotations, media, UI
  expert/       Viewer side: lobby, video, annotations, members, voice, zoom
  protocol.js   WebSocket message types shared by client and server
server/         Rooms (WebSocket), HTTP API, accounts (SQLite), TURN credentials
server.js       Entry point: pages, API and WebSocket on one port
tests/          Node and Playwright tests
scripts/        Test runner, admin creation, TURN test credentials
deploy/         Caddy and coturn config, health check script
docs/           Project documents
```

## Documentation

The project documents are written in Chinese.

| Document | Contents |
| --- | --- |
| [Requirements](docs/需求文档.md) | Requirement baseline and implementation status |
| [User research](docs/需求调研.md) | Use cases and market notes |
| [Feature spec](docs/功能文档.md) | Interaction rules and feature details |
| [Technical design](docs/技术框架.md) | Architecture diagrams, data flow, modules |
| [API reference](docs/接口文档.md) | HTTP API, WebSocket messages, pages |
| [Deployment guide](docs/部署文档.md) | Server setup, updates, TURN checks |
| [Development tasks](docs/开发任务.md) | Tasks, commits and their tests |
| [Defense plan](docs/答辩分工.md) | Course defense roles and presentation plan |
| [Test report](docs/测试报告-2026-11-12.md) | Black-box and white-box results, screenshots and reproduction steps |
| [Integration report](docs/联合测试报告-2026-11-12.md) | Integration results and follow-up failures |
| [Integration issues](docs/联合测试问题记录-2026-11-12.md) | Recorded issues and failed assertions |
| [Integration checklist](docs/联合测试清单与待验收项.md) | Coverage and outstanding acceptance checks |
| [Black-box supplement](docs/黑盒测试补充报告-2026-11-12.md) | Additional cases and results |
| [Black-box cases and device checks](docs/黑盒补充用例与真机验收.md) | Supplemental cases and physical-device acceptance |
| [White-box report](docs/白盒测试报告-2026-11-12.md) | White-box coverage and results |
| [Complete test report and manual acceptance checklist](docs/完整测试报告与手工验收清单-2026-11-15.md) | Consolidated results, known failures and acceptance checks |
| [Supplementary test report](docs/测试补充报告-2026-11-15.md) | Additional white-box tests and regression results |
| [Mobile fixes and regression checks](docs/testing/2026-11-13-mobile-fixes.md) | Camera controls, room re-entry, invitation roles and robustness fixes |
| [Interaction ambiguity audit](docs/testing/2026-11-13-interaction-audit.md) | Explicit role choices, camera states, consent wording and recovery actions |

## Known limitations

- Rooms live in server memory, so a restart or update ends rooms in progress. Accounts are stored in SQLite and are unaffected.
- Spatial anchoring relies on 8th Wall SLAM. On low-texture surfaces such as blank walls or plain desks, arrows may drift.
- The AR camera needs a compatible phone browser (Safari on iPhone, Chrome on Android). Computers can only watch. Inside WeChat the camera and voice may not work, and the page suggests opening it in a browser.
- If the network can’t connect at all, the view falls back to low-frame-rate still images, but voice has no fallback.

## License

Private project, not open source yet. The 8th Wall SLAM engine is a [separately licensed closed-source binary](https://8thwall.org/docs/open-source) and follows its own terms.
