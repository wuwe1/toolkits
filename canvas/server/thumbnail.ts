import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";

/** A thumbnail is this many times narrower than its picture. */
export const SHRINK = 8;

/** Narrower than this, a picture is small enough to show as it is. */
const SMALLEST = 512;

/** How wide a picture's thumbnail is, in pixels; none for a picture too small to need one. */
export const thumbnailWidth = (width: number): number | undefined => (width >= SMALLEST ? Math.ceil(width / SHRINK) : undefined);

/** A PNG's size in pixels, read from its header; undefined for bytes that are not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((b, i) => bytes[i] !== b)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * The file a thumbnail is cached in. Its source's path gives the prefix and its mtime the rest: an
 * adapter that rewrites a picture gets a new thumbnail, and the old one is found by the prefix.
 */
export function cacheName(path: string, mtimeMs: number, width: number): string {
  return `${createHash("sha256").update(path).digest("hex").slice(0, 16)}-${Math.round(mtimeMs)}-${width}.png`;
}

// macOS ships sips, so thumbnails need nothing installed; elsewhere pictures go out full size.
const SIPS = "/usr/bin/sips";

/** Thumbnails of PNG files, made on first use and kept in `dir` until their source changes. */
export class Thumbnails {
  readonly dir: string;
  readonly available = existsSync(SIPS);
  private making = new Map<string, Promise<string | undefined>>();

  constructor(dir: string) {
    this.dir = dir;
  }

  /** How wide the thumbnail of the PNG at `path` is; undefined when it has none. */
  widthOf(path: string): number | undefined {
    if (!this.available) return undefined;
    let fd: number | undefined;
    try {
      fd = openSync(path, "r");
      const header = new Uint8Array(24);
      readSync(fd, header, 0, 24, 0);
      const size = pngSize(header);
      return size && thumbnailWidth(size.width);
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  /** The thumbnail of the PNG at `path`, made if it is not cached; undefined when it cannot be. */
  get(path: string): Promise<string | undefined> {
    const stat = statSync(path, { throwIfNoEntry: false });
    const width = stat && this.widthOf(path);
    if (!stat || !width) return Promise.resolve(undefined);
    const file = join(this.dir, cacheName(path, stat.mtimeMs, width));
    if (existsSync(file)) return Promise.resolve(file);
    let making = this.making.get(file);
    if (!making) {
      making = this.make(path, file, width).finally(() => this.making.delete(file));
      this.making.set(file, making);
    }
    return making;
  }

  /** Makes the thumbnails of `paths` one after another, so the first page to ask finds them ready. */
  async warm(paths: string[]) {
    for (const path of paths) await this.get(path);
  }

  private async make(path: string, file: string, width: number): Promise<string | undefined> {
    const name = basename(file);
    // Written beside and renamed, so a request never reads half a file.
    const partial = join(this.dir, `partial-${process.pid}-${name}`);
    try {
      mkdirSync(this.dir, { recursive: true });
      await promisify(execFile)(SIPS, ["--resampleWidth", String(width), path, "--out", partial]);
      renameSync(partial, file);
      const source = name.slice(0, name.indexOf("-") + 1);
      for (const old of readdirSync(this.dir)) if (old.startsWith(source) && old !== name) rmSync(join(this.dir, old), { force: true });
      return file;
    } catch {
      rmSync(partial, { force: true });
      return undefined;
    }
  }
}
