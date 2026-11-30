import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GALLERY } from '@party/shared';
import { originalOf } from '../src/living/original';

const onDisk = (p: string) => existsSync(fileURLToPath(new URL('../public/' + p, import.meta.url)));

describe('🖼️ 원본: the painting as it was, not the copy prepared for the moving version', () => {
  it('a built-in painting shows its untouched picture, never the one with parts taken out', () => {
    for (const g of GALLERY.items.filter(x => !x.image)) {
      const src = originalOf({ i: g.i, img: 'a/whatever_bald.jpg', replaced: false });
      expect(src, g.title).not.toContain('bald');
      expect(onDisk(src), `${g.title}: ${src}`).toBe(true);
    }
    expect(originalOf({ i: 17, img: 'a/dl_bald.jpg', replaced: false })).toBe('a/dl_base.jpg');
    expect(originalOf({ i: 12, img: 'a/k12_bald.jpg', replaced: false })).toBe('a/a12.jpg');
  });
  it('a picture put up on the manager page shows the photo exactly as uploaded', () => {
    expect(originalOf({ i: 17, img: 'gallery/17-x.jpg', orig: 'gallery/17-x-orig.png', replaced: true })).toBe('gallery/17-x-orig.png');
    // put up before originals were kept: the shrunk picture is all there is
    expect(originalOf({ i: 17, img: 'gallery/17-x.jpg', replaced: true })).toBe('gallery/17-x.jpg');
  });
});
