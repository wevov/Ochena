# Ochena

Talk to one random stranger. Ochena is an anonymous, one-on-one text chat that pairs you with a person you have never met. No sign-up, no profile, no chat history — when the chat ends, the messages are gone.

![Node](https://img.shields.io/badge/node-%3E%3D%2018-green) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

![Home](screenshots/home-light.png) ![Home dark](screenshots/home-dark.png)

![Pick your interests](screenshots/interests-dialog.png)

![A match with shared interests](screenshots/chat-interests-light.png) ![The same match in dark mode](screenshots/chat-interests-dark.png)

## Features

- **Anonymous 1-on-1 chat** with a random stranger, in English or Bangla (Bengali font included).
- **Matchmaking scope** — on the rules screen, choose **🌍 Worldwide** (meet anyone) or **🇧🇩 Only Bangladesh** (meet only people whose connection is in Bangladesh). The choice is remembered in the browser, and both sides' choices are enforced: someone who chose "Only Bangladesh" is never matched with a person outside Bangladesh, even if that person chose Worldwide.
- **Match by interests** (optional) — on the rules screen, tap **✨ Match by interests** and pick what you like, however you like: one interest, a few, all 21, or none; add an optional university from a searchable list, or pick the campus alone. The matchmaker first looks for someone who fits your picks — a shared interest or the same campus (both at once when you are lucky); if nobody fits within a few seconds, you meet anyone. When two people are matched, both see a line like *"Matched! Same campus (NSU) and you both like: 🏏 Cricket"* with one tappable first question (a campus-only match says *"Matched! Same campus (NSU)"*). Without picks, matching works exactly as before. Picks are saved only in your browser, only the interests you share with a partner are ever shown to them, and the university is only ever shown to someone who picked the same one.
- **Stranger's country flag** — when two people from different countries are matched, each sees a small flag and country pill in the chat header (for example "From Bangladesh"), plus a flag on the first system line. People in the same country see no flag. A VPN shows the VPN's country.
- **Friends ("Not strangers anymore?")** — after 10 text messages from **each** side, both people get a small card asking *Not strangers anymore?* If **both** tap yes, each can give the other a name. The name (and the friend list) stays on that phone only — no phone number, no profile, no name is ever shared. Friends see each other's online status (on / in a chat / offline) and can invite each other to a new chat with one tap (30 s to answer, one invite at a time, max 3 invites per 2 minutes). You can remove a friend at any time, and a friendship neither side uses for 90 days quietly expires. **Report** ends a friendship instantly and for good. **Block** ends the chat, moves the friend to a **Blocked** section of the friends sheet (their name stays on your phone) and stops matching — and one tap on **Unblock** brings the friendship straight back, name and all. Blocking someone who was never a friend cannot be undone.
- **Emoji reactions**, Messenger-style: tap any message to open the reaction bar (laugh, heart, wow, sad, angry, like), tap the same emoji again to remove it. Both strangers see the badge under the message.
- **Edit a sent message**, Messenger-style: tap your own text message and pick the pencil — the message drops into the composer, you fix it and send. Both sides see the new text with a small *Edited* mark; quotes, reactions and the friends-history entry all stay in sync. Partner messages cannot be edited, and Esc cancels.
- **Reply to a message**: the quoted message appears inside your bubble, and clicking a quote jumps back to the original. Swipe a message to the right on a phone to reply.
- **Friends' conversation history**: chats between friends are kept — a chat that turns two strangers into friends is archived the moment both say yes, and every later chat between them starts with the earlier conversation dimmed above it ("Earlier messages with …"). **Stranger chats are never stored anywhere.** Removing or reporting a friend deletes the history; blocking suspends it (an unblock resumes it). Last 300 messages per pair, on disk in `data.json`.
- **Friends backup code** — the friends sheet carries a "Keep your friends safe: backup code" section: a random 28-character code (7 groups) in a dashed box with a green **Copy code** button. The code is the way to carry your friends to a new phone, another browser, or back after clearing this browser: open the friends sheet there, tap **I have a code**, type the code and press **Use code** — the friends come back with their names, their online status and the shared history. The browser that restores becomes that person again (the device id travels with the code). The code is kept in the browser and mirrored on the server in a small vault (device id, friend ids and the nicknames you gave them); whoever holds the code can act as you, so it is never to be shared. Vaults nobody syncs for 120 days quietly expire. The friends button is always reachable on the home screen, so even a fresh browser can restore before making any friend.
- **Typing indicator** and **read receipts** (Sent / Seen).
- **File sharing**: images, video, PDF and any file up to 80 MB, rendered inline with a fullscreen viewer.
- **Next stranger** with one tap (tap twice to confirm), **report** and **block**.
- **Light and dark mode**, mobile-first layout that also works on desktop.
- **Live online counter** on the home page.
- **18+ gate** with community rules before the first chat.

![Chat](screenshots/chat-light.png) ![Chat dark](screenshots/chat-dark.png)

![Choose who you meet](screenshots/gate-scope-bd.png) ![A stranger from another country](screenshots/chat-country-pill.png)

![Friends on the home screen](screenshots/friends-list.png) ![Chatting with a friend](screenshots/friend-chat.png)

![Edit your own message](screenshots/chat-edit-light.png) ![Edited message, with the Edited mark](screenshots/chat-edit-dark.png)

![A blocked friend](screenshots/friends-blocked.png) ![Friends again after Unblock](screenshots/friends-unblocked.png)

![Your friends backup code](screenshots/friends-backup.png) ![The backup code in dark mode](screenshots/friends-backup-dark.png)

![Friends restored from the code on a fresh browser](screenshots/friends-restored.png)

## Tech stack

- **Node.js + Express** — static hosting and REST endpoints (`/api/online-count`, plus the friends backup-code sync/restore API).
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

> The server needs no database. Pairs, messages and files live only in memory for as long as the chat lasts. The only files on disk are `data.json` (friend pairs, block pairs, the **friends'** conversation history and the friends **backup-code vaults** — random device ids, message text and timestamps only; the vaults additionally hold the nicknames their owner gave their friends, readable only with the 28-character backup code; stranger chats are never stored) and `reports.log` (created only when someone reports a chat). Delete both and nothing else is lost. On hosts that provide a `DATA_DIR` (ZCode Sites, Render disks), both files are written there so they survive restarts.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port the HTTP + Socket.IO server listens on |
| `DATA_DIR` | app folder | Where `data.json` and `reports.log` are written (friendships, blocks, friends' history). Set it on hosts that give your app a writable data volume |
| `ALLOW_CLIENT_GEO` | off | Test only. Set to `1` to let a socket client declare its own country (`setInterests` with a `location`) — used by the local test bots to simulate people in Bangladesh, Hong Kong, etc. Leave it off in production: with it off, a client-supplied location is ignored and every visitor's country comes from the server's own detection |

Optional matchmaking signals (sent by the client): interests (comma-separated keywords), identity and "looking for" filters — used to prefer similar strangers, with random fallback.

The country of every visitor is detected **server-side**: a CDN country header (`cf-ipcountry`, as set by Cloudflare) wins when present; otherwise the connection IP is looked up (ipapi.co, then ipinfo.io, then ipwho.is). Clients cannot fake it: the browser never sends a country, and a client-supplied `location` is ignored unless the server was started with `ALLOW_CLIENT_GEO=1` (test mode). The "Only Bangladesh" scope (`matchCountry: "BD"`) only ever pairs two connections that the server itself placed in Bangladesh.

## Project structure

```
ochena/
├── server.js                 # Express + Socket.IO: matchmaking, relay, friends, file pass-through
├── package.json
├── data.json                 # created at runtime: friend pairs, block pairs, friends' history and backup-code vaults (random ids; stranger chats are never stored)
├── reports.log               # created at runtime: reported chats (last 50 messages)
├── public/
│   ├── index.html             # Home, 18+ gate and the chat screen
│   ├── help.html              # Help Center, feedback, terms, privacy, safety pages
│   ├── assets/
│   │   ├── js/                # chat.js (chat app), interests.js (match-by-interests picker), help, feedback, theme-init scripts
│   │   ├── css/               # Main stylesheet + info-page styles (light and dark)
│   │   ├── fonts/             # Noto Sans Bengali
│   │   └── img/               # Share card and safety illustrations
│   ├── favicon.svg / favicon.ico / apple-touch-icon.png
└── screenshots/               # Screenshots used in this README
```

## Socket.IO events (cheat sheet)

| Event | Direction | Payload |
| --- | --- | --- |
| `newMatch` / `setInterests` | client → server | start matchmaking. `newMatch` carries the gate-screen scope: `{ matchCountry: "BD" }` for Only Bangladesh, `{ matchCountry: "" }` for Worldwide, plus the interests pick when it is on: `it: [ids]` (any number of the 21 picker interests — an empty `it` with `un` set means campus-only matching) and `un: "nsu"` (optional university code). `setInterests` also accepts a `location` (`{ country, countryCode }`), honored only when the server runs with `ALLOW_CLIENT_GEO=1` |
| `partner` / `searching` / `clearChat` | server → client | match found / still looking / wipe the old conversation. `partner` carries `{ country, countryCode, you: { country, countryCode }, interests, uni }` — the stranger's country plus your own (so the header flag pill appears only when the two differ), `interests` = only the ids you BOTH picked, `uni` = the university code only when you both picked the same one |
| `chatMessage` | both ways | `{ id, text, reply?: { id, who, text } }` or `{ id, file: { name, type, size, data } }` |
| `messageReaction` | both ways | `{ id, emoji }` — emoji name or `""` to remove |
| `messageEdit` | both ways | `{ id, text }` — edit a text message you already sent; both copies show the new text with an "edited" mark, quotes and history included |
| `typing` / `message-seen` | both ways | typing indicator / read receipt |
| `onlineCount` | server → client | live user count |
| `partner-left` | server → client | the stranger disconnected |
| `device` | client → server | `{ id }` — this phone's random 12-hex device id, sent on every connect. The only identifier the server ever knows |
| `endChat` | client → server | leave the chat and the waiting queue without closing the connection (people with friends stay reachable) |
| `fr:offer` | server → client | both sides sent 10 text messages: show the "Not strangers anymore?" card (once per chat) |
| `fr:add` / `fr:yes` / `fr:no` | client → server | my answer to the offer / their request |
| `fr:sent` / `fr:req` / `fr:done` / `fr:off` | server → client | request sent, waiting — they said yes first — friendship created (`{ id }` = the friend's device id) — the card goes away |
| `fr:list` | client → server | `{ ids }` — ask for the online status of my friends |
| `fr:status` | server → client | `{ l: [{ id, st: on\|busy\|off }], gone: [ids] }` — statuses plus friendships that no longer exist |
| `fr:invite` / `fr:accept` / `fr:decline-invite` / `fr:cancel-invite` | client → server | invite a friend to chat / accept / decline / cancel (30 s window, rate limited) |
| `fr:incoming` / `fr:decline` / `fr:invite-cancelled` | server → client | a friend invites you — your invite was answered (`why`: off / busy / later / slow / timeout / gone) — the invite went away |
| `fr:remove` | client → server | remove a friend (the other side is told `fr:gone` at once) |
| `fr:blocked` | server → client | you blocked this friend in a chat: their entry moves to the Blocked section of the friends sheet (name kept on your phone) |
| `fr:unblock` | client → server | `{ id }` — lift your block of a friend; the suspended friendship comes back to life (unless it expired) |
| `fr:unblocked` | server → client | `{ id, ok }` — the unblock answer: `ok: true` = friends again (the entry returns to the friends list), `ok: false` = the friendship expired while blocked (the entry is dropped) |
| `fr:history` | both ways | client sends `{ id }` when a friend chat starts; server answers `{ id, msgs: [{ me, x, t, e }] }` — the friends' archived conversation, `me` telling whose message it was, `e` = edited. Stranger chats have no history |
| `report` / `block` | client → server | `{ reason }` — report the current partner (chat ends, friendship ends for good, the last 50 messages go to `reports.log`) / block them (chat ends, matching stops; a blocked friend is only suspended and can be unblocked) |

Two plain REST endpoints complete the friends backup code (no socket needed, rate-limited per IP):

| Endpoint | Direction | Payload |
| --- | --- | --- |
| `POST /api/friends/backup` | client → server | `{ uid, fr, bl, code? }` — sync the vault (device id, friends, blocked friends with their nicknames). With `code` the same vault is updated; without it a new code is created. Answers `{ ok, code }` |
| `POST /api/friends/restore` | client → server | `{ code }` — open the vault. Answers `{ ok, uid, fr, bl }` (404 for an unknown code) |

Client-side, the browser keeps everything in `localStorage`: `oc_device` (your random 12-hex id), `oc_friends` / `oc_blocked` (your lists with the nicknames), `oc_backup` (your backup code). On the server, the vaults live in `data.json` next to the friend pairs.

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
