# AGENTS.md

Notes for AI coding agents (and the people driving them) working on TV Tender. Read
[CONTRIBUTING.md](CONTRIBUTING.md) too: its rules apply to every change. This file adds what an agent needs to
work well in this repo.

## What this is

A self-hosted manager for IPTV subscriptions people already pay for. An admin adds each person's Xtream Codes
or M3U subscription, picks the categories they watch, fixes the TV guide, and gives every TV its own Xtream
login. TVs (TiviMate, IPTV Smarters, …) talk to TV Tender as if it were an Xtream server. The typical admin
looks after the TVs of family members who live elsewhere, so they never have to touch the TV themselves.

Read "How it works" in [README.md](README.md) before changing anything in `src/app/player_api.php`,
`get.php`, `xmltv.php`, `live/` or `timeshift/`.

## Hard rules

Changes that break these won't be merged, however they're argued:

- **Video never passes through the server.** Playing a channel is a 302 redirect to the provider. No proxying,
  no transcoding, no "just buffer a bit". This is why it runs on a Raspberry Pi or a 1 GB VPS.
- **Provider logins never leak.** Provider passwords, playlist URLs and stream URLs (which carry logins) are
  stored encrypted with `APP_SECRET`. They must never appear in logs, error messages, admin pages (beyond the
  playlist's own settings), API responses or test output. When you surface a provider error, strip the URL
  and the credentials first.
- **Hidden means hidden.** A category or channel the admin hid must never reach a TV: not in lists, search,
  info endpoints, guides or redirects (answer 404). Check every new player-facing endpoint for this.
- **No tracking, no phoning home, no hosted images.** Outside calls only go to the provider and guide feeds
  the admin added, plus the public data sources already in `src/lib`, and ntfy once the admin turns on phone
  notifications (names and details only if they ask for them). Don't add new ones without discussing it in an issue
  first.
- **No provider or content.** Never add playlists, provider addresses, channel sources or anything that
  supplies content. Presets are limited to free XMLTV guide feeds whose terms allow it.
- **The app never gets Docker access.** The app container has no Docker socket and no host files
  (`cap_drop: [ALL]`). Only the applier container (`install/applier.sh`) has Docker access. It acts on a fixed list
  of requests and checks each one again itself. To let admins change something on the host, add a narrow
  action there (with refusal tests in `test-applier.sh` and `install-test.yml`); never pass commands, file
  paths or free text through.
- **Memory stays flat.** The app container runs with `mem_limit: 448m`. Provider catalogs can be huge
  (100k+ channels, 180k+ movies, 50 MB+ JSON or XMLTV). Stream big downloads to disk or through a streaming
  parser (`saxes`, `stream-json`); never `await res.json()` or read a whole feed into memory. Don't store a
  whole movie or series catalog in the database. Measure peak RSS for anything that touches a big list.

## Commands

Node 22+, any Postgres for local development. No Docker needed.

```sh
npm install
npm run typecheck                     # tsc --noEmit
npm run db:migrate -- --name <change> # after editing prisma/schema.prisma
npx prisma generate                   # after switching branches (see Gotchas)
cd e2e && npm install && npm test     # full end-to-end run (builds the app first)
E2E_PHONE=1 npm test                  # the same on a phone-sized screen
```

CI (`.github/workflows/build.yml`) runs the schema check, type check and image build on every push and PR. The
e2e suite is not in CI: run it locally before asking for review, and say in the PR that you did.

## Where things are

- `src/app/` (Next.js 15 App Router, React 19)
  - `admin/`: the admin website
  - `player_api.php/`, `get.php/`, `xmltv.php/`, `live/`, `timeshift/`: what TVs talk to
  - `account/`, `profiles/`: pages for people who sign in themselves
- `src/lib/`
  - `sync.ts`, `xtream.ts`, `m3u.ts`: channel sync from providers
  - `player.ts`: what a TV login may see
  - `redirect-stream.ts`: the redirect to the provider's stream
  - `epg/`: guide feeds, matching (`match.ts`), refresh (`refresh.ts`), serving (`serve.ts`), event/PPV
    channel guides (`events.ts`), feed preview (`preview.ts`)
  - `alerts.ts`, `activity.ts`, `audit.ts`: alerts, last-seen activity and the admin audit log
- `src/components/`: shared UI (`MessageBar`, `Status`, `SubmitButton`, `FeedTable`, …)
- `prisma/`: schema and migrations
- `install/`: installer, compose file, the applier (`applier.sh`, with `test-applier.sh`), example Caddyfile
  - `src/lib/network.ts` is the app's side of the applier's file protocol (Settings → Network)
- `e2e/`: browser checks (`checks.mjs`) against a fake Xtream provider (`provider.mjs`)
- `site/`: the marketing site (static)

## Conventions

**Code**
- Server components and server actions by default; client components only where the browser has to do
  something.
- Comments say *why*, not what. Keep the file-top comment that explains what a module is for.
- Few dependencies. Don't add a package for something a few lines can do. Prisma, Next.js, Postgres and Node
  majors are upgraded by hand, never in passing.
- Big SQL work uses `unnest(...)` batches (see `refresh.ts`). Several `OR` keys in one Prisma `where` silently
  override each other: wrap them in `AND`.
- Every admin change that matters goes through `audit()`.

**Database**
- Every schema change ships as a Prisma migration. Migrations run at start-up on existing data, so they must
  work on a populated database.
- Never edit a migration that has been released.

**UI**
- Plain CSS in `src/app/globals.css` with design tokens (`--panel`, `--border`, `--accent`, `--muted`, …), a
  dark Fluent-style look. No Tailwind, no CSS-in-JS, no component library.
- Reuse what's there before adding anything new:
  - `.card`, `.list-row`, `.statstrip`/`.stat`, `table.dense`, `.badge`
  - `MessageBar` for messages; `Status` for state icons and labels
  - `SubmitButton` for any form button (busy state; `formAction`/`shared` when a form has two buttons)
- Colors carry meaning: blue (accent) = info, green = OK, orange = warning, red = error. Don't use them for
  decoration.
- Phones matter. `table.dense` drops its header row under 760px, so a number-only cell needs a label that
  shows only on phones (see `.m-label` in `FeedPreview.tsx`). Run `E2E_PHONE=1 npm test` after layout changes.
- UI changes need screenshots in the PR before they're final (`e2e/shots/` and `e2e/shots-phone/`).

**Words**
- The admin may not be technical. Use plain language: "channels would get a guide", not "EPG coverage
  delta".
- Get singular and plural right ("1 channel", "2 channels").
- Errors say what happened and what to try.
- Don't repeat the same word in a label, a badge and a heading.
- "Playlist" is a provider subscription, "player" or "TV" is a TV login, and "person" is who watches.

## Testing

- Change what a page or endpoint does → add or extend a step in `e2e/checks.mjs`. Need provider behavior
  that isn't there yet → add it to `e2e/provider.mjs`.
- The suite has to end with `N/N passed` and "No page errors, console errors or 5xx/404 responses". Save its
  output to a file and read the exit code: piping to `tail` hides it.
- Steps share one throwaway database and run in order. Earlier steps change data later ones see (e.g. NHL
  Network is set to "No guide" before the guide-feed preview step). Read the steps before yours, and leave
  things as you found them.

## Gotchas

- **Switching branches:** run `npx prisma generate` before e2e. The e2e build reuses the generated client,
  and a stale one makes most pages 500.
- **`E2E_SKIP_BUILD=1`** reuses the last build. Use it only when nothing under `src/` changed since that build.
  If `checks.mjs` failed to load, nothing was built.
- **Shell backslashes:** writing code through a shell heredoc, `sed` or `node -e` strips regex backslashes
  (`\s` → `s`). Write such code with a file editor, and run `node --check e2e/checks.mjs` before the suite.
- **Don't run `next build` while e2e is building:** they share `.next` and hang.
- **Windows:** e2e uses the installed Chrome (`E2E_BROWSER=chrome`, the default). Playwright scripts outside
  the suite need `chromium.launch({ channel: "chrome" })`.

## Pull requests

- Small and focused, one feature or fix each. For anything bigger, agree the approach in an issue first.
  Stacked PRs are fine for large features.
- Never put a provider address, playlist link, login or `.env` content in code, tests, screenshots, logs or PR
  text. Use `provider.example`, `user`/`pass`.
- Don't bump the version or tag a release. The maintainer does that (release candidates are `vX.Y.Z-rc.N`).
  You may add a line under the next version in `CHANGELOG.md` if asked.
- If an AI assistant helped write a commit, say so in the commit (for example a `Co-Authored-By:` trailer).
- In the PR, say what you tested: e2e result, phone run if layout changed, and memory numbers if you touched
  sync, guides or anything that reads provider lists.
