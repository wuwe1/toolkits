export const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Everything the keyboard does, once: App runs a command by its id, and the menus and the list of
 * shortcuts read its name and keys here. The keys are Figma's, for hands that know them.
 */
type Keys = {
  /** `KeyboardEvent.code` where the character depends on the layout, else `key`, lowercase. */
  code?: string;
  key?: string[];
  mod?: boolean;
  shift?: boolean;
};

export const COMMANDS = {
  search: { label: "搜索", shows: ["mod", "K"], on: [{ key: ["k"], mod: true }, { key: ["f"], mod: true }, { key: ["/"] }] },
  panel: { label: "显示或隐藏侧栏", shows: ["mod", "\\"], on: [{ key: ["\\"], mod: true }] },
  in: { label: "放大", shows: ["+"], on: [{ key: ["+", "="] }, { key: ["+", "="], mod: true }] },
  out: { label: "缩小", shows: ["−"], on: [{ key: ["-"] }, { key: ["-"], mod: true }] },
  actual: { label: "缩放到 100%", shows: ["shift", "0"], on: [{ code: "Digit0", shift: true }, { key: ["0"], mod: true }] },
  fit: { label: "适应窗口", shows: ["shift", "1"], on: [{ code: "Digit1", shift: true }] },
  focus: { label: "缩放到选中", shows: ["shift", "2"], on: [{ code: "Digit2", shift: true }] },
  next: { label: "下一个 frame", shows: ["N"], on: [{ key: ["n"], shift: false }] },
  previous: { label: "上一个 frame", shows: ["shift", "N"], on: [{ key: ["n"], shift: true }] },
  parent: { label: "选中外层", shows: ["shift", "↵"], on: [{ key: ["enter"], shift: true }] },
  nextPage: { label: "下一页", shows: ["PgDn"], on: [{ key: ["pagedown"] }] },
  previousPage: { label: "上一页", shows: ["PgUp"], on: [{ key: ["pageup"] }] },
  link: { label: "复制链接", shows: ["mod", "L"], on: [{ key: ["l"], mod: true }] },
  clear: { label: "取消选中", shows: ["Esc"], on: [{ key: ["escape"] }] },
  help: { label: "快捷键", shows: ["?"], on: [{ key: ["?"] }] },
} as const satisfies Record<string, { label: string; shows: readonly string[]; on: readonly Keys[] }>;

export type Command = keyof typeof COMMANDS;

type Press = { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean };

/** The command a key press means. `typing`: in a text field only a press with ⌘ or Ctrl is one. */
export function commandOf(press: Press, typing: boolean): Command | null {
  const mod = press.metaKey || press.ctrlKey;
  if (press.altKey || (typing && !mod)) return null;
  for (const [id, { on }] of Object.entries(COMMANDS)) {
    const hit = (on as readonly Keys[]).some(
      (k) =>
        (k.code ? k.code === press.code : k.key!.includes(press.key.toLowerCase())) &&
        Boolean(k.mod) === mod &&
        // A character typed with Shift, such as + or ?, says so itself.
        (k.shift === undefined || k.shift === press.shiftKey),
    );
    if (hit) return id as Command;
  }
  return null;
}

/** A command's keys as this platform writes them on one keycap: ⌘K on a Mac, Ctrl+K elsewhere. */
export function shortcut(command: Command, mac = MAC): string {
  const names: Record<string, string> = mac ? { mod: "⌘", shift: "⇧" } : { mod: "Ctrl", shift: "Shift" };
  return COMMANDS[command].shows.map((k) => names[k] ?? k).join(mac ? "" : "+");
}
