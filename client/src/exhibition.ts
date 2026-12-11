import { GALLERY, GALLERY_LAYOUT, buildGalleryLayout } from '@party/shared';

const params = new URLSearchParams(globalThis.location?.search);
const requested = import.meta.env.MODE === 'demo' || params.get('room') ? null : params.get('exhibition');
export const exhibition = requested ? GALLERY.exhibitions?.find(entry => entry.id === requested
  && (!entry.catalog || entry.catalog.items.some(item => !item.hidden))) : undefined;
export const exhibitionMissing = requested !== null && !exhibition;
export const listedExhibitions = (GALLERY.exhibitions ?? []).filter(entry => entry.listed);

const selected = new Set(exhibition?.paintings);
export const exhibitionArt = exhibition?.catalog
  ? exhibition.catalog.items.filter(item => !item.hidden)
  : GALLERY.items.filter(item => exhibition ? selected.has(item.i) : !item.hidden);
const counts = new Map<string, number>();
for (const item of exhibitionArt) counts.set(item.room, (counts.get(item.room) ?? 0) + 1);
export const exhibitionHalls = exhibition?.catalog?.halls
  ?? (exhibition ? GALLERY.halls.filter(hall => counts.has(hall.id)) : GALLERY.halls);
export const exhibitionLayout = exhibition
  ? buildGalleryLayout(exhibitionHalls, Object.fromEntries(counts))
  : GALLERY_LAYOUT;
