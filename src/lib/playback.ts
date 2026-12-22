// Playback problems, reported by TV Tender Player (player_api.php?action=report). Video never passes through this
// server and other players say nothing, so this is the only way to know that a channel wouldn't play on a TV.
//
//   event=trouble  the channel has failed at least twice in a row; sent again every 2 minutes while it lasts
//   event=ok       a channel plays again after trouble was reported (that one, or another the viewer went to)
//   event=left     the viewer left a channel that never came back
import type { PlayerContext } from "./player";
import { playerChannelWhere } from "./player";
import { db } from "./db";
import { rateLimit } from "./ratelimit";
import { channelForTvId } from "./tv-ids";
import { possessive, userLabel } from "./users";

const MIN = 60_000;
export const REASONS: Record<string, string> = {
  refused: "refused by the provider",
  no_answer: "no answer from the provider",
  stopped: "the picture stopped",
  cant_play: "this TV can't play its format",
};

/** Without news for this long, a problem is over: the TV was switched off, or lost its internet. */
const SILENT_MS = 5 * MIN;
/** How far back alerts look: a TV that failed and was then switched off stays on the list this long. */
const ALERT_WINDOW_MS = 3 * 60 * MIN;
/** A TV can't play: this many channels within this time, or one channel for that long. */
const MANY = 3;
const MANY_WITHIN_MS = 20 * MIN;
const LONG_MS = 10 * MIN;

/** Stores one report. True when it can change the alerts (they are then checked without waiting for the timer). */
export async function savePlaybackReport(ctx: PlayerContext, params: URLSearchParams): Promise<boolean> {
  const event = params.get("event");
  const loginId = ctx.login.id;
  if (!event || !["trouble", "ok", "left"].includes(event) || !rateLimit(`report:${loginId}`, 120, 15 * MIN)) return false;
  const tvId = Number(params.get("stream_id"));
  if (!Number.isSafeInteger(tvId)) return false;
  const now = new Date();

  if (event === "ok") {
    // Something plays: this TV is fine again. Only the channel itself coming back counts for the channel.
    const channel = await channelForTvId(loginId, tvId, playerChannelWhere(ctx), { id: true });
    const recent = { loginId, lastAt: { gte: new Date(now.getTime() - ALERT_WINDOW_MS) } };
    if (channel) await db.playbackProblem.updateMany({ where: { ...recent, channelId: channel.id, endedAt: null }, data: { endedAt: now, recovered: true } });
    // Channels the viewer has left are over too: failing again later is a new problem.
    await db.playbackProblem.updateMany({ where: { ...recent, endedAt: null }, data: { endedAt: now } });
    const cleared = await db.playbackProblem.updateMany({ where: { ...recent, clearedAt: null }, data: { clearedAt: now } });
    return cleared.count > 0;
  }

  const channel = await channelForTvId(loginId, tvId, playerChannelWhere(ctx), { id: true, name: true, displayName: true });
  if (!channel) return false;
  const open = await db.playbackProblem.findFirst({
    where: { loginId, channelId: channel.id, endedAt: null, lastAt: { gte: new Date(now.getTime() - SILENT_MS) } },
    orderBy: { lastAt: "desc" },
    select: { id: true },
  });
  if (event === "left") {
    if (open) await db.playbackProblem.update({ where: { id: open.id }, data: { lastAt: now, endedAt: now } });
    return false;
  }
  const reason = params.get("reason") ?? "";
  if (!(reason in REASONS)) return false;
  if (open) await db.playbackProblem.update({ where: { id: open.id }, data: { lastAt: now, reason } });
  else {
    // The TV waits for a second failure before it reports: "since" is how long ago the trouble began, in seconds.
    const since = Math.min(Math.max(Number(params.get("since")) || 0, 0), 600);
    await db.playbackProblem.create({
      data: { loginId, channelId: channel.id, channel: (channel.displayName ?? channel.name).slice(0, 200), reason, startedAt: new Date(now.getTime() - since * 1000), lastAt: now },
    });
  }
  return true;
}

export type Problem = { startedAt: Date; lastAt: Date; endedAt: Date | null; recovered: boolean };

