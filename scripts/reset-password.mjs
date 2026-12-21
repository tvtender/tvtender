// A new password for someone who can't sign in any more, from the server itself:
//   docker compose exec app node scripts/reset-password.mjs                    who can sign in
//   docker compose exec app node scripts/reset-password.mjs you@example.com    a new password for that account
// (Windows: reset-password.ps1.) Prints the new password once and signs the account out everywhere.
import { randomInt } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const db = new PrismaClient();
// No 0/o, 1/i/l: easy to read off a screen and type.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const newPassword = () => Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")).join("-");

try {
  const email = process.argv[2]?.trim().toLowerCase();
  const people = await db.user.findMany({
    where: { passwordHash: { not: null }, email: { not: null } },
    orderBy: [{ role: "asc" }, { email: "asc" }],
    select: { id: true, email: true, role: true, disabled: true },
  });
  const list = () => people.forEach((p) => console.log(`  ${p.email}${p.role === "ADMIN" ? " (admin)" : ""}${p.disabled ? " (disabled)" : ""}`));
  if (!people.length) {
    console.log("Nobody can sign in yet. Open /setup and use the setup code from the log.");
  } else if (!email) {
    console.log("These accounts can sign in. Run this again with an email to give it a new password:");
    list();
  } else {
    const user = people.find((p) => p.email === email);
    if (!user) {
      console.error(`No account with the email ${email}. These can sign in:`);
      list();
      process.exitCode = 1;
    } else {
      const password = newPassword();
      const passwordHash = await bcrypt.hash(password, 12);
      await db.$transaction([
        db.user.update({ where: { id: user.id }, data: { passwordHash } }),
        db.session.deleteMany({ where: { userId: user.id } }),
        db.auditLog.create({ data: { action: "user.reset_password", target: user.id, details: { from: "command line" } } }),
      ]);
      console.log(`New password for ${user.email}:\n\n    ${password}\n\nSign in with it, then set your own under Admin → People.`);
      if (user.disabled) console.log("This account is disabled: another admin has to enable it before it can sign in.");
    }
  }
} finally {
  await db.$disconnect();
}
