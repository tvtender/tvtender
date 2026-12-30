<h1><picture><source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg"><img src="brand/logo-light.svg" alt="TV Tender" height="44"></picture></h1>

Look after other people's TVs from one place. TV Tender is a self-hosted manager for IPTV subscriptions you
already pay for: add each person's Xtream Codes or M3U subscription once, pick the categories they actually
watch, fix up the TV guide, and give every TV its own login for TiviMate, IPTV Smarters or any other Xtream
Codes player. When something changes, you change it on your server, and nobody has to touch their TV.

Website: **[tvtender.app](https://tvtender.app)** · Questions and ideas: **[r/tvtender](https://www.reddit.com/r/tvtender/)**

It was built for running the TVs of family members who live elsewhere (parents, grandparents) without
talking anyone through a settings menu on the phone.

**Video never goes through your server.** Players ask TV Tender for the channel list and guide; when they start
a channel they get a redirect and stream straight from the provider. A Raspberry Pi or a 1 GB VPS is plenty.

[![Watch the film: light runs from one house to every home on a snowy street](site/img/film-poster.webp)](https://tvtender.app/#demo)

**[Watch the film](https://tvtender.app/#demo)** (1:27, with sound). <sub>Music: [Night Owl](https://freemusicarchive.org/music/Broke_For_Free/Directionless_EP/) by Broke For Free, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), shortened, with sound effects added.</sub>

![Home: which TVs are online, whether every playlist works, guide coverage and open alerts](site/img/admin-home.webp)

<details>
<summary><strong>More screenshots</strong></summary>

**People:** every TV has its own tile, with its playlist, channels, setup link and login.

![People: each person's TVs as tiles](site/img/admin-people.webp)

**Guide:** how many channels have a guide, for each playlist.

![Guide: coverage by playlist](site/img/admin-guide.webp)

</details>

> [!IMPORTANT]
> **TV Tender does not host, provide, sell or link to any IPTV service, channels, streams or content.**
> It's management software only: it organizes subscriptions you already have from a provider of your choice.
> The project has no affiliation with any provider and includes no playlists, server addresses or logins.
> You're responsible for making sure your subscriptions and how you use them are legal where you live and
> allowed by your provider's terms. See [Disclaimer](#disclaimer).

## Choose a TV app

You don't need ours. TV Tender works with **TiviMate, IPTV Smarters and any app with an Xtream Codes login**, so the TV
can keep the app they already know.

There's also **[TV Tender Player](https://github.com/tvtender/tvtender-android)**, a simple free app for Android TV and
Google TV that sets up with one code. It does nothing without a TV Tender server. On the TV, install the app
*Downloader* and enter **6976989**. More: [tvtender.app/players](https://tvtender.app/players/).

## Install

**On a Windows PC:** download the installer, no Docker needed. See [docs/windows.md](docs/windows.md).

**On Linux:** you need a machine that stays on (a small VPS, a home server, a Raspberry Pi 4 or 5) with
[Docker](https://docs.docker.com/engine/install/) and its Compose plugin. On Proxmox, see
[docs/proxmox.md](docs/proxmox.md) for the container to create first. Then:

```sh
curl -fsSL https://github.com/tvtender/tvtender/releases/latest/download/install.sh | sh
```

The installer ([read it first](install/install.sh) if you like) works only inside `~/tvtender`. It downloads
the compose file, writes `.env` with freshly generated secrets, starts TV Tender and prints something like:

```
TV Tender is running.
  Open:        http://192.168.1.10:3100/setup
  Setup code:  K7QF-2M9X
```

Open that address, enter the setup code with your email and a password, and you're the admin. The code works
once; if you lose it, `cd ~/tvtender && docker compose logs app | grep "Setup code"` shows it again.

Without curl-to-shell: download `docker-compose.yml` and `.env.example` from the
[latest release](https://github.com/tvtender/tvtender/releases/latest) (or [install/](install/)) into a
folder, copy `.env.example` to `.env`, fill in the two secrets, `chmod 600 .env` and run `docker compose up -d`.

### Which setup?

On a home network the installer asks nothing: TV Tender starts on that network
(`http://<server-ip>:3100`). When TVs in other homes should reach it too, choose how in
**Admin → Settings → Network**. It checks the setup there (domain, ports, Tailscale), switches, and gives you
5 minutes to press Keep; if you don't, or the new setup doesn't start, the previous one comes back by itself.
On a VPS the installer asks how the players connect, so plain http never faces the internet.
[docs/setups.md](docs/setups.md) walks through each setup.

Settings → Network can't touch Docker from the app itself. A small helper container, the applier
([install/applier.sh](install/applier.sh)), is the only part with Docker access. It accepts one request at a
time from a fixed list (the 7 setups below, a domain, a port), rewrites only the setup lines in `.env` (never
the secrets) and restarts the containers. Switching needs the admin's password again.

| Your situation | Setup | Choice |
| --- | --- | --- |
| Server and TVs in the same house | [**At home**](docs/setups.md#at-home): TVs use `http://<server-ip>:3100`. Give the server a fixed local address in your router | home network → only on this home network |
| TVs in other homes, server on a VPS | [**On a VPS**](docs/setups.md#on-a-vps): point a domain at it, keep ports 80 and 443 free on the server, open only 443 in the firewall. Caddy fetches the certificate | VPS → over HTTPS |
| TVs in other homes, server at home | [**Open to the internet**](docs/setups.md#home-server-open-to-the-internet): forward port 443, dynamic DNS for the domain | home network → also in other homes, over HTTPS |
| … and you can't or won't open ports (CGNAT) | [**Over Tailscale**](docs/setups.md#home-server-over-tailscale): remote TVs join your private network, nothing opened | home network → also in other homes, over Tailscale |
| You already run Caddy, nginx, Traefik… | [**Your own reverse proxy**](docs/setups.md#your-own-reverse-proxy): proxy to `127.0.0.1:3101`. [install/Caddyfile.example](install/Caddyfile.example) is ready-made | either → my own reverse proxy |

For example, a first install on a Raspberry Pi with every TV in the same house:

<img src="site/img/installer.png" width="760" alt="The installer in a terminal: it asks where the server is (home network) and where the IPTV players are (only on this home network), checks port 3100 is free, starts TV Tender, then prints the address to open with a one-time setup code, the address to use on each TV, and a to-do list: reserve the server's address in the router and back up the .env file">

From the terminal instead (asks every question, keeps your secrets and data):

```sh
curl -fsSL https://github.com/tvtender/tvtender/releases/latest/download/install.sh | sh -s -- --reconfigure
```

For scripted installs, `SERVER=home|vps` and `PLAYERS=local|https|tailscale|proxy` (with `DOMAIN=` for HTTPS
or your own proxy) choose the setup. A cloud server with a private address (some clouds give one) looks like a
home network to the installer: use `SERVER=vps` there.

> [!TIP]
> Video never goes through the server, so a home server on ordinary broadband is enough for TVs in other
> homes: its upload speed doesn't matter.

### First steps in the app

1. **Admin → People**, **+ Add a person**: add the people who will watch. With *Watches TV only* they
   need only a name and never use the website; you run everything for them.
2. **Admin → Playlists**, **+ Add playlist**: choose **Xtream Codes** or **M3U playlist** and who it
   **Belongs to**. The login is tested and the first channel sync starts (large providers take a minute or two).
   - An M3U link of the form `get.php?username=…&password=…` is added as Xtream Codes when that login works,
     which also gives catch-up and the provider's guide.
   - Some providers block M3U downloads (an error such as HTTP 884): add those as Xtream Codes.
3. On the playlist's **Categories** tab, choose categories and hide everything they don't watch.
4. **Admin → Guide**: add free guide feeds from the presets if the provider's guide is incomplete. After the
   refresh, the playlist's **Guide** tab lists channels still without a guide.
5. Back in the person's card, **+ New player** for each TV. In the TV app choose **Xtream Codes**
   (Smarters: "Login with Xtream Codes API") and enter the server address, username and password shown
   (later: **Show login** on that TV's tile).
   Someone else at the TV? **Create setup link** makes a page for their phone (link or QR code) with the steps and
   everything to type in. It works like the login itself, until the TV connects or for 7 days.

Home walks you through all of this for the first TV.

The provider's connection limit still applies across every player using that playlist.

### Updating

Run the installer again. It makes a backup, fetches the latest release, pulls the new images and restarts, keeping
`.env` and your data. Database changes are applied on start. (By hand:
`./backup.sh && docker compose pull && docker compose up -d`.)
Admin → Settings → Updates tells you when there is a new version: click Check for updates, or turn on the
monthly check (off by default).

### Backups

Every night after 3:15, TV Tender saves a compressed copy of its database in `~/tvtender/backups/` and keeps the
newest 14 (a few MB each; guide programs are left out because the next refresh rebuilds them). The installer also
makes one before every update, and `~/tvtender/backup.sh` makes one any time. The time is in the `TZ` from `.env`
(UTC if there's none).

Installed before 0.9.8? Run the installer again to get the nightly backups. If you had added `backup.sh` to your
crontab, you can take that line out.

Admin → Settings → About shows the last backup, and an alert tells you when there's been none for 3 days (Settings → Alerts).

They protect against mistakes and bad updates, not against the disk failing. Copy the backups to another machine too, and **keep a copy of `.env` separately** (a password manager is
ideal). Provider logins in the database are encrypted with `APP_SECRET` from `.env`: a backup restored
without the same `.env` can't read them, and every playlist would have to be added again.

Restore (stops the app, replaces the database, starts the app):

```sh
cd ~/tvtender
docker compose stop app
docker compose exec -T db sh -c 'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < backups/tvtender-YYYYMMDD-HHMMSS.dump
docker compose start app   # then Admin → Guide → Refresh now
```

Moving to a new server: install there, stop it, copy your `.env` over the new one, restore a dump, start.

### Forgot your password

On the server, see which accounts can sign in, then give yours a new password:

```sh
cd ~/tvtender
docker compose exec app node scripts/reset-password.mjs
docker compose exec app node scripts/reset-password.mjs you@example.com
```

It prints the new password once and signs that account out everywhere. If sign-in then says there were too many
tries, wait 15 minutes. On Windows, see [docs/windows.md](docs/windows.md#forgot-your-password).

### Plain-http player address

Streams are redirects to the provider, and most providers only have `http://` servers. Some Android apps
(those using the stock ExoPlayer, e.g. many "IPTV Player" apps) refuse to follow a redirect from an https
server to an http provider: they log in and list channels, then every channel fails. TiviMate, IPTV Smarters,
VLC and mpv-based players follow it fine. On the home-network setup everything is http already.

For the others, behind HTTPS, give players a second, plain-http address. This needs your own reverse proxy:

1. Add a DNS record for it (e.g. `tvp.example.com`) pointing at the same server.
2. Add the `http://tvp.example.com` site from [install/Caddyfile.example](install/Caddyfile.example). It
   serves only the player paths and sends everything else to the https site, so the website and sign-in never
   run over http.
3. Set `PLAYER_HTTP_URL=http://tvp.example.com` in `.env` and run `docker compose up -d`. Players that log in
   on that address get http links throughout.
4. Behind Cloudflare: "Always Use HTTPS" applies to the whole zone, so switch it off and add a Redirect Rule
   instead: when `(not ssl) and http.host ne "tvp.example.com"`, redirect to
   `concat("https://", http.host, http.request.uri.path)` (301, keep the query string).

The TV login's password travels unencrypted on that address. The provider's own login already does, in
every stream redirect to an http provider, so this adds little; use it only for apps that need it.

### Configuration

Set in `~/tvtender/.env`, then `docker compose up -d`. [install/.env.example](install/.env.example) has them
all with comments.

| Variable | Default | Purpose |
| --- | --- | --- |
| `POSTGRES_PASSWORD`, `APP_SECRET` | generated | database password; encryption key for stored provider logins. **Back up** |
| `COMPOSE_PROFILES` | `http` | `http`, `https`, or empty for your own reverse proxy |
| `PORT` | `3100` | port for the home-network setup (`BIND` limits it to one address) |
| `DOMAIN` | – | domain for built-in HTTPS |
| `PUBLIC_URL` | address you opened | address handed to TV apps, e.g. `https://tv.example.com` |
| `APP_PORT` | `3101` | port on `127.0.0.1` for your own reverse proxy |
| `PLAYER_HTTP_URL` | – | optional plain-http address for TV apps (see above) |
| `TZ` | `UTC` | server time zone, e.g. `Europe/London` |
| `GUIDE_DAYS` | `3` | days of guide kept, 1–14 (default only; Admin → Settings wins) |
| `LOGO_LIBRARY` | `on` | fallback logos from the tv-logos library (default only; Admin → Settings wins) |
| `XTREAM_USER_AGENT` | `okhttp/4.12.0` | User-Agent sent to providers |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | – | optional [Cloudflare Turnstile](https://www.cloudflare.com/products/turnstile/) check on the sign-in page |
| `TVTENDER_IMAGE` | `ghcr.io/tvtender/tvtender:latest` | pin a version, e.g. `…:0.1.0` |

## Features

- **People-first admin.** The admin works with three things: **people**, their **playlists** (subscriptions)
  and their **players** (one login per TV app). Admin → Home shows whether everyone is OK; Admin → People has a
  card per person with their playlists, and a tile for each of their TVs. Switch a player to another playlist from a dropdown and it
  keeps its login, so nothing changes on the TV. Several players can share one playlist.
- **Managed people** need only a name and have no website login: the admin runs their playlists and players.
  People who can sign in see their players on their Account page and can rename their own playlists.
- **Unassigned playlists.** Add a playlist without an owner, set up categories and guide first, and give it to
  someone later.
- **Test a list of playlists**: paste many M3U or Xtream links and check them all at once (login, account
  status, expiry, connections in use, channel counts). Nothing is saved unless you add one.
- **Xtream Codes playlists** with account expiry and connection limit, and catch-up where the provider supports
  it. **M3U / m3u_plus / m3u8 playlists**: groups become categories, `tvg-id`/`tvg-logo` are kept, movies and
  series are skipped, and the playlist's own guide link (`url-tvg`) is picked up automatically.
- **Backup server addresses (DNS failover).** Give one Xtream subscription several server addresses (paste the
  provider's whole DNS list). Every call to the provider tries them in turn, starting with the one that last
  worked, and TVs are always sent to the address that worked most recently. When one goes down they move to a
  backup at their next channel change. Nothing changes on the TV: it only ever knows TV Tender's address.
- **Category picker.** Hide everything nobody watches (a 50,000-channel provider becomes a few hundred), or
  don't import it at all: its channels aren't stored, so the database stays small and syncs are faster. New
  categories can start visible, hidden or not imported.
- **Guide (EPG).** Combines the provider's guide with free public feeds (epgshare01, i.mjh.nz presets, or any
  XMLTV URL) and matches channels automatically: guide ids, names, US/Canadian call signs, local stations by
  network, number and city, and regional sports networks. A review page shows unmatched channels with
  suggestions, and you can match by hand, one by one or all at once with a preview (Match guides now). Each login gets one small XMLTV file with only its channels. A feed
  with the wrong time zone can be shifted. Event slots and 24/7 channels get a guide made from their name
  (optionally every channel without a guide does).
- **Own channel list per player**: instead of the playlist's channels, a TV can get up to 400 hand-picked
  channels in your order, numbered 1, 2, 3…, with your own categories as folders. Copy another player's list,
  or download it as an .m3u backup and load it back.
- **Player activity**: whether a TV is online or idle for days, the app and device, the last channel started,
  when it last fetched the channel list and guide, and how many devices are using a provider against its
  connection limit. Only channel starts are known (streams are redirects); history is kept 30 days.
- **Admin alerts**: a provider down for 2+ hours, the guide refresh failing, a subscription about to expire, a
  backup address failing, or a TV not connecting for days. Alerts open once and clear by themselves.
  Optionally (off by default), TV Tender asks the provider how many streams are in use after each channel
  start: the count shows on People, and an alert names the TVs when every stream was taken.
- **Favorites that stay.** TVs see TV Tender's own channel ids. When the provider renumbers channels, the sync
  re-links them, so favorites and channel lists on the TV keep working. When you move a TV to another
  playlist (even another provider), channels that clearly match by name keep the ids that TV already knew, so
  its favorites carry over; other TVs are not affected.
- **Fallback channel logos** from the [tv-logos](https://github.com/tv-logo/tv-logos) library or the guide
  feed's icons, and current **team logos** for single-team NFL, MLB, NBA and NHL channels. Logos are hotlinked:
  TVs load them from their source, and TV Tender stores and serves no images.
- **Plain-language status** for each person ("working normally", "your provider is having problems, nothing to
  change on your TV", "expired") with a "Check now" button. Xtream accounts get a light check every hour (one
  API call; no stream, no connection used). Channels resync and guides refresh every 12 hours;
  each playlist can sync its channels every 6, 12 or 24 hours, or weekly, instead.
- **Groups of people** (Family, Friends…) to filter People and Playlists.
- **Setup link for a TV**: a page for the phone of whoever is at the TV (link or QR code), with the steps for its app
  and everything to type in. It stops working once the TV connects.
- **Phone notifications**: alerts through the free app [ntfy](https://ntfy.sh), off by default, and without names
  unless you ask for them.
- **Movies & series** from Xtream playlists, off by default: you pick the categories, and which TVs get them.
- **Playback problems**: with TV Tender Player, a TV says when a channel won't play. An alert tells you when a TV can't
  play, or when a channel fails on several.

## How it works

```
 TiviMate / Smarters ──(Xtream login: channel list, guide)──► TV Tender ──(sync, a few times a day)──► Provider
        │                                                        │
        └──────────── video, straight from the provider ◄── 302 redirect
```

### The Xtream protocol, in short

Most IPTV apps (TiviMate, IPTV Smarters and many others) speak **Xtream Codes**, usually just called
"Xtream". It's named after the Xtream Codes server software and is often misspelled "Xtreme". It is a simple
web protocol:

1. The app is given a **server address, a username and a password**.
2. It downloads the account details and channel list from `/player_api.php?username=…&password=…`, an M3U
   playlist from `/get.php?username=…&password=…`, and the guide from `/xmltv.php?username=…&password=…`.
3. To play a channel it opens `/live/<username>/<password>/<channel id>.ts` (catch-up:
   `/timeshift/…`).

The **username and password are part of every URL**. That is how the protocol works, not something an app or
server can opt out of. Channel ids matter too: apps store favorites and recently watched channels by them.

### What TV Tender does with it

TVs always see TV Tender as an Xtream server, whatever kind of playlist is behind it. Each TV gets its own
**TV login** made by TV Tender, never the provider's. TV Tender answers the channel list and guide itself (only
the channels you allowed, with your fixes and its own stable channel ids). For each channel the TV starts, it
checks the TV login and that this TV may watch that channel, then answers with a **redirect to the provider's
stream URL**. The video goes straight from the provider to the TV and never passes through your server.

Provider passwords, playlist URLs and stream URLs (which usually contain logins) are stored encrypted with your
`APP_SECRET`.

## How it's built and tested

TV Tender is written by one person, with [Claude Code](https://claude.com/claude-code) as a coding assistant
(commits it helped with say so). I decide the design, review every change, and run it every day for my own
family's TVs. Nothing is released until the checks below pass.

- **End-to-end browser test** ([e2e/](e2e/README.md)): more than 80 steps in a real Chrome against the production build,
  a throwaway Postgres and a fake Xtream provider. It covers first-run setup, sign-in, playlists of every kind,
  categories, the guide, people and players, the TV-app endpoints (`player_api.php`, `get.php`, `xmltv.php`,
  `/live/` redirects), alerts, moving a TV to another provider, a signed-in family member who must not reach the
  admin, and sign-out. Any failed step, page error, console error or 5xx/404 fails the run. It runs before
  every release, and again on phone-sized screens after layout changes.
- **On every push and pull request** ([build.yml](.github/workflows/build.yml)): schema check, type check and a
  Docker image build.
- **Install test** ([install-test.yml](.github/workflows/install-test.yml)): runs the real installer in a fresh
  VM, in plain-http and HTTPS mode. It checks that the app port is closed to the network, `.env` is private
  (600), a backup works, and running the installer again keeps the existing secrets. It also checks that
  installing into a new folder next to old data stops instead of overwriting anything.
- **Every release** ([release.yml](.github/workflows/release.yml)): a tag must match the version in
  `package.json`. It builds amd64 and arm64 images and a GitHub release with the install files. It then
  installs that release the way a new user would
  ([install-release.yml](.github/workflows/install-release.yml)).
- **Dependencies** ([dependabot.yml](.github/dependabot.yml)): monthly update pull requests that go through the
  same checks. Major upgrades (Next.js, Prisma, Postgres, Node) are done by hand and tested, never merged
  automatically.
- **Database changes** are Prisma migrations, applied at start-up. A migration is never edited once it has been
  released. Every release lists its changes in [CHANGELOG.md](CHANGELOG.md).

## Security notes

- Only the bundled Caddy proxy faces the network (port 3100, or 80/443 with HTTPS). The app listens on
  `127.0.0.1:3101` and Postgres isn't published at all. The proxy sets the visitor's address (`X-Real-IP`)
  that rate limits use, overwriting anything a visitor sends. With your own reverse proxy, make it do the same
  (the example Caddyfile does).
- Exposing the home-network setup (plain http) to the internet with port forwarding sends passwords
  unencrypted. Use the built-in HTTPS for that.
- The app runs as an unprivileged user with all Linux capabilities dropped.
- Sign-in is protected against password guessing: 10 attempts per IP and 20 failed attempts per email per
  15 minutes, at most 2 password checks at a time (so a flood can't slow down TVs), and optional Turnstile.
  Player logins are rate-limited per IP after failures. The first-run setup code is stored only as a hash,
  works once and is rate-limited.
- Behind Cloudflare, keep challenges (Bot Fight Mode, "I'm Under Attack", challenge rules) away from
  `/player_api.php`, `/get.php`, `/xmltv.php`, `/live/` and `/timeshift/`: TV apps can't solve them.
- Treat TV logins like passwords: anyone who has one can use that subscription. Revoke a lost device's
  login from its person's card.
- **A TV can see the provider's login.** The redirect for each channel is the provider's own stream URL, and
  Xtream URLs contain the provider's username and password. So anyone who has a TV login can find the provider
  login by looking at the redirect. This is the price of never sending video through your server. Revoking a
  TV login stops it working in TV Tender, but whoever had it may still know the provider login. If that
  matters, change the password at the provider and update the playlist in TV Tender.
- **Passwords in URLs end up in logs.** TV logins travel in every request URL (see "The Xtream protocol, in
  short"). The bundled proxy keeps no access log. With your own proxy, keep them out of its logs (the example
  Caddyfile does).
- The plain-http address for TV apps (`PLAYER_HTTP_URL`, for apps that can't follow https-to-http redirects)
  sends TV logins unencrypted. Use it only when an app needs it. Most providers' stream URLs are plain http
  anyway.
- The app sends basic security headers itself (no framing, no MIME sniffing, a same-origin referrer policy).
  Add HSTS at your HTTPS proxy if you want it (the example Caddyfile does).

Found a security problem? Please report it privately: see [SECURITY.md](SECURITY.md).

## Development

Node 22+ and any Postgres; no Docker needed.

```sh
cp .env.example .env        # point DATABASE_URL at Postgres, set APP_SECRET
npm install
npx prisma migrate deploy
npm run bootstrap           # prints a setup code (or creates the admin from ADMIN_EMAIL/ADMIN_PASSWORD)
npm run dev                 # http://localhost:3100
```

Schema changes: edit `prisma/schema.prisma`, then `npm run db:migrate -- --name <change>`.
Checks: `npm run typecheck`. Stack: Next.js 15 (App Router), React 19, Prisma 6, Postgres 17.

End-to-end browser checks (no Postgres or Docker needed; everything is throwaway and local, against a fake
provider; see [e2e/README.md](e2e/README.md)):

```sh
cd e2e && npm install && npm test   # builds the app, runs 45 admin/user/TV-app checks in Chrome
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Roadmap

- Profiles: PINs, favorites, kids restrictions
- M3U playlist upload (a file instead of a URL)
- One combined player login across all of a person's playlists, with failover
- Detect and hide dead channels
- A "live sports now" page and category

## License

[GNU AGPL-3.0](LICENSE). You can use, change and share TV Tender freely; if you run a changed version for
other people over a network, you must offer them its source code.

## Disclaimer

TV Tender is software for managing IPTV subscriptions that you obtain yourself. It does **not** host, provide,
sell, resell, recommend or link to any IPTV service, and it contains no channel lists, streams, playlists,
provider addresses or credentials. Video is streamed directly from your provider to your player; it isn't
stored, copied or relayed by TV Tender.

The free guide (EPG) presets point to public XMLTV listings feeds that contain program schedules only, no
video.

You alone are responsible for the subscriptions you add and for complying with copyright law, your
provider's terms and the laws where you live. The authors don't condone using this software with unlicensed
or pirated services. The software is provided "as is", without warranty of any kind, and the authors aren't
liable for how it's used.
