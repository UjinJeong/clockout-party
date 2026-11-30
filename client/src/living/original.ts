/**
 * What "🖼️ 원본" shows: the painting as it was photographed.
 *  - A built-in painting: its untouched picture. Some of them move by layers (the koi, the
 *    butterflies, the dandelion seeds), so the picture drawn under the moving version has those
 *    parts taken out; shown on its own it looks damaged, and is never the original.
 *  - A picture put up on the manager page: the photo exactly as it was uploaded (`orig`); one
 *    put up before originals were kept only has its shrunk copy.
 */
export function originalOf(a: { i: number; img: string; orig?: string; replaced: boolean }): string {
  if (a.replaced) return a.orig || a.img;
  return a.i === 17 ? 'a/dl_base.jpg' : `a/a${String(a.i).padStart(2, '0')}.jpg`;
}
