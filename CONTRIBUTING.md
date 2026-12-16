# Contributing

Thanks for helping. Bug reports, fixes and ideas are all welcome.

## Never share provider details

Issues, pull requests, logs, screenshots and test data are public. **Never post a provider's server address,
a playlist link, a username or password, or an `.env` file.** Replace them with `provider.example`,
`user`/`pass` and so on before posting. If you've posted one by mistake, change that password with your
provider; editing the post isn't enough.

Requests to support, recommend or add a particular provider or channel source will be closed: TV Tender works
with whatever subscription you bring and doesn't link to any.

## Bugs and ideas

Open an issue with the template. For bugs, the version (Admin → Settings → About this server), how you
installed it, what you did and what happened is usually enough. `docker compose logs app` often shows the
cause; check it for logins before pasting.

For anything bigger than a small fix, open an issue first so we can agree on the approach before you spend
time on it.

## Pull requests

1. Set up the development environment (README → Development).
2. Keep changes focused: one fix or feature per pull request.
3. `npm run typecheck` passes, and so do the end-to-end checks (`cd e2e && npm test`). Add a check to
   `e2e/checks.mjs` when you change what a page does.
4. Database changes come with a Prisma migration (`npm run db:migrate -- --name <change>`). Migrations run on
   every start, so they must work on existing data.
5. Write for the people who'll read it: labels and messages in plain language (the admin may not be technical),
   comments that say why rather than what.

Some things TV Tender deliberately doesn't do. Pull requests that change these won't be merged:

- **Video never passes through the server.** Streams are redirects to the provider.
- **No hosted images.** Logos are hotlinked from their source.
- **No tracking or phoning home.** The only outside calls are to the providers and guide feeds you add, and
  the public logo, channel-data and sports-schedule sources it uses (all listed in the code under `src/lib`).

By contributing you agree that your contribution is licensed under the project's license (AGPL-3.0).
