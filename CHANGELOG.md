# Changelog

What changed in each release. Updating: run the installer again (see the README).

## 1.0.0 (2026-12-24)

The first full release: a new look for the admin pages, on top of everything from the 0.9 versions. Updating works as before: run the installer again, or use the new setup file on Windows. Nothing you've set up changes.

- **A new look for the admin pages.** The menu is on the left, with the number of open alerts beside Alerts; on a phone or in a narrow window it opens with a button. New colors, cards and buttons, and the Inter font, served by TV Tender itself. The EPG page is now called Guide (#68).
- **Home and People.** Home starts with four numbers: TVs online, playlists working, channels with a guide and open alerts. On People every TV has its own tile with its playlist, channels, setup link and login (#69).
- **Playlists.** A playlist's page starts with five numbers: visible channels, guide, streams in use, expiry and owner. Its lists have taller rows with logos on the Guide tab, players show as the same tiles as on People, and setting a guide id or your own logo is in a menu. Playlists can be searched by name or person, and Categories lists them right away (#71).
- **Guide, Alerts, Settings and the rest.** Guide starts with four numbers and shows each playlist's coverage as a bar. Alerts has a button to where each problem is fixed, and lists what was fixed in the last 7 days. Settings shows one section at a time. How to has numbered steps and a search. Sign in, the first-time setup, Network and the link tester match the rest (#72).
- How to has the steps for TV Tender Player when TV Tender apps is on (#73).
- Changing a TV's playlist now says so when every favorite carried over (#75).
- **Fixed:** an alert about a TV that can't play could come up to 15 minutes late, when the report arrived while alerts were already being checked (#70).

## 0.9.15 (2026-12-22)

- **Lighter on the server.** A guide refresh and a channel sync now write only what changed instead of everything: the database stays about a third of the size, small servers have more memory free, and refreshes finish sooner. TVs get their channel list about a third faster, and the Guide and Logos pages open in about half the time. The first start after this update tidies up the database once, which takes a few seconds (#67).
- The download is about 117 MB smaller once unpacked (#67).
- Match guides now leaves out channels in hidden categories (#67).
- On a phone: the selected tab is always in view, People and Sports no longer scroll sideways with long playlist names, alert settings read as sentences, and links are easier to tap (#67).
- A guide feed's address no longer shows the user name and password in it (#67).
- Browser tabs say which page they are (Home, People, or the playlist's name). Settings → Phone notifications has its own link at the top. Red text is easier to read, and a long playlist name no longer breaks up the rows on People (#67).

## 0.9.14 (2026-12-22)

- **Hide a single channel.** On a playlist's Guide page, open a channel's ⋯ menu and choose Hide channel: the playlist's TVs stop getting it, and syncs keep it hidden. Undo it right there, or later on the new Hidden tab. A TV with its own channel list keeps the channels on its list (#66).
- Categories and Movies & series: the lines between rows run straight across again (#66).

## 0.9.13 (2026-12-22)

- The admin pages show when they're busy. Hiding or showing a category changes the row at once and the button spins until it's saved, "fine-tune", filters and tabs show the loading bar, and buttons that gave no sign they were working now do (#65).

## 0.9.12 (2026-12-22)

- TV Tender and TV Tender Player tell each other when one is too old for the other. On People, a TV with an old app shows "app update" and its details say what to do; the app (from 0.3.1 on) says it under Settings → About, with the update button (#61).
- TV Tender Player installs with a short code: open the app Downloader on the TV and enter 6976989. The setup page for a TV says so too (#61).
- The website and README are simpler, with a page for choosing a TV app (#61).

## 0.9.11 (2026-12-21)

- **Alerts on your phone.** Settings → Phone notifications sends new alerts through the free app ntfy, no account needed: turn it on, enter your private topic in the app, send a test. Messages name nobody unless you ask for names and details, because ntfy.sh keeps them for 12 hours; with details, tapping one opens TV Tender. It can also tell you when something is fixed, and use your own ntfy server. Off until you turn it on (#60).
- **Know when a channel won't play.** TV Tender Player (0.3.0 and later) tells the server when a channel fails and when it's back. A TV's details on People list its playback problems, and there's an alert when a TV can't play (3 channels fail within 20 minutes, or one for 10) or when a channel fails on several TVs. Other players can't report this (#60).

## 0.9.10 (2026-12-21)

- An alert when there's been no working backup for 3 days (Settings → Alerts: another number, or off if you back up another way), and Settings → About shows when the last one ran. Backups made by the backup container, the installer, `backup.sh` and the Windows version all count. If you installed before 0.9.8 and haven't run the installer since, this is the reminder: running it turns on nightly backups (#59).

## 0.9.9 (2026-12-21)

- **Set up your first TV:** Home now walks a new admin through it, one step at a time: playlist, channels, guide, person, TV, connect. Steps tick themselves off, a person and a TV can be added right there, and the card goes away once the first TV has connected (or with "Hide this"). It doesn't show on servers where a TV already connects (#58).
- **Setup link for a TV:** a page for the phone of whoever is at the TV, opened from a link or QR code, without signing in. They pick the TV's app (TiviMate, IPTV Smarters, TV Tender Player or another) and get the steps with everything to type in. On People, open a player's details and click Create setup link. The link is as good as that TV's login: it stops working when the TV connects, after 7 days, or when you cancel it (#9, #58).
- If you use your own Caddy with an access log, take the new `log` filter from `install/Caddyfile.example`: it keeps the keys of setup links out of the log.

## 0.9.8 (2026-12-21)

- Nightly backups are automatic with Docker too, as they already were on Windows: a small backup container saves the database in `~/tvtender/backups` every night after 3:15 and keeps the newest 14. Run the installer again to get it. If you had added `backup.sh` to your crontab, you can take that line out (#57).
- The installer makes a backup before every update, and stops without changing anything if that fails. On Windows, TV Tender makes one before an update that changes the database (#57).
- Forgot your password? There's now a command on the server that gives an account a new one (README, docs/windows.md) (#57).
- Security (Windows): sign-in limits can no longer be avoided by sending a made-up address with each try (#57).
- Expired sign-ins, sync history older than 30 days and activity records older than a year are now cleaned up (#57).

## 0.9.7 (2026-12-21)

- A provider that suddenly lists far fewer channels (less than half) no longer wipes your work on them. The channels you have are kept, with their names, numbers, guide fixes and hidden categories; the playlist's page and Alerts say what happened, and TV Tender checks again every hour. If the change is real, choose "Use the new list" on the playlist, or leave it: after 3 days it's used by itself (#56).
- One TV with an old or wrong password no longer shuts out the other TVs in the same home: failed logins are counted per login, with a higher limit for the whole address (#56).
- While a playlist or person is paused, or after too many failed logins, TVs are told to try again later instead of that their login is wrong. TV Tender Player used to forget its login then and ask for a new setup code; this also protects TVs with the current version (#56).
- Fixed: a database hiccup at the start of a channel sync could stop that playlist from syncing until a restart (#56).

## 0.9.6 (2026-12-18)

- TV Tender Player can keep its own favorite teams: picked on the TV (Settings → Sports, or by holding OK on a team card), they replace the household's on that TV's Sports screen. A TV with none of its own still uses the ones set on Admin → Sports (#55).

## 0.9.5 (2026-12-18)

- Sports team cards in TV Tender Player show the team's place in its division again ("8th in Atlantic"), now read from ESPN's standings, and hockey records include overtime losses ("12-17-5") (#54).

## 0.9.4 (2026-12-18)

- Sports for TV Tender Player: TV Tender now gives the TV app live and upcoming games with live scores, the game situation (football down and distance, baseball count and bases), top players and college rankings, each with the TV's own channels that show it, plus a card per favorite team (record, last result, next game). NBA and Formula 1 join the schedule, and NBA teams can be picked as favorites on Admin → Sports. Scores refresh every 30 seconds while a game is on (#53).

## 0.9.3 (2026-12-18)

- TV Tender Player gets tidier guide titles. Many providers put the episode in the title ("Show - Episode") and mark live or new programs with small letters ("ᴸᶦᵛᵉ", "ᴺᵉʷ") or a "Live:" prefix. For TV Tender Player, TV Tender now splits the episode into its own line and turns those marks into Live / New tags. Other players get the guide exactly as before (#52).

## 0.9.2 (2026-12-17)

- The guide sent to players now includes each program's episode title, genres and new / rerun / live marks, which TV Tender already stored but left out. TV Tender Player shows them on a program's details; other players use what they support (#51).
- Phone layout: no page scrolls sideways any more. Channel rows in a channel list have more room (on phones, Move up / Move down are in the ⋯ menu), and bare numbers are labeled ("12 channels") (#50).

## 0.9.1 (2026-12-17)

- Showing or hiding categories or channels no longer starts a full guide refresh. A full refresh now keeps each feed's download, and after a show/hide change a quick update matches the channels again and adds programs only for channels that just got shown, from those downloads. On a big playlist that takes seconds instead of minutes, and the admin stays fast meanwhile. Hidden channels keep their programs until the next full refresh (every 12 hours, or Refresh now). Changing guide days or a feed's time shift still runs a full refresh (#49).
- The admin and user pages show a thin loading bar at the top while the next page loads, and underline the tab you clicked at once (#48).
- The admin calls the Android TV app "TV Tender Player" (#47).

## 0.9.0 (2026-12-17)

- Movies & series from Xtream Codes playlists, off by default. A playlist's Overview has a Movies & series card with a switch, how many categories are shown, and a picker with Movies and Series tabs. New categories start hidden, so nothing reaches a TV until you show it; show or hide all matching a search. Each player has its own switch too, on the playlist's Players tab. TVs get the lists and details from the provider; every play is a redirect to the provider, so video never passes through TV Tender. Plays show up as "Movie: …" or "Series: …", and count toward streams in use. The provider's login and server address are kept out of error and sync messages. Plain M3U playlists are unchanged.
- Turning on movies & series is easier to follow: the Overview card lists the three steps (switch on, show categories, turn on for players) and ticks each one off; the Players tab has a banner with "Turn on for all players", each player gets a badge, and new players get movies & series when the playlist has them on (#42).
- The admin uses American spelling and says "Movies" instead of "Films" (#43); so do the README, docs and website (#44, #45).
- Settings → TV Tender apps: a switch (off by default) for the upcoming TV Tender app for Android TV. With it on, People → player details → Create setup code makes an 8-character code that works once, for 7 days, so the app signs in without typing a username or password on the remote. Turning the switch off cancels unused codes (#46).
- TV Tender for Windows: an installer that runs TV Tender as a Windows service, no Docker needed, with nightly backups and restore. Each release has `TVTender-<version>-setup.exe`. It isn't code-signed, so Windows SmartScreen asks first ("More info" → "Run anyway"). See [docs/windows.md](docs/windows.md) (#39, #41).
- Security: guide links that come from a playlist (url-tvg) may only reach internet addresses, not your own network, checked again on every redirect. Guide links you type yourself still work with local addresses (#40).
- Docs and website: Proxmox guide, setup diagrams and search-engine fixes.

## 0.8.6 (2026-12-08)

- Settings → Network: choose how TVs reach the server in the browser instead of in the installer (only at home, other homes over HTTPS or Tailscale, or your own reverse proxy). It checks the setup (ports, domain, Cloudflare's orange cloud, Tailscale), lists what to do on the router, and switches after you type your password again. Then you have 5 minutes to press Keep, on the old address or the new one; if you don't, or the new setup doesn't start, the previous one comes back by itself and an alert says why. Shows whether the HTTPS certificate works (#25).
- Installer: no questions on a home network. TV Tender starts on that network and everything else is chosen in Settings → Network. On a VPS it still asks how players connect, so plain http never faces the internet. `--reconfigure`, `SERVER=`, `PLAYERS=` and `DOMAIN=` work as before.
- New small container, the applier ([install/applier.sh](install/applier.sh)): the only part of TV Tender with access to Docker. The app only leaves it a request; it checks every request against a fixed list, changes only the setup lines in `.env` (never the secrets) and restarts the containers. Run the installer again to get it.

## 0.8.5 (2026-12-08)

- Preview a guide feed before adding it: a Preview button next to Add feed (Admin → EPG, the free-feed presets, and a playlist's own feeds). It downloads the feed once and shows how many channels would get a guide, how many already have one (the feed would only be a backup), the feed's size and how far ahead its listings go, a row per playlist and a few examples with what's on now. Then Add this feed or Cancel; nothing is stored until you add it. One preview runs at a time, never alongside a guide refresh (#23, #24).
- AGENTS.md: notes for AI coding agents working on the code.

## 0.8.4 (2026-12-07)

- Memory: the app caps glibc malloc arenas (`MALLOC_ARENA_MAX=2` in install/docker-compose.yml), so memory from a guide refresh is handed back instead of staying reserved. On a playlist with ~57,000 channels a guide refresh no longer gets the app killed under the 448 MB limit (#19, #22). Takes effect when you run the installer again, which updates docker-compose.yml.
- Player login details: a Copy button next to the server, username, password and the M3U and EPG links. On an admin page opened over plain http at home it selects the text instead, or says to press Ctrl+C (#20).
- Both by @ibennani, thanks!

## 0.8.3 (2026-12-05)

- Installer: two questions instead of "a domain for HTTPS?": where this server is (home network or VPS) and where your IPTV players are (only at home, other homes over HTTPS, other homes over Tailscale, or your own reverse proxy). It then checks that setup (the domain points here and isn't behind Cloudflare's orange cloud, ports are free, Tailscale is connected), waits for the HTTPS certificate and explains what to check if it can't get one, and prints what to type into each TV plus a short to-do list. A home server with HTTPS also gets the local address for TVs in the house. `--reconfigure` asks again later and keeps secrets and data. `SERVER=` and `PLAYERS=` skip the questions; `DOMAIN=` on its own works as before. New guide: [docs/setups.md](docs/setups.md).
- Player details show the Android version the video player reports when an app sends a made-up one for its channel list (iMPlayer always claims "Android 12; Pixel 5").

## 0.8.2 (2026-12-04)

- EPG: each playlist's row keeps the total and "Review matches" on one line, with where the guides come from on the line below (long numbers no longer push the link down).
- People: "+ New player" is a link that opens the add form, like Account; the "+ New playlist" link left the card (add playlists on Playlists).
- People: a line under each name says how many of their TVs are on and which have gone quiet or never connected; each TV's row shows its app and what it's on ("on CNN, started 12 minutes ago") or when it was last seen and on what. A summary at the top counts people and TVs on now. "+ Add a person" moved to the top and opens the add forms.

## 0.8.1 (2026-12-04)

- A playlist's page is split into tabs: Overview, Players, Categories, Guide, Logos and Settings, with counts on the tabs (players, visible categories, guide coverage). The name, status, Sync and Test buttons sit above the tabs on every one, and syncing or testing keeps you on the tab you're on. Overview keeps the numbers, connection, guide feeds and a short list of the playlist's players; editing and deleting moved to Settings.

## 0.8.0 (2026-12-04)

- Categories can be left out entirely: "Don't import" removes a category's channels and skips them at every sync, so hidden channels no longer fill the database. A playlist's Categories page offers "Don't import hidden categories" in one click (it asks first and says how many own-list entries and favourites use those channels), "Don't import matching" next to the keyword search, and per category. Showing such a category imports it again with a sync started right away. New categories can now start visible, hidden or not imported.

## 0.7.0 (2026-12-03)

- Guide coverage: Admin → EPG and each playlist show how many visible channels have a guide and where the guides come from (the provider's own guide or other feeds, with the share), plus channels that show their name or event. Admin → EPG adds a total for all playlists. The breakdown appears after the next guide refresh.
- Playlist page: the guide refresh is a ↻ button on the guide line.

## 0.6.0 (2026-12-03)

- Guide feeds can be moved in time: ⋯ → Edit times on a feed (Admin → EPG, or a playlist's own feeds) shifts every programme by −12 h to +12 h in 15-minute steps, for feeds with the wrong time zone. Feeds you added can be renamed there too.
- 24/7 channels without a guide get one made from their name ("US: 24/7 SEINFELD HD" shows "SEINFELD" all day) instead of "No information". Settings → Guide → "Channel name as the guide when there is none" (off by default) does the same for every channel without a guide. They stay under No guide on the matches page, so a real guide can still be picked.
- Match guides now…: on a playlist's Guide matches page, the closest guide in your feeds for every channel without one, on one page (watched channels first). Likely ones are chosen for you, the rest say "Check"; nothing changes until Apply. Applied guides count as set by you.
- Streams in use: Settings → Alerts → "A player starts a channel while all of the subscription's streams are in use" (off by default). About 20 seconds after a channel start, one account check asks the provider how many streams are in use; People and the playlist page show "2 of 2 streams in use", and an alert names the TV that started and the other recent starts. TV apps get the real count (active_cons) instead of 0. The hourly provider check records the count too.
- ⋯ menus close when an item is chosen.
- Security: the app sends basic security headers itself (no framing, no MIME sniffing, same-origin referrer), so the one-command install has them too. Keys named `__proto__`, `constructor` or `prototype` in a provider's channel list (or the iptv-org index) are ignored (stream-json advisory GHSA-mjw6-4jj6-33hc).
- README: how the Xtream protocol works and what it means for passwords (a TV can see the provider's login in the redirect; passwords travel in URLs), and a new "How it's built and tested" section.

## 0.5.0 (2026-12-02)

- Moving a TV to another playlist keeps its favourites: channels that clearly match by name keep the channel numbers (ids) the TV's app already knew, for that TV only. Other TVs are not affected. The move's message says how many channels carried over.

## 0.4.0 (2026-12-02)

- Admin → Settings → Updates: a "Check for updates" button, and an optional monthly check (off by default). When a newer version is known, Home shows a note and Settings shows the command that updates. Nothing is installed automatically, and GitHub is only asked when you click or turn on the monthly check.

## 0.3.0 (2026-12-02)

- New logo: a house with a TV in it. In the menu bar, on the sign-in and setup pages, as the browser-tab icon and on tvtender.app; all formats are in `brand/`.

## 0.2.0 (2026-12-02)

- Admin → Settings → About shows the version (with a link to its release notes) and the build.
- Monthly dependency updates (Dependabot) and current versions of the GitHub Actions used to build and test.
- Built-in HTTPS and home-network proxy: Caddy 2.11 (was 2.8).

## 0.1.0 (2026-12-01)

First public release.

- People, their playlists (Xtream Codes or M3U) and their players, one login per TV, managed from one admin site.
- Category picker, own channel list per player, stable channel ids across provider renumbering.
- Guide (EPG): provider guide plus free public feeds, automatic matching (ids, names, call signs, local
  stations, regional sports networks), a review page and manual matches.
- Backup server addresses with automatic failover, plain-language status, hourly account checks, admin alerts
  and player activity.
- Fallback channel logos and team logos, hotlinked.
- One-command install with a first-run setup code, plain http on the home network or built-in HTTPS, nightly
  backup script, images for amd64 and arm64.