/** "still trying", "came back after 40 s", "gave up after 4 min". */
export function problemOutcome(p: Problem, now = Date.now()): string {
  const span = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / MIN)} min`);
  if (p.recovered) return `came back after ${span(p.endedAt!.getTime() - p.startedAt.getTime())}`;
  if (!p.endedAt && now - p.lastAt.getTime() < SILENT_MS) return "still trying";
  return `gave up after ${span(p.lastAt.getTime() - p.startedAt.getTime())}`;
}

const list = (names: string[]) => {
  const shown = names.slice(0, 4);
  const rest = names.length - shown.length;
  const all = rest ? [...shown, `${rest} more`] : shown;
  return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
};

type Found = { key: string; kind: "TV_PLAYBACK" | "CHANNEL_DOWN"; title: string; detail: string; href: string };

/** Alerts from the reports: a channel that fails on several TVs (once, as the channel's), and TVs that can't play. */
export async function playbackAlerts(now: number): Promise<Found[]> {
  const rows = await db.playbackProblem.findMany({
    where: { lastAt: { gte: new Date(now - ALERT_WINDOW_MS) }, recovered: false, login: { revokedAt: null, user: { disabled: false }, source: { enabled: true } } },
    orderBy: { startedAt: "asc" },
    include: { login: { select: { id: true, name: true, user: { select: { id: true, name: true, email: true } }, source: { select: { id: true, name: true } } } } },
  });
  const found: Found[] = [];
  const tvName = (l: (typeof rows)[number]["login"]) => `${possessive(userLabel(l.user))} ${l.name}`;

  const byChannel = Map.groupBy(rows.filter((r) => r.channelId), (r) => r.channelId!);
  const down = new Set<string>();
  for (const [channelId, rs] of byChannel) {
    const tvs = [...new Map(rs.map((r) => [r.loginId, r.login])).values()];
    if (tvs.length < 2) continue;
    down.add(channelId);
    found.push({
      key: `channel:${channelId}`,
      kind: "CHANNEL_DOWN",
      title: `${rs[0].channel} isn't playing`,
      detail: `It failed on ${tvs.length} TVs: ${list(tvs.map(tvName))}.${rs.some((r) => r.clearedAt) ? " Other channels work." : ""}`,
      href: `/admin/sources/${rs[0].login.source.id}`,
    });
  }

  for (const [loginId, all] of Map.groupBy(rows, (r) => r.loginId)) {
    // Not cleared by something playing since, and not a channel that's down for everyone.
    const rs = all.filter((r) => !r.clearedAt && !(r.channelId && down.has(r.channelId)));
    const names = (some: typeof rs) => [...new Set(some.map((r) => r.channel))];
    const burst = rs.map((r) => rs.filter((o) => o.startedAt >= r.startedAt && o.startedAt.getTime() - r.startedAt.getTime() <= MANY_WITHIN_MS)).find((w) => names(w).length >= MANY);
    const long = rs.find((r) => r.lastAt.getTime() - r.startedAt.getTime() >= LONG_MS);
    if (!burst && !long) continue;
    const failed = names(rs);
    const why = new Set(rs.map((r) => r.reason));
    const reason =
      why.size > 1 ? "" : why.has("refused") ? " The provider refused: often because all streams are in use." : ` Reason: ${REASONS[rs[0].reason]}.`;
    const { login } = rs[0];
    found.push({
      key: `playback:${loginId}`,
      kind: "TV_PLAYBACK",
      title: `${tvName(login)}${/\btv$/i.test(login.name) ? "" : " TV"} can't play ${failed.length > 1 ? "channels" : failed[0]}`,
      detail: `${failed.length > 1 ? `${failed.length} channels failed: ${list(failed)}.` : "It kept trying for more than 10 minutes."}${reason}`,
      href: `/admin/users?tv=${loginId}#user-${login.user.id}`,
    });
  }
  return found;
}

/** Whether the TV or channel of a playback alert played again (the alert may also just have run out). */
export async function playedAgain(key: string, since: Date): Promise<boolean> {
  const [kind, id] = key.split(":");
  const row = await db.playbackProblem.findFirst({
    where: kind === "playback" ? { loginId: id, clearedAt: { gte: since } } : { channelId: id, recovered: true, endedAt: { gte: since } },
    select: { id: true },
  });
  return row != null;
}
