# End-to-end checks

Drives TV Tender in a real browser the way an admin would, against a throwaway local setup:
an embedded Postgres, a fake Xtream provider (`provider.mjs`) and the production build of the app.
Nothing touches the real server or any real provider.

```sh
cd e2e
npm install      # once
npm test         # builds the app, runs every check, cleans up
```

It prints ✔/✘ per step and exits non-zero if any step fails or a page logs an error.
Screenshots of the main pages land in `e2e/shots/`.

What it covers (`checks.mjs`): sign-in, Home and its getting-started checklist, adding Xtream / get.php /
plain M3U playlists (unassigned), a wrong provider password, categories, guide matches, logos, EPG, the
playlist tester, People (add a person, give playlists from the pool, add players, switch a player's
playlist, idle alerts, unassign rules), the TV-app endpoints (`player_api.php`, `get.php`, `xmltv.php`,
`/live/...` redirect), TV Tender apps (setup codes, the switch in Settings), alerts settings, How to, a person who signs in (their pages, no admin access,
removing their login), deleting a person, sign-out.

Options (environment variables):

| Variable | Default | |
|---|---|---|
| `E2E_SKIP_BUILD` | unset | `1` reuses the existing `.next/standalone` build |
| `E2E_BROWSER` | `chrome` | `msedge`, or `chromium` (run `npx playwright install chromium` first) |
| `E2E_APP_PORT` / `E2E_PG_PORT` / `E2E_PROVIDER_PORT` | 3199 / 54329 / 54400 | change if they clash |
