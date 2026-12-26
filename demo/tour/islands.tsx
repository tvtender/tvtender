// The parts of the tour that are the app itself: the channel list editor and the country picker.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChannelListEditor } from "@/components/ChannelListEditor";
import { GroupPicker } from "@/app/admin/sources/[id]/categories/GroupPicker";
import { page, type ListItem } from "./actions";

type Groups = React.ComponentProps<typeof GroupPicker>;

function Countries({ sourceId, groups: first }: Groups) {
  const [groups, setGroups] = useState(first);
  const [n, setN] = useState(0);
  const apply = async (form: FormData) => {
    const show = new Set(form.getAll("show")), was = new Set(form.getAll("was"));
    const changed = new Set(groups.filter((g) => show.has(g.key) !== was.has(g.key)).map((g) => g.key));
    setGroups(groups.map((g) => (changed.has(g.key) ? { ...g, visibleCategories: show.has(g.key) ? g.categories : 0, visibleChannels: show.has(g.key) ? g.channels : 0 } : g)));
    setN(n + 1); // starts the picker again from what's saved now
    document.dispatchEvent(new CustomEvent("tour:countries", { detail: { changed: [...changed], show: [...show], count: groups.reduce((t, g) => t + (changed.has(g.key) ? g.categories : 0), 0) } }));
  };
  return <GroupPicker key={n} sourceId={sourceId} groups={groups} action={apply} />;
}

for (const box of document.querySelectorAll<HTMLElement>("[data-island]")) {
  const props = JSON.parse(box.nextElementSibling!.textContent!);
  if (box.dataset.island === "groups") createRoot(box).render(<Countries {...props} />);
  else {
    const p = props as React.ComponentProps<typeof ChannelListEditor>;
    for (const c of p.categories) page.categories.set(c.id, c.name);
    let kept: { custom: boolean; items: ListItem[] } | null = null;
    try { kept = JSON.parse(sessionStorage.getItem(`list:${p.loginId}`) ?? "null"); } catch {}
    const items = kept?.items ?? p.initialItems;
    for (const i of [...p.initialItems, ...items]) if (i.kind === "channel" && i.channelId) page.ids.set(i.name, i.channelId);
    createRoot(box).render(<ChannelListEditor {...p} initialItems={items} initialCustom={kept?.custom ?? p.initialCustom} hasSaved={p.hasSaved || !!kept} />);
  }
}
