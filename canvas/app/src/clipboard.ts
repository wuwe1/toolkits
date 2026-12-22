import { toast } from "@/Toast";

/** Whether the browser lets the page put a picture on the clipboard: only over HTTPS or on localhost. */
export const copiesPictures = typeof ClipboardItem !== "undefined" && Boolean(navigator.clipboard?.write);

export async function copyText(text: string, done: string) {
  try {
    if (navigator.clipboard) await navigator.clipboard.writeText(text);
    else {
      // Over plain HTTP, as from a phone on the tailnet, there is no clipboard API.
      const field = document.createElement("textarea");
      field.value = text;
      field.style.cssText = "position:fixed;opacity:0";
      document.body.append(field);
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      if (!copied) throw new Error("copy refused");
    }
    toast(done);
  } catch {
    toast("没能复制；浏览器不允许");
  }
}

export async function copyPicture(url: string) {
  try {
    // Given as a promise: Safari lets go of the click's permission if the page waits first.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": fetch(url).then((r) => r.blob()) })]);
    toast("已复制图片");
  } catch {
    toast("没能复制；浏览器不允许");
  }
}
