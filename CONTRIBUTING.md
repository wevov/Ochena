# Contributing to Ochena

Thanks for your interest in making Ochena better.

## Getting set up

```bash
git clone https://github.com/<your-username>/ochena.git
cd ochena
npm install
npm start
```

Open <http://localhost:3000> in two browser windows to test matching, messaging, reactions and replies end to end.

## Guidelines

- **No build step.** The frontend is vanilla JavaScript and CSS in `public/`; keep it framework-free and ES5-friendly so it runs everywhere.
- **Keep the design system.** Follow the existing "fresh green" look in `public/assets/css/` — spacing, radii and colors come from the CSS variables already defined there, and every component needs a dark-mode variant.
- **The server stays thin.** `server.js` only matches strangers and relays events; it stores nothing. New features should ride existing events when possible (like `chatMessage` carrying reply metadata) instead of adding persistence.
- **Privacy is a feature.** Nothing that starts storing user data on disk.
- **Bump the cache-bust version** (`?v=`) of any asset you edit in the HTML pages, so returning visitors get the update.
- **Test both themes and both sides** of every chat interaction before opening a pull request.

## Pull requests

1. Fork the repository and create a branch for your change.
2. Make the change, keep commits focused.
3. Describe what changed and how you tested it (two-window test, light + dark).
4. Open the pull request against `main`.
