import { type FSWatcher, watch } from "node:fs";
import { basename, dirname } from "node:path";

/**
 * Calls `changed` whenever the file at `path` changes, however it was saved. It watches the
 * directory: a watch on the file itself stays on the file it began with, so after an editor saves
 * by writing a new file and renaming it over the old one (most do), it hears nothing more.
 */
export function watchFile(path: string, changed: () => void): FSWatcher {
  const name = basename(path);
  return watch(dirname(path), (_, entry) => {
    // No name: the platform did not say which entry changed, so it may be this one.
    if (entry === null || entry.toString() === name) changed();
  });
}
