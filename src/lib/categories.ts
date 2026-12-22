// Providers prefix category names with a group code: "US| NEWS", "UK| SPORTS", "AR| …".
// Grouping on that prefix lets an admin pick whole countries at once.

export const OTHER_GROUP = "Other";

export function categoryGroup(name: string): string {
  const i = name.indexOf("|");
  if (i <= 0 || i > 12) return OTHER_GROUP;
  return name.slice(0, i).trim().toUpperCase() || OTHER_GROUP;
}

export type CategoryGroupSummary = {
  key: string;
  categories: number;
  visibleCategories: number;
  channels: number;
  visibleChannels: number;
  sample: string[];
};

export function summarizeGroups(
  /** `count` channels, `hiddenChannels` of them hidden one by one. */
  cats: { name: string; hidden: boolean; count: number; hiddenChannels?: number }[],
): CategoryGroupSummary[] {
  const map = new Map<string, CategoryGroupSummary>();
  for (const c of cats) {
    const key = categoryGroup(c.name);
    let g = map.get(key);
    if (!g) {
      g = { key, categories: 0, visibleCategories: 0, channels: 0, visibleChannels: 0, sample: [] };
      map.set(key, g);
    }
    g.categories++;
    g.channels += c.count;
    if (!c.hidden) {
      g.visibleCategories++;
      g.visibleChannels += c.count - (c.hiddenChannels ?? 0);
    }
    if (g.sample.length < 4) g.sample.push(c.name);
  }
  return [...map.values()].sort((a, b) => b.channels - a.channels);
}
