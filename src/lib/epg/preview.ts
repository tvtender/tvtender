// Guide feed preview (#23): download a feed once, match it against the playlists it would serve, and say
// what adding it would change, before anything is stored. Runs in the background (a big feed takes a
// minute); the EPG page polls previewState(). One preview at a time, never alongside a guide refresh:
// a big feed uses memory like a refresh does.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "../db";
import { withCategory } from "../with-category";
import { loadGuideSettings } from "../guide-settings";
import { visibleChannelWhere } from "../player";
import { GuideIndex, matchChannels, type FeedChannel, type MatchResult } from "./match";
import { feedsForSource, guideStatus, loadFeedChannels, setPreviewing } from "./refresh";
import { downloadTo, readChannels, readProgrammes } from "./xmltv";

const PREVIEW_ID = "__preview__";
const SAMPLE_SIZE = 8;
/** A finished preview is shown this long, then forgotten. */
const KEEP_MS = 30 * 60_000;

export type PreviewPlaylist = {
  id: string;
  name: string;
  /** Visible channels (the provider's dividers left out). */
  visible: number;
  /** Visible channels with no guide from any feed today that this feed would give one. */
  added: number;
  /** Visible channels that would move to this feed from another one. */
  moved: number;
  /** Visible channels that already have a guide and that this feed also has: it would only be a backup. */
  backup: number;
};

export type PreviewSample = { playlist: string; channel: string; feedChannel: string; onNow: string | null };

export type FeedPreview = {
  /** null: a shared feed (every playlist); otherwise the one playlist it's for. */
  sourceId: string | null;
  url: string;
  name: string;
  status: "running" | "done" | "error";
  step: string;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  bytes: number;
  /** Feed channels with programmes ahead. */
  channels: number;
  /** Last programme end in the feed. */
  until: Date | null;
  playlists: PreviewPlaylist[];
  samples: PreviewSample[];
};

let current: FeedPreview | null = null;

/** The preview to show on a page (shared feeds: sourceId null), or null. */
export function previewState(sourceId: string | null): FeedPreview | null {
  if (!current || current.sourceId !== sourceId) return null;
  if (current.finishedAt && Date.now() - current.finishedAt > KEEP_MS) return null;
  return current;
}

export function previewBusy(): boolean {
  return current?.status === "running";
}

export function clearPreview(sourceId: string | null) {
  if (current && current.sourceId === sourceId && current.status !== "running") current = null;
}

/** Starts a preview in the background. Returns why it can't start, or null. */
export function startPreview(url: string, name: string, sourceId: string | null): string | null {
  if (previewBusy()) return "busy";
  if (guideStatus().running) return "refreshing";
  current = {
    sourceId, url, name, status: "running", step: "Downloading the feed…", startedAt: Date.now(), finishedAt: null,
    error: null, bytes: 0, channels: 0, until: null, playlists: [], samples: [],
  };
  const p = current;
  setPreviewing(true);
  void run(p)
    .catch((err) => {
      p.status = "error";
      p.error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      console.error(`[guide] preview of ${p.name} failed: ${p.error}`);
    })
    .finally(() => {
      p.finishedAt = Date.now();
      setPreviewing(false);
    });
  return null;
}

async function run(p: FeedPreview) {
  const dir = await mkdtemp(join(tmpdir(), "guide-preview-"));
  try {
    const path = join(dir, "feed.xml");
    p.bytes = await downloadTo(p.url, path);
    p.step = "Reading the feed's channels…";
    const read = await readChannels(path);
    p.channels = read.channels.length;
    p.until = read.until;
    if (!read.channels.length) {
      p.status = "done";
      return;
    }
    const feedName = new Map(read.channels.map((c) => [c.id, c.name]));
    const previewChannels: FeedChannel[] = read.channels.map((c) => ({ feedId: PREVIEW_ID, xmltvId: c.id, name: c.name }));
    const alone = new GuideIndex(previewChannels, new Map());

    await loadGuideSettings(); // ignore words, as the real matching uses
    const sources = await db.source.findMany({
      where: {
        enabled: true,
        ...(p.sourceId ? { id: p.sourceId } : {}),
        OR: [{ ownerUserId: null }, { owner: { disabled: false } }],
      },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    });
    const samples: (PreviewSample & { xmltvId: string })[] = [];
    for (const [i, s] of sources.entries()) {
      p.step = `Matching ${s.name} (${i + 1} of ${sources.length})…`;
      const feeds = (await feedsForSource(s.id)).filter((f) => f.url !== p.url);
      const [own, shared] = await Promise.all([
        loadFeedChannels(feeds.filter((f) => f.sourceId)),
        loadFeedChannels(feeds.filter((f) => !f.sourceId)),
      ]);
      const base = [...own, ...shared];
      // Where the feed would go: a playlist's own feed after its other own feeds; a shared one last.
      const withFeed = p.sourceId ? [...own, ...previewChannels, ...shared] : [...base, ...previewChannels];

      const channels = await withCategory(s.id, db.channel.findMany({
        where: { sourceId: s.id },
        select: { id: true, name: true, epgChannelId: true, epgOverride: true, categoryId: true },
      }));
      const forMatch = channels.map((c) => ({ ...c, categoryName: c.category?.name ?? null }));
      const byId = (rs: MatchResult[]) => new Map(rs.map((r) => [r.id, r]));
      const before = byId(matchChannels(forMatch, new GuideIndex(base, new Map())));
      const after = byId(matchChannels(forMatch, new GuideIndex(withFeed, new Map())));
      const only = byId(matchChannels(forMatch, alone));

      const visible = await db.channel.findMany({
        where: { OR: [visibleChannelWhere(s.id), { sourceId: s.id, playerChannels: { some: { login: { customList: true, revokedAt: null } } } }] },
        select: { id: true, name: true },
      });
      const row: PreviewPlaylist = { id: s.id, name: s.name, visible: 0, added: 0, moved: 0, backup: 0 };
      for (const v of visible) {
        const b = before.get(v.id);
        if (b?.how === "separator") continue;
        row.visible++;
        const a = after.get(v.id)?.target;
        if (a?.feedId === PREVIEW_ID) {
          if (!b?.target) {
            row.added++;
            if (samples.length < SAMPLE_SIZE) samples.push({ playlist: s.name, channel: v.name, feedChannel: feedName.get(a.xmltvId) ?? a.xmltvId, onNow: null, xmltvId: a.xmltvId });
          } else row.moved++;
        } else if (b?.target && only.get(v.id)?.target) row.backup++;
      }
      p.playlists.push(row);
    }

    if (samples.length) {
      p.step = "Looking up what's on now…";
      const now = new Date();
      const onNow = new Map<string, string>();
      await readProgrammes(path, new Set(samples.map((x) => x.xmltvId)), now, new Date(now.getTime() + 1000), async (rows) => {
        for (const r of rows) if (!onNow.has(r.channel)) onNow.set(r.channel, r.title);
      });
      p.samples = samples.map(({ xmltvId, ...x }) => ({ ...x, onNow: onNow.get(xmltvId) ?? null }));
    }
    p.status = "done";
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
