// Fills an empty TV Tender with a made-up family, keeps a copy of it, and puts that copy back on every reset.
import { createCipheriv, createHash, randomBytes } from "node:crypto";

const MIN = 60e3;
const DAY = 86_400e3;
const ago = (minutes) => new Date(Date.now() - minutes * MIN);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The same as src/lib/crypto.ts, so the app can read what is written here. */
function encrypter(secret) {
  const key = createHash("sha256").update(secret).digest();
  return (plain) => {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(":");
  };
}

const PLAYER = "TVTender-TV/0.3.4 (Linux; Android 14; Chromecast)";
const TIVIMATE = "TiviMate/5.1";

async function tables(db, schema) {
  const rows = await db.$queryRawUnsafe(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = '${schema}' AND table_type = 'BASE TABLE'`);
  return rows.map((r) => r.t).filter((t) => !t.startsWith("_"));
}

/** The family, their playlists and TVs. `act` runs one of the app's own actions as the admin. */
export async function seed({ db, secret, tokenHash, act, log }) {
  const enc = encrypter(secret);
  const names = (await tables(db, "public")).map((t) => `"${t}"`).join(", ");
  await db.$executeRawUnsafe(`TRUNCATE ${names} CASCADE`);

  const you = await db.user.create({ data: { name: "You", email: "you@example.com", role: "ADMIN", passwordHash: "no password works here", createdAt: ago(90 * 1440) } });
  await db.session.create({ data: { userId: you.id, tokenHash, userAgent: "TV Tender demo", expiresAt: new Date(Date.now() + 3650 * DAY) } });
  await db.appSettings.create({ data: { id: 1, tvApps: true } });
  await db.backupStatus.create({ data: { id: 1, since: ago(90 * 1440), okAt: ago(9 * 60), okBytes: 4_812_000n } });

  const person = (name) => db.user.create({ data: { name, createdAt: ago(80 * 1440) } });
  const playlist = (owner, name, username, days, addresses = ["line2"]) =>
    db.source.create({
      data: {
        ownerUserId: owner.id, name, username, passwordEnc: enc("demo"), maxConnections: 3, expiresAt: new Date(Date.now() + days * DAY),
        urls: { create: addresses.map((a, priority) => ({ url: `http://${a}.example.com:2095`, priority })) },
        epgSources: { create: { name: `${name} guide` } },
      },
    });
  const tv = (owner, source, name, username, seen) =>
    db.playerLogin.create({
      data: {
        userId: owner.id, sourceId: source.id, name, username, passwordEnc: enc("k7rm42qp"), createdAt: ago((seen ? 70 : 1) * 1440),
        ...(seen && { lastUsedAt: ago(seen.min), lastPlayAt: ago(seen.min + 14), lastChannel: seen.on, lastListAt: ago(seen.min + 95), lastGuideAt: ago(seen.min + 95), lastUserAgent: seen.app }),
      },
    });

  const mom = await person("Mom");
  const dad = await person("Dad");
  const grandpa = await person("Grandpa");
  const yours = await playlist(you, "My subscription", "tv301", 301);
  const moms = await playlist(mom, "Mom's subscription", "tv214", 214, ["line1", "line2", "line3"]);
  const dads = await playlist(dad, "Dad's subscription", "tv5", 5);
  const fresh = await playlist(dad, "New provider", "big365", 365);
  const grandpas = await playlist(grandpa, "Grandpa's subscription", "tv188", 188);
  await tv(you, yours, "Office", "office", { min: 55, on: "World News 24", app: PLAYER });
  const living = await tv(mom, moms, "Living room", "momtv", { min: 0, on: "River City", app: PLAYER });
  await tv(dad, dads, "Den", "dadden", { min: 0, on: "Harbor TV", app: TIVIMATE });
  const kitchen = await tv(grandpa, grandpas, "Kitchen", "gkitchen", { min: 0, on: "Park TV", app: PLAYER });
  await tv(grandpa, grandpas, "Bedroom", "gbedroom", null);

  // The app itself reads the channels and guides, from the made-up provider.
  for (const s of [yours, moms, dads, fresh, grandpas]) {
    await act("syncSourceAction", { id: s.id, tab: "" });
    for (let i = 0; ; i++) {
      const l = await db.syncLog.findFirst({ where: { sourceId: s.id, type: "CHANNELS", status: { not: "RUNNING" } }, orderBy: { startedAt: "desc" } });
      if (l?.status === "OK") break;
      if (l || i > 240) throw new Error(`channels of ${s.name}: ${l?.message ?? "no answer"}`);
      await pause(500);
    }
  }
  log("channels read");
  await act("refreshGuideNow", { back: "/admin/guides" });
  for (let i = 0; (await db.epgSource.count({ where: { lastSyncAt: null } })) > 0; i++) {
    if (i > 360) throw new Error("guides didn't finish");
    await pause(500);
  }
  await pause(2000); // the last feed's numbers are written after its date
  log("guides read");

  // Mom's TV has a short list of its own.
  const find = async (source, wanted) => {
    const rows = await db.channel.findMany({ where: { sourceId: source.id, name: { in: wanted } }, include: { category: true } });
    return wanted.map((n) => rows.find((r) => r.name === n));
  };
  const own = await find(moms, ["River City", "Harbor TV", "North 4", "Park TV", "Weather Now", "World News 24"]);
  await db.playerChannel.createMany({ data: own.map((c, position) => ({ loginId: living.id, channelId: c.id, position, name: c.name, categoryName: c.category?.name })) });
  await db.playerLogin.update({ where: { id: living.id }, data: { customList: true } });

  // What they watched this past week.
  const logins = await db.playerLogin.findMany({ where: { lastUsedAt: { not: null } } });
  const watched = ["River City", "Harbor TV", "Park TV", "World News 24", "Garden Time", "Weather Now", "North 4"];
  const events = [];
  logins.forEach((l, k) => {
    for (let i = 0; i < 14; i++) events.push({ loginId: l.id, kind: "PLAY", channel: watched[(i * 3 + k * 2) % watched.length], at: ago(l.lastPlayAt ? 130 + i * 660 + k * 47 : 0) });
    events.push({ loginId: l.id, kind: "LIST", at: l.lastListAt }, { loginId: l.id, kind: "GUIDE", at: l.lastGuideAt }, { loginId: l.id, kind: "PLAY", channel: l.lastChannel, at: l.lastPlayAt });
  });
  await db.playerEvent.createMany({ data: events });

  // Three things to look at: an address that's down, a TV that can't play, a subscription about to end.
  const broken = await find(grandpas, ["Park TV", "Harbor TV", "North 4"]);
  await db.playbackProblem.createMany({ data: broken.map((c, i) => ({ loginId: kitchen.id, channelId: c.id, channel: c.name, reason: "refused", startedAt: ago(9 - i * 2), lastAt: ago(1) })) });
  for (const [i, u] of (await db.sourceUrl.findMany({ where: { sourceId: moms.id }, orderBy: { priority: "asc" } })).entries())
    await db.sourceUrl.update({ where: { id: u.id }, data: { lastOkAt: ago([190, 4, 26 * 60][i]) } });
  await act("testSourceAction", { id: moms.id, tab: "" });
  await act("checkAlertsNow", {});
  await db.auditLog.deleteMany();
}

