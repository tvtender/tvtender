// Reading a whole playlist's channels with their categories. Asking the database to join a category onto each of
// tens of thousands of channels takes about three times as long as reading both and pairing them up here.
import { db } from "./db";

export type CategoryRef = { name: string; extId: string };

/** A playlist's categories by row id. */
export async function categoriesById(sourceId: string): Promise<Map<string, CategoryRef>> {
  const rows = await db.category.findMany({ where: { sourceId }, select: { id: true, name: true, extId: true } });
  return new Map(rows.map((c) => [c.id, { name: c.name, extId: c.extId }]));
}

/** Channels of one playlist, selected with `categoryId`, each with its `category`. */
export async function withCategory<T extends { categoryId: string | null }>(sourceId: string, channels: PromiseLike<T[]>) {
  const [rows, categories] = await Promise.all([channels, categoriesById(sourceId)]);
  return addCategory(rows, categories);
}

export function addCategory<T extends { categoryId: string | null }>(rows: T[], categories: Map<string, CategoryRef>) {
  // Onto the rows themselves: a copy of each would double the memory for a moment.
  return rows.map((r) => Object.assign(r, { category: (r.categoryId && categories.get(r.categoryId)) || null }));
}
