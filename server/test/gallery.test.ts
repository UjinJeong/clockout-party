import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createGalleryStore, GALLERY_JSON, MAX_ORIGINAL, MAX_PICTURE } from '../src/galleryStore';

const today = JSON.parse(readFileSync(new URL('../../shared/src/gallery.json', import.meta.url), 'utf8'));
const items0 = today.items;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');

/** A pretend GitHub that keeps one branch in memory. */
function fakeGitHub(start = today) {
  const files = new Map<string, Buffer>([[GALLERY_JSON, Buffer.from(JSON.stringify(start))]]);
  const blobs = new Map<string, Buffer>();
  let head = 'c0', n = 0;
  const calls: string[] = [];
  const messages: string[] = [];
  const blobSha = (b: Buffer) => 'b' + b.length + '-' + b.toString('base64').slice(-6);
  const fakeFetch: typeof globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.github.com/repos/me/party', '').replace(/\?.*$/, '');
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push(`${init.method ?? 'GET'} ${path}`);
    const ok = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (!String((init.headers as Record<string, string>).Authorization).includes('good-token')) return new Response('{}', { status: 401 });
    if (path === `/contents/${GALLERY_JSON}`) { const b = files.get(GALLERY_JSON)!; return ok({ content: b.toString('base64'), sha: blobSha(b) }); }
    if (path === '/git/ref/heads/main') return ok({ object: { sha: head } });
    if (path.startsWith('/git/commits/')) return ok({ tree: { sha: 't-' + head } });
    if (path === '/git/blobs') { const b = Buffer.from(body.content, body.encoding === 'base64' ? 'base64' : 'utf8'); const s = 'blob' + ++n; blobs.set(s, b); return ok({ sha: s }); }
    if (path === '/git/trees') { for (const e of body.tree) files.set(e.path, blobs.get(e.sha)!); return ok({ sha: 'tree' + ++n }); }
    if (path === '/git/commits') { messages.push(body.message); return ok({ sha: 'commit' + ++n, html_url: 'https://github.com/me/party/commit/x', message: body.message }); }
    if (path === '/git/refs/heads/main') { head = body.sha; return ok({}); }
    return new Response('{}', { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch: fakeFetch, files, calls, messages, head: () => head };
}

describe('saving the gallery to GitHub', () => {
  it('reads the latest list, and saves words and a new picture in one commit', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    const now = await store.load();
    expect(now.source).toBe('github');
    expect(now.gallery.items).toHaveLength(items0.length);
    expect(now.gallery.halls.map(h => h.id)).toEqual(['garden', 'face', 'toy', 'pond']);
    const items = structuredClone(now.gallery.items);
    items[0].title = '바뀐 제목';
    Object.assign(items[0], { image: 'gallery/17-new.jpg', wall: 'gallery/17-new-wall.jpg', thumb: 'gallery/17-new-t.jpg' });
    const pics = ['gallery/17-new.jpg', 'gallery/17-new-wall.jpg', 'gallery/17-new-t.jpg'].map(path => ({ path, data: JPEG }));
    const r = await store.save({ halls: now.gallery.halls, items }, pics, now.version, '민들레와 발 그림 교체');
    expect(r.ok).toBe(true);
    expect(gh.head()).not.toBe('c0');
    expect(GALLERY_JSON).toBe('shared/src/gallery.json');
    expect(JSON.parse(gh.files.get(GALLERY_JSON)!.toString()).items[0].title).toBe('바뀐 제목');
    expect(gh.files.has('client/public/gallery/17-new.jpg')).toBe(true);
    expect(gh.calls.filter(c => c === 'POST /git/commits')).toHaveLength(1);
  });
  it('saves and reloads exhibition links alongside the original catalogue', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    const { gallery, version } = await store.load();
    const exhibitions = [
      { id: 'summer', name: '여름 전시', listed: true, paintings: [gallery.items[0].i] },
      { id: 'preview', name: '미리 보는 전시', listed: false, paintings: [gallery.items[1].i] },
    ];
    expect((await store.save({ ...gallery, exhibitions }, [], version)).ok).toBe(true);
    expect((await store.load()).gallery).toEqual({ ...gallery, exhibitions });
  });

  it('stores independent exhibitions, including empty private drafts and uploaded pictures', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    const { gallery, version } = await store.load();
    const hall = { ...gallery.halls[0], color: '#6392A6' };
    const picture = { ...gallery.items[0], image: 'gallery/artist.jpg', wall: 'gallery/artist-wall.jpg', thumb: 'gallery/artist-thumb.jpg' };
    const exhibitions = [
      { id: 'artist', name: '작가 전시', listed: true, catalog: { halls: [hall], items: [picture] } },
      { id: 'draft', name: '준비 중', listed: false, catalog: { halls: [hall], items: [] } },
    ];
    const uploads = [picture.image, picture.wall, picture.thumb].map(path => ({ path, data: JPEG }));
    expect((await store.save({ ...gallery, exhibitions }, uploads, version)).ok).toBe(true);
    const artistExhibition = { ...exhibitions[0], catalog: { ...exhibitions[0].catalog, halls: [{ ...hall, color: '#6392a6' }] } };
    const draftExhibition = { ...exhibitions[1], catalog: { ...exhibitions[1].catalog, halls: [{ ...hall, color: '#6392a6' }] } };
    expect((await store.load()).gallery).toEqual({ ...gallery, exhibitions: [artistExhibition, draftExhibition] });
    expect(gh.files.has('client/public/gallery/artist.jpg')).toBe(true);
    expect(await store.save({ ...gallery, exhibitions: [{ ...exhibitions[1], listed: true }] }, [], undefined)).toMatchObject({ ok: false, status: 400 });
  });

  it('keeps the uploaded photo byte for byte as the original (bigger than the shrunk copies may be, webp too)', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    const now = await store.load();
    const items = structuredClone(now.gallery.items);
    Object.assign(items[0], { image: 'gallery/17-new.jpg', wall: 'gallery/17-new-wall.jpg', thumb: 'gallery/17-new-t.jpg', orig: 'gallery/17-new-orig.webp' });
    const photo = Buffer.concat([Buffer.from('RIFF....WEBPVP8 '), Buffer.alloc(5 * 1024 * 1024, 7)]);   // 5MB: over the 3MB of a shrunk copy
    const small = ['gallery/17-new.jpg', 'gallery/17-new-wall.jpg', 'gallery/17-new-t.jpg'].map(path => ({ path, data: JPEG }));
    const r = await store.save({ halls: now.gallery.halls, items }, [...small, { path: 'gallery/17-new-orig.webp', data: photo.toString('base64') }], now.version);
    expect(r.ok).toBe(true);
    expect(gh.files.get('client/public/gallery/17-new-orig.webp')!.equals(photo)).toBe(true);
    expect(JSON.parse(gh.files.get(GALLERY_JSON)!.toString()).items[0].orig).toBe('gallery/17-new-orig.webp');
    // the shrunk copies keep their own limit, and an original has one too
    const big = { path: 'gallery/17-new.jpg', data: Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(MAX_PICTURE)]).toString('base64') };
    expect(await store.save({ halls: now.gallery.halls, items }, [big], undefined)).toMatchObject({ ok: false, status: 400 });
    const huge = { path: 'gallery/17-new-orig.webp', data: Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(MAX_ORIGINAL)]).toString('base64') };
    expect(await store.save({ halls: now.gallery.halls, items }, [huge], undefined)).toMatchObject({ ok: false, status: 400 });
  });
  it('refuses to overwrite a newer version', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    const r = await store.save(today, [], 'old-version');
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(gh.calls).not.toContain('POST /git/commits');
  });
  it('checks before touching GitHub: bad words, stray files, not-a-picture', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    expect(await store.save({ ...today, items: [{ ...items0[0], title: '' }, ...items0.slice(1)] }, [], '')).toMatchObject({ ok: false, status: 400 });
    expect(await store.save(today, [{ path: 'gallery/unused.jpg', data: JPEG }], '')).toMatchObject({ ok: false, status: 400 });
    const items = { ...today, items: [{ ...items0[0], image: 'gallery/a.jpg', wall: 'gallery/a-w.jpg', thumb: 'gallery/a-t.jpg' }, ...items0.slice(1)] };
    const text = Buffer.from('<script>').toString('base64');
    expect(await store.save(items, [{ path: 'gallery/a.jpg', data: text }], '')).toMatchObject({ ok: false, status: 400 });
    expect(gh.calls).toEqual([]);
  });
  it('reads an older file (a bare list of paintings) as the four original halls', async () => {
    const gh = fakeGitHub(items0);
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    const now = await store.load();
    expect(now.gallery.halls).toHaveLength(4);
    expect(now.gallery.items).toHaveLength(items0.length);
  });
  it('a new hall and a painting moved into it are saved together', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    const now = await store.load();
    const g = structuredClone(now.gallery);
    g.halls.push({ id: 'hsea001', name: '바다관', color: 'slate', motion: 'water', note: '파도 소리' });
    g.items[0].room = 'hsea001';
    expect(await store.save(g, [], now.version, '새 관 "바다관"')).toMatchObject({ ok: true });
    const saved = JSON.parse(gh.files.get(GALLERY_JSON)!.toString());
    expect(saved.halls).toHaveLength(5);
    expect(saved.items[0].room).toBe('hsea001');
    expect(gh.messages[0]).toContain('새 관 "바다관"');
    expect(gh.calls.filter(c => c === 'POST /git/commits')).toHaveLength(1);
  });
  it('a wrong token says so in plain words', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'bad', repo: 'me/party', fetch: gh.fetch });
    const r = await store.save(today, [], '');
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('토큰') });
  });
  it('without a token: shows this server\'s copy, cannot save', async () => {
    const store = createGalleryStore({});
    const now = await store.load();
    expect(now).toMatchObject({ source: 'disk', canSave: false });
    expect(now.gallery.items).toHaveLength(items0.length);
    expect(await store.save(today, [], now.version)).toMatchObject({ ok: false, status: 503 });
  });
});

