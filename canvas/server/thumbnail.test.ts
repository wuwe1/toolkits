import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { cacheName, pngSize, thumbnailWidth, Thumbnails } from "./thumbnail.ts";

/** A gray PNG of the given size. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth; color type 0 (gray) and the rest stay 0
  const row = Buffer.alloc(1 + width, 128);
  row[0] = 0;
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

test("reads a PNG's size from its header, and nothing from other bytes", () => {
  assert.deepEqual(pngSize(png(804, 20)), { width: 804, height: 20 });
  assert.equal(pngSize(Buffer.from("GIF89a and then some more bytes")), undefined);
});

test("a thumbnail is an eighth as wide; a small picture has none", () => {
  assert.equal(thumbnailWidth(804), 101);
  assert.equal(thumbnailWidth(400), undefined);
});

test("a cached thumbnail's name changes with its source's mtime, and keeps the prefix of its path", () => {
  const before = cacheName("/a/chat.png", 1000.4, 101);
  const after = cacheName("/a/chat.png", 2000, 101);
  const other = cacheName("/a/sidebar.png", 1000.4, 101);
  assert.notEqual(before, after);
  assert.equal(before.split("-")[0], after.split("-")[0]);
  assert.notEqual(before.split("-")[0], other.split("-")[0]);
  assert.equal(cacheName("/a/chat.png", 1000.4, 101), before);
});

test("makes a thumbnail once, and again when its source is rewritten, dropping the old one", { skip: !new Thumbnails("").available && "needs sips (macOS)" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "thumbnails-"));
  const source = join(dir, "chat.png");
  writeFileSync(source, png(800, 40));
  const thumbnails = new Thumbnails(join(dir, "cache"));

  const first = await thumbnails.get(source);
  assert.ok(first);
  assert.deepEqual(pngSize(readFileSync(first)), { width: 100, height: 5 });
  assert.equal(await thumbnails.get(source), first);

  utimesSync(source, new Date(), new Date(Date.now() + 5000));
  const second = await thumbnails.get(source);
  assert.ok(second && second !== first);
  assert.deepEqual(readdirSync(join(dir, "cache")), [second.split("/").pop()]);
});

test("a picture that is missing or too small has no thumbnail", async () => {
  const dir = mkdtempSync(join(tmpdir(), "thumbnails-"));
  writeFileSync(join(dir, "icon.png"), png(64, 64));
  const thumbnails = new Thumbnails(join(dir, "cache"));
  assert.equal(await thumbnails.get(join(dir, "gone.png")), undefined);
  assert.equal(await thumbnails.get(join(dir, "icon.png")), undefined);
});
