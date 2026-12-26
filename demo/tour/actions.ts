// The channel editor's server actions, for the tour: the same answers, from the list saved with it.
import saved from "tour:channels";

export type PickChannel = { channelId: string | null; name: string; category: string | null; logo: string | null; hidden: boolean };
export type ListItem = ({ kind: "group"; name: string } | ({ kind: "channel" } & PickChannel)) & { key: string };

/** Set by islands.tsx: the ids and categories this player's page knows. */
export const page = { ids: new Map<string, string>(), categories: new Map<string, string>() };

const all = (): PickChannel[] => saved.channels.map((c) => ({ ...c, channelId: page.ids.get(c.name) ?? `tour:${c.name}`, hidden: false }));

export async function findChannels(_: string, q: string, categoryId: string) {
  const terms = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const category = page.categories.get(categoryId);
  const found = all().filter((c) => (!categoryId || c.category === category) && terms.every((t) => c.name.toLowerCase().includes(t)));
  const limit = categoryId && !terms.length ? 400 : 60;
  return { channels: found.slice(0, limit), more: found.length > limit };
}

export async function saveChannelList(login: string, custom: boolean, items: ListItem[]) {
  const n = items.filter((i) => i.kind === "channel").length;
  if (custom && !n) return { error: "Add at least one channel, or choose “Same as the playlist”." };
  sessionStorage.setItem(`list:${login}`, JSON.stringify({ custom, items }));
  sessionStorage.setItem(`tour:${location.pathname.split("/").pop()}`, JSON.stringify({ custom, n })); // for the People page
  return { ok: true as const };
}

/** Only Mom's TV has a list of its own to copy. */
export async function copyList() {
  const items = all().filter((c) => saved.mom.includes(c.name)).sort((a, b) => saved.mom.indexOf(a.name) - saved.mom.indexOf(b.name)).map((c, i) => ({ ...c, kind: "channel" as const, key: `copy${i}` }));
  return { items: items as ListItem[], missing: [] as string[], cut: 0 };
}

export async function importM3u() {
  return { error: "Loading a file is switched off in this tour. It works on your own TV Tender." };
}
