/** What an address points at: a page by its title, and a frame on it. */
export type Place = { page: number; anchor: string | null };

/** `#组件/screens:components%23ChatPage`: a page keeps its address when others are added before it. */
export function hashOf(pages: { title: string }[], { page, anchor }: Place): string {
  const title = encodeURIComponent(pages[page]?.title ?? "");
  return `#${title}${anchor ? `/${encodeURIComponent(anchor)}` : ""}`;
}

/** The place a hash names; the first page when it names none. An older link has the page's number. */
export function placeOfHash(pages: { title: string }[], hash: string): Place {
  const [title = "", anchor] = hash.replace(/^#/, "").split("/").map(decode);
  const page = pages.findIndex((p) => p.title === title);
  if (page >= 0) return { page, anchor: anchor || null };
  const number = Number(title);
  return { page: title && Number.isInteger(number) && number >= 0 ? Math.min(number, pages.length - 1) : 0, anchor: null };
}

const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};
