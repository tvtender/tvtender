// Makes windows/tvtender.ico (installer, uninstaller and shortcuts) from brand/icon.svg.
// Run from the repo root after changing the logo:  node windows/make-icon.mjs
// Each size is a PNG inside the .ico, which Windows Vista and later read.
import { readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const svg = readFileSync("brand/icon.svg");
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = await Promise.all(sizes.map((s) => sharp(svg, { density: 72 * (s / 32) * 4 }).resize(s, s).png().toBuffer()));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // 1 = icon
header.writeUInt16LE(sizes.length, 4);
const dir = Buffer.alloc(16 * sizes.length);
let offset = header.length + dir.length;
sizes.forEach((s, i) => {
  const e = i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, e); // 0 means 256
  dir.writeUInt8(s >= 256 ? 0 : s, e + 1);
  dir.writeUInt8(0, e + 2); // no palette
  dir.writeUInt8(0, e + 3);
  dir.writeUInt16LE(1, e + 4); // colour planes
  dir.writeUInt16LE(32, e + 6); // bits per pixel
  dir.writeUInt32LE(pngs[i].length, e + 8);
  dir.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
writeFileSync("windows/tvtender.ico", Buffer.concat([header, dir, ...pngs]));
console.log("wrote windows/tvtender.ico", sizes.join(", "));