describe('auto motion maps', () => {
  it('saves the motion and depth maps with the picture, in the same commit', async () => {
    const gh = fakeGitHub();
    const store = createGalleryStore({ token: 'good-token', repo: 'me/party', fetch: gh.fetch });
    const now = await store.load();
    const items = structuredClone(now.gallery.items);
    Object.assign(items[0], { image: 'gallery/17-a.jpg', wall: 'gallery/17-a-wall.jpg', thumb: 'gallery/17-a-t.jpg', mask: 'gallery/17-a-m.png', depth: 'gallery/17-a-d.png', fx: { flow: 0.004 } });
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64');
    const pics = [...['gallery/17-a.jpg', 'gallery/17-a-wall.jpg', 'gallery/17-a-t.jpg'].map(path => ({ path, data: JPEG })), ...['gallery/17-a-m.png', 'gallery/17-a-d.png'].map(path => ({ path, data: PNG }))];
    const r = await store.save({ halls: now.gallery.halls, items }, pics, now.version, 'auto motion');
    expect(r.ok).toBe(true);
    expect(gh.files.has('client/public/gallery/17-a-m.png')).toBe(true);
    expect(gh.files.has('client/public/gallery/17-a-d.png')).toBe(true);
    expect(gh.calls.filter(c => c === 'POST /git/commits')).toHaveLength(1);
  });
});
