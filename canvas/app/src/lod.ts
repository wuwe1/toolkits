/** How much smaller than its thumbnail a picture gets before a full image gives way to it again. */
const BACK = 0.75;

/**
 * Whether a picture shows its full image rather than its thumbnail: once the thumbnail would be
 * stretched on screen. Widths are in device pixels. Going back to the thumbnail waits until the
 * picture is a little smaller again, so a zoom resting near the line does not swap back and forth.
 */
export function showsFull(onScreen: number, thumbnail: number, showing: boolean): boolean {
  return onScreen > thumbnail * (showing ? BACK : 1);
}

/** How wide a picture `width` points wide is on screen, in device pixels, at zoom `k`. */
export const onScreen = (width: number, k: number, pixelRatio: number) => width * k * pixelRatio;