/** Keeps a copy of every table as it is now. */
export async function takeCopy(db, build) {
  await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS demo_copy CASCADE`);
  await db.$executeRawUnsafe(`CREATE SCHEMA demo_copy`);
  for (const t of await tables(db, "public")) await db.$executeRawUnsafe(`CREATE TABLE demo_copy."${t}" AS TABLE public."${t}"`);
  await db.$executeRawUnsafe(`CREATE TABLE demo_copy._made AS SELECT now() AS at, '${build.replace(/[^\w-]/g, "")}'::text AS build`);
}

/** The app build the copy belongs to, or null without one. */
export async function copyBuild(db) {
  const [there] = await db.$queryRawUnsafe(`SELECT to_regclass('demo_copy._made')::text AS t`);
  if (!there.t) return null;
  return (await db.$queryRawUnsafe(`SELECT build FROM demo_copy._made`))[0]?.build ?? null;
}

/**
 * Puts the copy back, with every date moved forward by the copy's age: "2 minutes ago" is true again and the guide
 * starts today. Programs move by whole half hours, so they still start on the hour.
 */
export async function restore(db) {
  const names = await tables(db, "public");
  const columns = await db.$queryRawUnsafe(`SELECT table_name AS t, column_name AS c, data_type AS d FROM information_schema.columns WHERE table_schema = 'public'`);
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`); // any order: no foreign key checks
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '20s'`);
      await tx.$executeRawUnsafe(`TRUNCATE ${names.map((t) => `public."${t}"`).join(", ")}`);
      for (const t of names) {
        const age = t === "Program" ? `(floor(extract(epoch FROM now() - m.at) / 1800) * interval '30 minutes')` : `(now() - m.at)`;
        const mine = columns.filter((x) => x.t === t);
        const list = mine.map((x) => `"${x.c}"`).join(", ");
        const values = mine.map((x) => (x.d.startsWith("timestamp") ? `s."${x.c}" + ${age}` : `s."${x.c}"`)).join(", ");
        await tx.$executeRawUnsafe(`INSERT INTO public."${t}" (${list}) SELECT ${values} FROM demo_copy."${t}" s, demo_copy._made m`);
      }
    },
    { timeout: 60_000, maxWait: 20_000 },
  );
  await keepAlive(db);
}

/** The TVs that are on stay on, and the one that can't play keeps saying so. */
export async function keepAlive(db) {
  await db.playerLogin.updateMany({ where: { username: { in: ["momtv", "dadden", "gkitchen"] } }, data: { lastUsedAt: new Date() } });
  await db.playbackProblem.updateMany({ where: { endedAt: null }, data: { lastAt: new Date() } });
}
