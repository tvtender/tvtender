import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const db = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;

/**
 * After a big write: tells the database what the tables look like now, so it picks good plans for the very next page.
 * On its own it gets to that a minute or more later, or not at all when little changed. Takes well under a second.
 */
export async function refreshStats(tables: "channels" | "guide") {
  try {
    if (tables === "channels") await db.$executeRaw`ANALYZE "Channel", "Category"`;
    else await db.$executeRaw`ANALYZE "Program", "EpgChannel", "Channel"`;
  } catch (err) {
    console.error("[db] analyze failed:", err instanceof Error ? err.message : err);
  }
}
