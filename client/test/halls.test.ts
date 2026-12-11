import { afterEach, describe, expect, it, vi } from 'vitest';
import { GALLERY, GALLERY_LAYOUT, HALL_MOTIONS, checkGallery, shownIn } from '@party/shared';
import { ART, slotsFor, ROOM_INFO } from '../src/world/art';
import { motionFor } from '../src/world/livingWall';

describe('the 3D gallery follows the halls list', () => {
  it('every shown painting has a slot', () => {
    for (const h of GALLERY.halls) {
      expect(slotsFor(h.id).length).toBe(shownIn(GALLERY, h.id));
      expect(ART.filter(a => a.room === h.id).length).toBeLessThanOrEqual(slotsFor(h.id).length);
    }
  });
  it('slots come from the layout', () => {
    for (const s of GALLERY_LAYOUT.spans.slice(1)) expect(slotsFor(s.hall!.id)).toEqual(s.slots);
    expect(slotsFor('nope')).toEqual([]);
  });
  it('a hall moves its paintings the way its file says; the lobby stays still', () => {
    for (const h of GALLERY.halls) expect(motionFor(h.id)).toEqual(HALL_MOTIONS[h.motion]);
    expect(motionFor('lobby')).toEqual(HALL_MOTIONS.still);
  });
  it('room names and colours come from the halls', () => {
    for (const h of GALLERY.halls) expect(ROOM_INFO[h.id].name).toBe(h.name);
  });
});

describe('exhibition links', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['?exhibition=preview', true],
    ['?room=friend-code&exhibition=preview', false],
    ['', false],
  ])('resolves %s while keeping unlisted exhibitions out of navigation', async (search, opensPreview) => {
    vi.resetModules();
    vi.stubGlobal('location', { search });
    const { GALLERY: catalog } = await import('@party/shared');
    const painting = catalog.items[0];
    catalog.exhibitions = [
      { id: 'preview', name: '비공개 목록 전시', listed: false, paintings: [painting.i] },
      { id: 'public', name: '공개 전시', listed: true, paintings: [painting.i] },
    ];
    try {
      const { exhibition, exhibitionArt, exhibitionHalls, exhibitionLayout, listedExhibitions } = await import('../src/exhibition');
      expect(listedExhibitions.map(entry => entry.id)).toEqual(['public']);
      if (opensPreview) {
        expect(exhibition?.id).toBe('preview');
        expect(exhibitionArt).toEqual([painting]);
        expect(exhibitionHalls.map(hall => hall.id)).toEqual([painting.room]);
        expect(exhibitionLayout.spans[1].slots).toHaveLength(1);
      } else {
        expect(exhibition).toBeUndefined();
        expect(exhibitionArt).toEqual(catalog.items.filter(item => !item.hidden));
      }
    } finally {
      delete catalog.exhibitions;
    }
  });

  it('uses the artist exhibition’s own artwork, docent answers and wall colors', async () => {
    vi.resetModules();
    vi.stubGlobal('location', { search: '?exhibition=artist' });
    const { GALLERY: gallery, HALL_COLORS } = await import('@party/shared');
    const hall = { ...gallery.halls[0], color: 'ivory' as const };
    const work = { ...gallery.items[0], i: 101, room: hall.id, title: '새 작가의 작품', answers: ['작가의 설명'] };
    const previous = gallery.exhibitions;
    gallery.exhibitions = [
      { id: 'artist', name: '작가 전시', listed: true, catalog: { halls: [hall], items: [work] } },
      { id: 'draft', name: '준비 중', listed: false, catalog: { halls: [hall], items: [] } },
    ];
    try {
      const { exhibitionArt, exhibitionLayout, listedExhibitions } = await import('../src/exhibition');
      const { ROOM_INFO: roomInfo } = await import('../src/world/art');
      const { ANSWERS } = await import('../src/living/answers');
      expect(exhibitionArt).toEqual([work]);
      expect(roomInfo[hall.id].color).toBe(HALL_COLORS.ivory);
      expect(exhibitionLayout.spans[1].slots).toHaveLength(1);
      expect(ANSWERS[work.i]).toEqual(work.answers);
      expect(listedExhibitions.map(entry => entry.id)).toEqual(['artist']);
    } finally {
      gallery.exhibitions = previous;
    }
  });

  it('preserves exhibition settings during validation and rejects missing works', () => {
    const entry = { id: 'summer', name: '여름 전시', listed: true, paintings: [GALLERY.items[0].i] };
    const valid = checkGallery({ ...GALLERY, exhibitions: [entry] });
    expect(valid.ok && valid.gallery.exhibitions).toEqual([entry]);
    expect(checkGallery({ ...GALLERY, exhibitions: [{ ...entry, paintings: [-1] }] }).ok).toBe(false);
  });
});
