# Ochena

Talk to one random stranger. Ochena is an anonymous, one-on-one text chat that pairs you with a person you have never met. No sign-up, no profile, no chat history — when the chat ends, the messages are gone.

![Node](https://img.shields.io/badge/node-%3E%3D%2018-green) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

![Home](screenshots/home-light.png)

## Features

- **Anonymous 1-on-1 chat** with a random stranger, in English or Bangla (Bengali font included).
- **Emoji reactions**, Messenger-style: tap any message to open the reaction bar (laugh, heart, wow, sad, angry, like), tap the same emoji again to remove it. Both strangers see the badge under the message.
- **Reply to a message**: the quoted message appears inside your bubble, and clicking a quote jumps back to the original. Swipe a message to the right on a phone to reply.
- **Typing indicator** and **read receipts** (Sent / Seen).
- **File sharing**: images, video, PDF and any file up to 80 MB, rendered inline with a fullscreen viewer.
- **Matchmaking scope** — on the rules screen, choose **🌍 Worldwide** (meet anyone) or **🇧🇩 Only Bangladesh** (meet only people whose connection is in Bangladesh). The choice is remembered in the browser, and both sides' choices are enforced: someone who chose "Only Bangladesh" is never matched with a person outside Bangladesh, even if that person chose Worldwide.
- **Stranger's country flag** — when two people from different countries are matched, each sees a small flag and country pill in the chat header (for example "From Bangladesh"), plus a flag on the first system line. People in the same country see no flag. A VPN shows the VPN's country.
- **Next stranger** with one tap (tap twice to confirm), **report** and **block**.
- **Light and dark mode**, mobile-first layout that also works on desktop.
- **Live online counter** on the home page.
- **18+ gate** with community rules before the first chat.

![Chat](screenshots/chat-light.png) ![Chat dark](screenshots/chat-dark.png)

## Tech stack

- **Node.js + Express** — static hosting and a REST endpoint (`/api/online-count`).
- **Socket.IO** — matchmaking, message relay, reactions, typing indicator, read receipts and binary file transfer.
- **Vanilla JavaScript** frontend — no framework, no build step. Open `public/` and it works.

## Quick start

Prerequisites: [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone https://github.com/<your-username>/ochena.git   # or download and unzip the project
cd ochena
npm install
npm start
```

Then open <http://localhost:3000>. To test the chat, open a second browser window (or an incognito window) at the same address — the two visitors are matched with each other.

> The server needs no database and stores nothing on disk: pairs, messages and files live only in memory for as long as the chat lasts.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port the HTTP + Socket.IO server listens on |

Optional matchmaking signals (sent by the client): interests (comma-separated keywords), country, identity and "looking for" filters — used to prefer similar strangers, with random fallback.

The country of every visitor is detected **server-side**: a CDN country header (`cf-ipcountry`, as set by Cloudflare) wins when present; otherwise the connection IP is looked up (ipapi.co, then ipinfo.io, then ipwho.is). Clients cannot fake it: the "Only Bangladesh" scope (`matchCountry: "BD"`) only ever pairs two connections that the server itself placed in Bangladesh.

## Project structure

```
ochena/
├── server.js                 # Express + Socket.IO: matchmaking, relay, file pass-through
├── package.json
├── public/
│   ├── index.html             # Home, 18+ gate and the chat screen
│   ├── help.html              # Help Center, feedback, terms, privacy, safety pages
│   ├── assets/
│   │   ├── js/                # chat.js (chat app), help, feedback, theme-init scripts
│   │   ├── css/               # Main stylesheet + info-page styles (light and dark)
│   │   ├── fonts/             # Noto Sans Bengali
│   │   └── img/               # Share card and safety illustrations
│   ├── favicon.svg / favicon.ico / apple-touch-icon.png
└── screenshots/               # Screenshots used in this README
```

## Socket.IO events (cheat sheet)

| Event | Direction | Payload |
| --- | --- | --- |
| `newMatch` / `setInterests` | client → server | start matchmaking. `newMatch` carries the gate-screen scope: `{ matchCountry: "BD" }` for Only Bangladesh, `{ matchCountry: "" }` for Worldwide |
| `partner` / `searching` / `clearChat` | server → client | match found / still looking / wipe the old conversation. `partner` carries `{ country, countryCode, you: { country, countryCode }, interests }` — the stranger's country plus your own, so the header flag pill appears only when the two differ |
| `chatMessage` | both ways | `{ id, text, reply?: { id, who, text } }` or `{ id, file: { name, type, size, data } }` |
| `messageReaction` | both ways | `{ id, emoji }` — emoji name or `""` to remove |
| `typing` / `message-seen` | both ways | typing indicator / read receipt |
| `onlineCount` | server → client | live user count |
| `partner-left` | server → client | the stranger disconnected |

## Deploy

### Render (recommended, free tier)

1. Push the project to GitHub (see below).
2. On [Render](https://render.com), create a **Web Service** from the repository.
3. Build command: `npm install` — Start command: `npm start`.
4. After it is live, add an [UptimeRobot](https://uptimerobot.com) HTTP monitor that pings your URL every 5 minutes so the free instance does not sleep.

Render supports long-running Node + WebSocket servers. Vercel and Netlify do not (they only run short serverless functions), so they are not suitable for this app.

> If you already deployed an older build to Render, redeploy it with this repository so it picks up the Ochena build.

### Any Node host

The app is a single process: `npm install && npm start` behind a reverse proxy (nginx, Caddy) with WebSocket upgrade enabled works anywhere.

## Publishing to GitHub

1. Create a repository named `ochena` on GitHub (no README, so no conflicts).
2. From the project folder:

```bash
git init
git add .
git commit -m "Ochena: anonymous one-on-one stranger chat"
git branch -M main
git remote add origin https://github.com/<your-username>/ochena.git
git push -u origin main
```

Or use the web upload: on your empty repository page, click **uploading an existing file**, drag the project folder's contents (README.md, server.js, package.json, public/, screenshots/ ...) and commit.

## Before you go live

- The info pages currently use placeholder addresses (`contact@example.com`, `privacy@example.com`, `report@example.com`) — search for `example.com` and put your own addresses in.
- `index.html` hard-codes `canonical`, `og:url` and the `og:image` / `twitter:image` link-preview card to the demo domain `https://ochena-sksj.zai-ai.site/`, because Facebook, WhatsApp and Telegram only show a preview image when the URL is absolute. When you host Ochena on your own domain, search for `ochena-sksj.zai-ai.site` in `index.html` and replace it with yours.
- Review `terms.html` and `privacy.html`: they describe how the site works today (no storage, report flow, 18+ rule) and should match how you actually run the site.
- The site is for adults only (18+); the gate enforces an agreement, and the report/block tools are in the chat menu.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Issues and pull requests are welcome.

## License

[MIT](LICENSE) — free to use, modify and deploy.
