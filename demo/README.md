# The public demo

Lets people click around TV Tender before installing it. Only for a public demo: you don't need this folder to run TV Tender.

It runs an ordinary, unchanged release. `gate.mjs` stands in front of it and:

- **signs visitors in** as the demo's admin. The sign-in stays inside the gate; nobody receives it.
- **allows only listed changes** (`rules.mjs`). Visitors share one demo, so nothing anyone types is stored: only changes made by picking something go through, and every field is checked. Anything not listed is refused, including actions added to the app later.
- **closes everything else**: sign-in, accounts, and the addresses TV apps use.
- **puts everything back** every hour, or 10 minutes after the last change. Dates move along, so "2 minutes ago" stays true.
- **plays the TV provider** (`provider.mjs`): made-up channels, guide and logos. No video.

The app has no way out to the internet (see the networks in `docker-compose.yml`).

## Try it here

After `npm run build` in the main folder and `npm install` in `e2e/`:

    node demo/local.mjs      # then open http://localhost:3200
    node demo/test.mjs       # in another window: checks it as a visitor and as an attacker

## On a server

Copy this folder there and follow the top of `docker-compose.yml`. Allow about 700 MB of memory.
A new release: change the version in `docker-compose.yml`, run `docker compose up -d`, and the demo fills itself again. Run `demo/test.mjs` against that version first: `DEMO_URL=https://… node demo/test.mjs`.

## The tour on the website

`site/tour` is a click-through tour made from this demo: saved pages that need no server. Its files are generated, so don't edit them. To make it again after the admin changes, start the demo fresh and run:

    npm install --no-save esbuild
    node demo/tour.mjs
    node demo/tour-test.mjs            # or with --serve, to look at it on http://127.0.0.1:3201/tour/
