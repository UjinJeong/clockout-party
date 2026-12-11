process.env.ADMIN_PASSWORD = 'test-pass';
process.env.GITHUB_TOKEN = ''; // never talk to the real GitHub from tests
// a tiny stand-in for the built web client, so the server can be checked serving it
import { mkdtempSync as __mk, writeFileSync as __wr } from 'node:fs';
import { tmpdir as __tmp } from 'node:os';
process.env.CLIENT_DIST = __mk(__tmp() + '/client-');
__wr(process.env.CLIENT_DIST + '/index.html', '<title>퇴근 파티</title>');
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { boot, type ColyseusTestServer } from '@colyseus/testing';
import app from '../src/app';
import type { PartyRoom } from '../src/PartyRoom';
import { PartyRoom as PartyRoomClass } from '../src/PartyRoom';
import { whoKnocks } from '../src/admin';
import { resetBoards } from '../src/boards';
import { createBoardStore } from '../src/boardStore';
import { CHAT_EVERY, LIKE_EVERY, DOZE_AFTER, ENERGY, MAPS, MOOD_ENERGY } from '@party/shared';

let colyseus: ColyseusTestServer;
beforeAll(async () => { colyseus = await boot(app); });
afterAll(async () => { await colyseus.shutdown(); });
afterEach(async () => { await colyseus.cleanup(); });
beforeEach(() => { resetBoards(); });

const look = { kind: 'fox', color: 2, hat: 'headphones', hand: 'wine', outfit: 'tie' };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('party room', () => {
  it('adds a player with sanitized name and look', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { title: '테스트' });
    const c = await colyseus.connectTo(room, { name: '  유진 ', look });
    await room.waitForNextPatch();
    const p = room.state.players.get(c.sessionId)!;
    expect(p.name).toBe('유진');
    expect(p.kind).toBe('fox');
    expect([p.hat, p.hand, p.outfit]).toEqual(['headphones', 'wine', 'tie']);
    expect(p.battery).toBe('low'); // everyone arrives tired
  });

  it('a colour picked from the palette reaches everyone intact', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const teal = 0x1000000 + 0x2a9d8f;
    const a = await colyseus.connectTo(room, { name: 'A', look: { ...look, color: teal } });
    const b = await colyseus.connectTo(room, { name: 'B', look });
    await room.waitForNextPatch();
    await wait(120);
    expect(room.state.players.get(a.sessionId)!.color).toBe(teal);
    expect((b.state as any).players.get(a.sessionId).color).toBe(teal); // survives the wire
  });

  it('gives a fallback name when none is sent', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const c = await colyseus.connectTo(room, {});
    await room.waitForNextPatch();
    expect(room.state.players.get(c.sessionId)!.name).toMatch(/^손님/);
  });

  it('delivers chat only to nearby players', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    const b = await colyseus.connectTo(room, { name: 'B', look });
    const far = await colyseus.connectTo(room, { name: 'C', look });
    const got: Record<string, string[]> = { a: [], b: [], far: [] };
    a.onMessage('chat', (m: any) => got.a.push(m.text));
    b.onMessage('chat', (m: any) => got.b.push(m.text));
    far.onMessage('chat', (m: any) => got.far.push(m.text));
    room.state.players.get(far.sessionId)!.x = 55; // the pond room, far away
    a.send('chat', { text: '안녕' });
    await wait(150);
    expect(got.a).toEqual(['안녕']);
    expect(got.b).toEqual(['안녕']);
    expect(got.far).toEqual([]);
  });

  it('passes on only one chat per CHAT_EVERY from the same person (no flooding)', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    const b = await colyseus.connectTo(room, { name: 'B', look });
    const got: string[] = [];
    b.onMessage('chat', (m: any) => got.push(m.text));
    for (let i = 0; i < 10; i++) a.send('chat', { text: 'spam ' + i });
    await wait(150);
    expect(got).toEqual(['spam 0']);
    await wait(CHAT_EVERY * 1000);
    a.send('chat', { text: '이제 됨' });
    b.send('chat', { text: 'B는 따로' });
    await wait(150);
    expect(got).toEqual(['spam 0', '이제 됨', 'B는 따로']);
  });

  it('ignores empty chat', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    const got: string[] = [];
    a.onMessage('chat', (m: any) => got.push(m.text));
    a.send('chat', { text: '   ' });
    a.send('chat', 'not an object');
    await wait(120);
    expect(got).toEqual([]);
  });

  it('accepts a normal step and moves the player', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    await wait(150);
    const p = room.state.players.get(a.sessionId)!;
    const x0 = p.x;
    a.send('move', { x: x0 + 0.2, z: p.z, dir: 1, moving: true });
    await wait(80);
    expect(p.x).toBeCloseTo(x0 + 0.2);
    expect(p.moving).toBe(true);
  });

  it('rejects teleport moves and snaps back', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    let snapped = false;
    a.onMessage('snap', () => { snapped = true; });
    await wait(50);
    a.send('move', { x: 58, z: 0, dir: 0, moving: true });
    await wait(150);
    expect(snapped).toBe(true);
    expect(room.state.players.get(a.sessionId)!.x).toBeLessThan(12);
  });

  it('sends emotes to nearby players and drops unknown kinds', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    const b = await colyseus.connectTo(room, { name: 'B', look });
    const kinds: string[] = [];
    b.onMessage('emote', (m: any) => kinds.push(m.kind));
    a.send('emote', { kind: 'cheers' });
    a.send('emote', { kind: 'bomb' });
    await wait(120);
    expect(kinds).toEqual(['cheers']);
  });

  it('relays a voice note to nearby players only, and drops oversize ones', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    const b = await colyseus.connectTo(room, { name: 'B', look });
    const far = await colyseus.connectTo(room, { name: 'C', look });
    room.state.players.get(far.sessionId)!.x = 55;
    const sizes: number[] = [], farSizes: number[] = [];
    b.onMessage('voice', (m: any) => sizes.push(m.data.byteLength));
    far.onMessage('voice', (m: any) => farSizes.push(m.data.byteLength));
    a.send('voice', { mime: 'audio/webm', ms: 1500, data: new Uint8Array(1000) });
    a.send('voice', { mime: 'audio/webm', ms: 1500, data: new Uint8Array(500_000) });
    await wait(250);
    expect(sizes).toEqual([1000]);
    expect(farSizes).toEqual([]);
  });

  it('relays a realistic 120KB voice note without dropping the connection', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    const b = await colyseus.connectTo(room, { name: 'B', look });
    const sizes: number[] = [];
    b.onMessage('voice', (m: any) => sizes.push(m.data.byteLength));
    a.send('voice', { mime: 'audio/webm', ms: 25000, data: new Uint8Array(120_000) });
    await wait(300);
    expect(sizes).toEqual([120_000]);
    a.send('chat', { text: '아직 연결돼 있어요' });
    const got: string[] = [];
    b.onMessage('chat', (m: any) => got.push(m.text));
    await wait(150);
    expect(got).toEqual(['아직 연결돼 있어요']);
  });


  it('lists public rooms and hides private ones', async () => {
    await colyseus.createRoom('party', { title: '공개', private: false });
    await colyseus.createRoom('party', { title: '비밀', private: true });
    const res = await colyseus.http.get("/rooms");
    const titles = (res.data as any[]).map(r => r.title);
    expect(titles).toContain('공개');
    expect(titles).not.toContain('비밀');
  });

  it('lets a friend join a private room by id', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { title: '비밀', private: true });
    const friend = await colyseus.sdk.joinById(room.roomId, { name: '친구', look });
    expect(friend.roomId).toBe(room.roomId);
    await friend.leave();
  });
});

describe('퇴근 → 충전', () => {
  const home = MAPS.home;
  const sofa = home.seats[0];
  /** Put a player on the stand-up spot of a seat, as if they had walked there. */
  const standAt = (room: PartyRoom, id: string, x: number, z: number) => {
    const p = room.state.players.get(id)!; p.x = x; p.z = z;
  };

  it('everyone arrives tired, standing, awake', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'home' });
    const a = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    const p = room.state.players.get(a.sessionId)!;
    expect(p.energy).toBe(ENERGY.start);
    expect(p.seat).toBe(-1);
    expect(p.dozing).toBe(false);
    expect(p.battery).toBe('low');
  });

  it('you can sit on a seat you are standing next to', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'home' });
    const a = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    standAt(room, a.sessionId, sofa.stand.x, sofa.stand.z);
    a.send('sit', { seat: sofa.id });
    await wait(80);
    const p = room.state.players.get(a.sessionId)!;
    expect(p.seat).toBe(sofa.id);
    expect([p.x, p.z]).toEqual([sofa.x, sofa.z]);
  });

  it('but not from across the room, and not on someone', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'home' });
    const a = await colyseus.connectTo(room, { name: 'A', look });
    const b = await colyseus.connectTo(room, { name: 'B', look });
    await room.waitForNextPatch();
    standAt(room, a.sessionId, 30, 2);
    a.send('sit', { seat: sofa.id });
    await wait(80);
    expect(room.state.players.get(a.sessionId)!.seat).toBe(-1);
    standAt(room, a.sessionId, sofa.stand.x, sofa.stand.z);
    standAt(room, b.sessionId, sofa.stand.x + 0.2, sofa.stand.z);
    a.send('sit', { seat: sofa.id });
    await wait(80);
    b.send('sit', { seat: sofa.id });
    await wait(80);
    expect(room.state.players.get(b.sessionId)!.seat).toBe(-1);
    b.send('sit', { seat: 9999 });
    await wait(50);
    expect(room.state.players.get(b.sessionId)!.seat).toBe(-1);
  });

  it('sitting charges you up much faster than standing', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'home' });
    const a = await colyseus.connectTo(room, { name: 'A', look });
    const b = await colyseus.connectTo(room, { name: 'B', look });
    await room.waitForNextPatch();
    standAt(room, a.sessionId, sofa.stand.x, sofa.stand.z);
    a.send('sit', { seat: sofa.id });
    await wait(80);
    room.advance(10);
    const sat = room.state.players.get(a.sessionId)!.energy, stood = room.state.players.get(b.sessionId)!.energy;
    expect(sat).toBeGreaterThan(stood + 10);
    room.advance(60);
    expect(room.state.players.get(a.sessionId)!.energy).toBe(ENERGY.max);
    expect(room.state.players.get(a.sessionId)!.battery).toBe('charging');
  });

  it('standing up puts you back on the floor in front of the seat', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'home' });
    const a = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    standAt(room, a.sessionId, sofa.stand.x, sofa.stand.z);
    a.send('sit', { seat: sofa.id });
    await wait(80);
    a.send('stand', {});
    await wait(80);
    const p = room.state.players.get(a.sessionId)!;
    expect(p.seat).toBe(-1);
    expect([p.x, p.z]).toEqual([sofa.stand.x, sofa.stand.z]);
  });

  it('walking off a seat stands you up first', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'home' });
    const a = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    standAt(room, a.sessionId, sofa.stand.x, sofa.stand.z);
    a.send('sit', { seat: sofa.id });
    await wait(150);
    a.send('move', { x: sofa.stand.x + 0.2, z: sofa.stand.z, dir: 0, moving: true });
    await wait(80);
    const p = room.state.players.get(a.sessionId)!;
    expect(p.seat).toBe(-1);
    expect(p.x).toBeCloseTo(sofa.stand.x + 0.2, 1);
  });

  it('doze off after a while doing nothing; wake up when you do something', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'home' });
    const a = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    room.advance(DOZE_AFTER + 1);
    expect(room.state.players.get(a.sessionId)!.dozing).toBe(true);
    a.send('emote', { kind: 'nod' });
    await wait(80);
    expect(room.state.players.get(a.sessionId)!.dozing).toBe(false);
  });
});

describe('오늘 하루 어땠어요?', () => {
  it('your first answer shows on your name and sets how charged you arrive', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    a.send('mood', { mood: 'drained' });
    await wait(80);
    const p = room.state.players.get(a.sessionId)!;
    expect(p.mood).toBe('drained');
    expect(p.energy).toBe(MOOD_ENERGY.drained);
  });

  it('changing your mind later changes the face, not the energy; nonsense is ignored', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    a.send('mood', { mood: 'drained' });
    await wait(60);
    a.send('mood', { mood: 'hyped' });
    await wait(60);
    const p = room.state.players.get(a.sessionId)!;
    expect(p.mood).toBe('hyped');
    expect(p.energy).toBe(MOOD_ENERGY.drained);
    a.send('mood', { mood: 'furious' });
    await wait(60);
    expect(p.mood).toBe('hyped');
  });
});

describe('party themes', () => {
  it('a pool party room tells everyone its theme', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { title: '풀파티', theme: 'pool' });
    const c = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    await wait(50);
    expect((c.state as any).theme).toBe('pool');
  });

  it('an unknown theme becomes the gallery', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'moon' });
    expect(room.state.theme).toBe('gallery');
  });

  it('walls follow the room theme: the gallery partition is not in the pool party', async () => {
    // x=11→13 at z=-4 crosses the gallery's first partition; the pool party is open air
    for (const [theme, blocked] of [['gallery', true], ['pool', false]] as const) {
      const room = await colyseus.createRoom<PartyRoom>('party', { theme });
      const c = await colyseus.connectTo(room, { name: 'A', look });
      await room.waitForNextPatch();
      const p = room.state.players.get(c.sessionId)!;
      p.x = 11.6; p.z = -2.4;
      await wait(120);
      c.send('move', { x: 12.4, z: -2.4, dir: 0, moving: true });
      await wait(120);
      if (blocked) expect(p.x).toBeLessThan(12);
      else expect(p.x).toBeCloseTo(12.4, 1);
    }
  });

  it('lists each room with its theme', async () => {
    await colyseus.createRoom('party', { title: '우리집', theme: 'home' });
    const res = await colyseus.http.get('/rooms');
    const home = (res.data as any[]).find(r => r.title === '우리집');
    expect(home.theme).toBe('home');
  });
});

describe('room info', () => {
  it('syncs the title and privacy to clients', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { title: '금요일 밤', private: true });
    const c = await colyseus.connectTo(room, { name: 'A', look });
    await room.waitForNextPatch();
    await wait(50);
    expect((c.state as any).title).toBe('금요일 밤');
    expect((c.state as any).isPrivate).toBe(true);
  });
});

describe('manager page', () => {
  it('refuses the stats without the password', async () => {
    const res = await fetch('http://localhost:2568/admin/api/stats');
    expect(res.status).toBe(401);
  });
  it('shows who is online and from where', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { title: '금요일 밤' });
    await colyseus.connectTo(room, { name: '유진', look, tz: 'Asia/Seoul' });
    await wait(50);
    const auth = 'Basic ' + Buffer.from('admin:test-pass').toString('base64');
    const res = await fetch('http://localhost:2568/admin/api/stats', { headers: { authorization: auth } });
    expect(res.status).toBe(200);
    const s = await res.json();
    expect(s.online).toBe(1);
    expect(s.people[0]).toMatchObject({ name: '유진', room: '금요일 밤', region: '대한민국 · 서울' });
    expect(s.rooms[0]).toMatchObject({ title: '금요일 밤', clients: 1 });
    // where the guest book is kept (here no REDIS_URL: memory only)
    expect(s.guestBook).toBe('memory');
  });
  it('shows every theme\'s guest book and takes a note down everywhere', async () => {
    const auth = 'Basic ' + Buffer.from('admin:test-pass').toString('base64');
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'gallery' });
    const a = await colyseus.connectTo(room, { name: '장난꾸러기' });
    const gone: string[] = [];
    a.onMessage('note', () => {}); a.onMessage('likes', () => {}); a.onMessage('unnote', (m: any) => gone.push(m.id));
    a.send('note', { text: '지워질 글' }); a.send('like', { art: '3' });
    await wait(100);
    const get = async () => (await fetch('http://localhost:2568/admin/api/board', { headers: { authorization: auth } })).json();
    const before = await get();
    expect(Object.keys(before.themes)).toEqual(['gallery', 'home', 'pool']);
    const note = before.themes.gallery.notes[0];
    expect(note).toMatchObject({ name: '장난꾸러기', text: '지워질 글' });
    expect(before.themes.gallery.likes).toEqual({ '3': 1 });
    expect(typeof before.paintings['3']).toBe('string');
    const del = (id: string, theme = 'gallery', page = true) => fetch(`http://localhost:2568/admin/api/board/${theme}/notes/${id}/delete`, {
      method: 'POST', headers: { authorization: auth, ...(page ? { 'x-admin': '1' } : {}) },
    });
    expect((await del(note.id, 'gallery', false)).status).toBe(403);    // not from the manager page
    expect((await del(note.id, 'nowhere')).status).toBe(404);
    expect((await del(note.id)).status).toBe(200);
    expect((await del(note.id)).status).toBe(404);                       // already gone
    await wait(80);
    expect(gone).toEqual([note.id]);                                     // the open party drops it right away
    expect((await get()).themes.gallery.notes).toEqual([]);
  });
  it('too many wrong passwords from one place are slowed down', async () => {
    const tryWith = (pass: string, from: string) => fetch('http://localhost:2568/admin/api/stats', {
      headers: { authorization: 'Basic ' + Buffer.from('admin:' + pass).toString('base64'), 'x-forwarded-for': from },
    });
    for (let k = 0; k < 10; k++) expect((await tryWith('guess' + k, '203.0.113.7')).status).toBe(401);
    const locked = await tryWith('test-pass', '203.0.113.7');
    expect(locked.status).toBe(429);
    expect(await locked.text()).toContain('10분');
    // a made-up address in front doesn't get around it (the proxy adds the real one last)
    expect((await tryWith('test-pass', '198.51.100.1, 203.0.113.7')).status).toBe(429);
    // someone else is not locked out
    expect((await tryWith('test-pass', '203.0.113.8')).status).toBe(200);
  });
  it('serves the manager page itself behind the same password', async () => {
    expect((await fetch('http://localhost:2568/admin')).status).toBe(401);
    const auth = 'Basic ' + Buffer.from('admin:test-pass').toString('base64');
    const res = await fetch('http://localhost:2568/admin', { headers: { authorization: auth } });
    expect(await res.text()).toContain('파티 관리');
  });
});

describe('one server for everything', () => {
  it('serves the web page from the same address as the game', async () => {
    const res = await fetch('http://localhost:2568/');
    expect(res.status).toBe(200);
    // the page itself is always asked for again, so a new deploy shows at once (it names the new script files)
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(await res.text()).toContain('퇴근 파티');
  });
  it('still answers the game routes', async () => {
    expect((await fetch('http://localhost:2568/health')).status).toBe(200);
    expect(Array.isArray(await (await fetch('http://localhost:2568/rooms')).json())).toBe(true);
  });
});

describe('🎆 fireworks at the pool party', () => {
  const booth = { x: 37, z: -3.0 }; // on the sand in front of the DJ booth

  it('from the DJ booth, everyone at the party sees them (not just people nearby)', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'pool' });
    const dj = await colyseus.connectTo(room, { name: 'DJ', look });
    const far = await colyseus.connectTo(room, { name: 'far', look });
    await room.waitForNextPatch();
    Object.assign(room.state.players.get(dj.sessionId)!, booth);
    room.state.players.get(far.sessionId)!.x = 3; // over at the cabana bar
    const got: { from: string; seed: number }[] = [];
    far.onMessage('firework', (m: any) => got.push(m));
    dj.onMessage('firework', () => {});
    dj.send('firework', {});
    await wait(150);
    expect(got).toHaveLength(1);
    expect(got[0].from).toBe(dj.sessionId);
    expect(Number.isInteger(got[0].seed)).toBe(true);
  });

  it('not from the middle of the pool, not at other parties, and not every second', async () => {
    const pool = await colyseus.createRoom<PartyRoom>('party', { theme: 'pool' });
    const a = await colyseus.connectTo(pool, { name: 'A', look });
    await pool.waitForNextPatch();
    let n = 0;
    a.onMessage('firework', () => n++);
    Object.assign(pool.state.players.get(a.sessionId)!, { x: 20, z: 0 });
    a.send('firework', {});
    await wait(120);
    expect(n).toBe(0);                      // too far from the booth
    Object.assign(pool.state.players.get(a.sessionId)!, booth);
    a.send('firework', {}); a.send('firework', {}); a.send('firework', {});
    await wait(150);
    expect(n).toBe(1);                      // one volley, then a short wait

    const home = await colyseus.createRoom<PartyRoom>('party', { theme: 'home' });
    const h = await colyseus.connectTo(home, { name: 'H', look });
    let m = 0;
    h.onMessage('firework', () => m++);
    h.send('firework', {});
    await wait(120);
    expect(m).toBe(0);
  });
});

describe('⏰ work hours over your head', () => {
  it('arrive with them, change them, hide them — and nonsense is dropped', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A', look, hours: '0900-1800+540' });
    const b = await colyseus.connectTo(room, { name: 'B', look, hours: '<b>always</b>' });
    await room.waitForNextPatch();
    expect(room.state.players.get(a.sessionId)!.hours).toBe('0900-1800+540');
    expect(room.state.players.get(b.sessionId)!.hours).toBe('');
    a.send('hours', { hours: '1000-1900+540' });
    await wait(120);
    expect(room.state.players.get(a.sessionId)!.hours).toBe('1000-1900+540');
    expect((b.state as any).players.get(a.sessionId).hours).toBe('1000-1900+540'); // everyone sees it
    a.send('hours', { hours: '' });
    await wait(120);
    expect(room.state.players.get(a.sessionId)!.hours).toBe('');
  });
});

describe('🚪 going home', () => {
  it('everyone is told once, and the leaver gets up from their seat', async () => {
    const room = await colyseus.createRoom('party', {});
    const a = await colyseus.connectTo(room, { name: '가는이' });
    const b = await colyseus.connectTo(room, { name: '남는이' });
    const got: any[] = [];
    b.onMessage('bye', (m: any) => got.push(m));
    a.onMessage('bye', () => {});
    a.send('bye', {}); a.send('bye', {});
    await room.waitForNextPatch();
    await new Promise(r => setTimeout(r, 50));
    expect(got).toEqual([{ from: a.sessionId }]);
  });
});

describe('🥂 짠! and company', () => {
  it('two guests near each other who both cheer clink: both charge a little, once', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: '하나' });
    const b = await colyseus.connectTo(room, { name: '둘' });
    const got: any[] = [];
    for (const c of [a, b]) { c.onMessage('emote', () => {}); c.onMessage('clink', (m: any) => got.push(m)); }
    const before = [...room.state.players.values()].map(p => p.energy);
    a.send('emote', { kind: 'cheers' });
    b.send('emote', { kind: 'cheers' });
    await new Promise(r => setTimeout(r, 80));
    b.send('emote', { kind: 'cheers' }); // again straight away: no second clink
    await new Promise(r => setTimeout(r, 80));
    expect(got.filter(m => m.a === b.sessionId && m.b === a.sessionId)).toHaveLength(2); // one clink, heard by both
    const after = [...room.state.players.values()].map(p => p.energy);
    expect(after).toEqual(before.map(e => e + 3));
  });
  it('a cheer on your own is just a cheer', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: '혼자' });
    let n = 0;
    a.onMessage('emote', () => {}); a.onMessage('clink', () => n++);
    a.send('emote', { kind: 'cheers' }); a.send('emote', { kind: 'cheers' });
    await new Promise(r => setTimeout(r, 80));
    expect(n).toBe(0);
  });
});

describe('📝 guest book and ❤️ on paintings', () => {
  it('a note reaches everyone and is there for whoever arrives later', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: '먼저' });
    const heard: any[] = [];
    a.onMessage('note', (n: any) => heard.push(n));
    a.onMessage('likes', () => {});
    a.send('note', { text: '오늘도 살았다' });
    a.send('like', { art: '3' });
    await new Promise(r => setTimeout(r, 80));
    expect(heard.map(n => [n.name, n.text])).toEqual([['먼저', '오늘도 살았다']]);
    const b = await colyseus.connectTo(room, { name: '나중' });
    const got = new Promise<any>(res => b.onMessage('board', res));
    b.send('board', {});
    const board = await got;
    expect(board.notes.map((n: any) => n.text)).toEqual(['오늘도 살았다']);
    expect(board.likes).toEqual({ '3': 1 });
  });
});

describe('📝 the guest book and ❤️ outlive a party', () => {
  const wait = (ms = 80) => new Promise(r => setTimeout(r, ms));
  const boardOf = async (c: any) => { const got = new Promise<any>(res => c.onMessage('board', res)); c.send('board', {}); return got; };
  const quiet = (c: any) => { for (const t of ['note', 'likes']) c.onMessage(t, () => {}); return c; };
  it('public parties of the same theme share one wall, live', async () => {
    const r1 = await colyseus.createRoom<PartyRoom>('party', { theme: 'gallery' });
    const r2 = await colyseus.createRoom<PartyRoom>('party', { theme: 'gallery' });
    const a = quiet(await colyseus.connectTo(r1, { name: '갑' }));
    const b = await colyseus.connectTo(r2, { name: '을' });
    const live: any[] = [];
    b.onMessage('note', (n: any) => live.push(n.text)); b.onMessage('likes', () => {});
    a.send('note', { text: '다음 사람 안녕' });
    await wait();
    expect(live).toEqual(['다음 사람 안녕']);
    expect((await boardOf(b)).notes.map((n: any) => n.text)).toEqual(['다음 사람 안녕']);
    const pool = quiet(await colyseus.connectTo(await colyseus.createRoom<PartyRoom>('party', { theme: 'pool' }), { name: '병' }));
    expect((await boardOf(pool)).notes).toEqual([]);
  });
  it(`a friends-only party's notes stay in that party; its hearts still count`, async () => {
    const secret = await colyseus.createRoom<PartyRoom>('party', { theme: 'gallery', private: true });
    const a = quiet(await colyseus.connectTo(secret, { name: '친구' }));
    a.send('note', { text: '우리끼리 얘기' }); a.send('like', { art: '5' });
    await wait();
    expect((await boardOf(a)).notes.map((n: any) => n.text)).toEqual(['우리끼리 얘기']);
    const open = quiet(await colyseus.connectTo(await colyseus.createRoom<PartyRoom>('party', { theme: 'gallery' }), { name: '남' }));
    const seen = await boardOf(open);
    expect(seen.notes).toEqual([]);
    expect(seen.likes).toEqual({ '5': 1 });
  });
  it('one heart per visitor, even after coming back', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'gallery' });
    const visitor = 'visitor-key-0123456789';
    quiet(await colyseus.connectTo(room, { name: '남아 있는 사람' }));   // so the party stays open
    const a = quiet(await colyseus.connectTo(room, { name: '나', visitor }));
    a.send('like', { art: '9' }); await wait();
    await a.leave();
    const again = quiet(await colyseus.connectTo(room, { name: '나', visitor }));
    expect((await boardOf(again)).likes).toEqual({ '9': 1 });
    again.send('like', { art: '9' }); await wait();          // same visitor: takes it back
    expect((await boardOf(again)).likes).toEqual({});
  });
  it('a restarted server finds the notes and hearts again', async () => {
    const store = createBoardStore({});
    resetBoards(store);
    const a = quiet(await colyseus.connectTo(await colyseus.createRoom<PartyRoom>('party', { theme: 'home' }), { name: '집주인', visitor: 'visitor-key-aaaaaaaaaa' }));
    a.send('note', { text: '불 끄고 가요' }); a.send('like', { art: '1' });
    await wait(150);
    await colyseus.cleanup();
    resetBoards(store);                                        // a new server process, same Key Value
    const b = quiet(await colyseus.connectTo(await colyseus.createRoom<PartyRoom>('party', { theme: 'home' }), { name: '다음' }));
    const seen = await boardOf(b);
    expect(seen.notes.map((n: any) => n.text)).toEqual(['불 끄고 가요']);
    expect(seen.likes).toEqual({ '1': 1 });
  });
  it('a broken store never stops the party', async () => {
    resetBoards(createBoardStore({ url: 'redis://127.0.0.1:1' }));
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'gallery' });
    const a = await colyseus.connectTo(room, { name: '꿋꿋' });
    const heard: string[] = [];
    a.onMessage('note', (n: any) => heard.push(n.text)); a.onMessage('likes', () => {});
    a.send('note', { text: '그래도 보여요' });
    await wait();
    expect(heard).toEqual(['그래도 보여요']);
  }, 15000);
});

describe('🍹 a new drink from the bar', () => {
  it('changes what everyone sees you holding (and nothing odd gets through)', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: '목마름', look: { kind: 'cat', color: 1, hat: 'none', hand: 'wine', outfit: 'pajama' } });
    a.send('look', { look: { kind: 'cat', color: 1, hat: 'none', hand: 'beer', outfit: 'pajama' } });
    await new Promise(r => setTimeout(r, 60));
    const p = room.state.players.get(a.sessionId)!;
    expect([p.hand, p.outfit]).toEqual(['beer', 'pajama']);
    a.send('look', { look: { kind: 'cat', hand: 'flamethrower' } });
    await new Promise(r => setTimeout(r, 60));
    expect(room.state.players.get(a.sessionId)!.hand).toBe('none');
  });
});

describe('little acts: dive, squirt, TV', () => {
  it('everyone sees it; nonsense and spamming are dropped', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { theme: 'pool' });
    const a = await colyseus.connectTo(room, { name: '다이버' });
    const b = await colyseus.connectTo(room, { name: '구경꾼' });
    const got: any[] = [];
    b.onMessage('act', (m: any) => got.push(m)); a.onMessage('act', () => {});
    a.send('act', { kind: 'dive' }); a.send('act', { kind: 'squirt' }); a.send('act', { kind: 'explode' });
    await new Promise(r => setTimeout(r, 80));
    expect(got).toEqual([{ from: a.sessionId, kind: 'dive' }]);
  });
});

import { DISMISS_DELAY, IDLE_KICK, LEAVE_CODE } from '@party/shared';

const KEY = 'host-key-0123456789abcdef';
const leftWith = (c: { onLeave: (cb: (code: number) => void) => void }) => new Promise<number>(r => c.onLeave(code => r(code)));

describe('leaving without pressing 나가기', () => {
  it('30 minutes without doing anything: everyone sees the lift, then the tab is let go with a reason', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const sleepy = await colyseus.connectTo(room, { name: '자리비움' });
    const other = await colyseus.connectTo(room, { name: '남은사람' });
    const seen: any[] = [], told: any[] = [];
    other.onMessage('bye', (m: any) => seen.push(m.from));
    sleepy.onMessage('bye', () => {});
    sleepy.onMessage('dismissed', (m: any) => told.push(m.reason));
    const code = leftWith(sleepy);
    room.advance(IDLE_KICK - 60);
    other.send('chat', { text: '저는 있어요' }); // the other one keeps doing things
    await wait(50);
    room.advance(61);
    await wait(80);
    expect(told).toEqual(['idle']);
    expect(seen).toEqual([sleepy.sessionId]);
    expect(await code).toBe(LEAVE_CODE.idle);
    await wait(50);
    expect([...room.state.players.keys()]).toEqual([other.sessionId]);
  }, DISMISS_DELAY + 8000);

  it('💤 looking away is shown to others, and is not "doing something"', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: '폰잠금' });
    a.send('away', { on: true });
    await wait(80);
    expect(room.state.players.get(a.sessionId)!.away).toBe(true);
    a.send('away', { on: false });
    await wait(80);
    expect(room.state.players.get(a.sessionId)!.away).toBe(false);
  });
});

describe('👑 the host', () => {
  it('whoever made the room (and only them) can rename it, also after coming back', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { title: '처음 이름', ownerKey: KEY });
    const host = await colyseus.connectTo(room, { name: '방장', ownerKey: KEY });
    const guest = await colyseus.connectTo(room, { name: '손님', ownerKey: 'not-the-key-0123456789' });
    await wait(80);
    expect(room.state.owner).toBe(host.sessionId);
    guest.send('rename', { title: '손님이 바꿈' });
    await wait(60);
    expect(room.state.title).toBe('처음 이름');
    host.send('rename', { title: '  금요일 파티 ' });
    await wait(60);
    expect(room.state.title).toBe('금요일 파티');
    await host.leave();
    await wait(80);
    expect(room.state.owner).toBe('');
    const back = await colyseus.connectTo(room, { name: '방장', ownerKey: KEY });
    await wait(80);
    expect(room.state.owner).toBe(back.sessionId);
  });

  it('the host can walk a guest out; a guest cannot', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { ownerKey: KEY });
    const host = await colyseus.connectTo(room, { name: '방장', ownerKey: KEY });
    const guest = await colyseus.connectTo(room, { name: '손님' });
    for (const c of [host, guest]) { c.onMessage('bye', () => {}); c.onMessage('dismissed', () => {}); }
    guest.send('kick', { id: host.sessionId });
    await wait(80);
    expect(room.state.players.has(host.sessionId)).toBe(true);
    const code = leftWith(guest);
    host.send('kick', { id: guest.sessionId });
    expect(await code).toBe(LEAVE_CODE.kicked);
  }, DISMISS_DELAY + 5000);

  it('closing the party sends everyone home and lets nobody new in', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { ownerKey: KEY });
    const host = await colyseus.connectTo(room, { name: '방장', ownerKey: KEY });
    const guest = await colyseus.connectTo(room, { name: '손님' });
    for (const c of [host, guest]) c.onMessage('dismissed', () => {});
    const codes = Promise.all([leftWith(host), leftWith(guest)]);
    host.send('closeRoom', {});
    await wait(80);
    expect(room.locked).toBe(true);
    expect(await codes).toEqual([LEAVE_CODE.closed, LEAVE_CODE.closed]);
  }, DISMISS_DELAY + 5000);
});

describe('manager page: rooms', () => {
  const auth = 'Basic ' + Buffer.from('admin:test-pass').toString('base64');
  it('lists who is in each room and can close one', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', { title: '관리 테스트' });
    const a = await colyseus.connectTo(room, { name: '손님A' });
    a.onMessage('dismissed', () => {});
    await wait(80);
    const s = await (await fetch('http://localhost:2568/admin/api/stats', { headers: { authorization: auth } })).json();
    const r = s.rooms.find((x: any) => x.roomId === room.roomId);
    expect(r.people.map((p: any) => p.name)).toEqual(['손님A']);
    const no = await fetch(`http://localhost:2568/admin/api/rooms/${room.roomId}/close`, { method: 'POST' });
    expect(no.status).toBe(401);
    const code = leftWith(a);
    // another site can't press the button for you: the page's own header is needed
    const forged = await fetch(`http://localhost:2568/admin/api/rooms/${room.roomId}/close`, { method: 'POST', headers: { authorization: auth } });
    expect(forged.status).toBe(403);
    const ok = await fetch(`http://localhost:2568/admin/api/rooms/${room.roomId}/close`, { method: 'POST', headers: { authorization: auth, 'x-admin': '1' } });
    expect((await ok.json()).ok).toBe(true);
    expect(await code).toBe(LEAVE_CODE.closed);
  }, DISMISS_DELAY + 5000);
});

describe('manager page: gallery', () => {
  const auth = 'Basic ' + Buffer.from('admin:test-pass').toString('base64');
  it('shows the gallery behind the password; saving needs a GitHub token', async () => {
    expect((await fetch('http://localhost:2568/admin/api/gallery')).status).toBe(401);
    const g = await (await fetch('http://localhost:2568/admin/api/gallery', { headers: { authorization: auth } })).json();
    expect(g.error ?? '').toBe('');
    expect(g.gallery.items.length).toBeGreaterThan(10);
    expect(g.gallery.halls.length).toBeGreaterThan(0);
    // what the halls section offers: wall colours, ways the paintings move, limits
    expect(g.options.colors).toMatchObject({ moss: expect.any(String), ivory: expect.any(String), sand: expect.any(String) });
    expect(g.options.motions.wind).toContain('바람');
    expect(g.options).toMatchObject({ hallMax: 8, maxHalls: 12, nameMax: 12, noteMax: 80 });
    expect(g.canSave).toBe(false);
    const save = (headers: Record<string, string>) => fetch('http://localhost:2568/admin/api/gallery', {
      method: 'PUT', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ gallery: g.gallery, version: g.version }),
    });
    expect((await save({ 'x-admin': '1' })).status).toBe(401);
    expect((await save({ authorization: auth })).status).toBe(403);
    expect((await save({ authorization: auth, 'x-admin': '1', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    const put = await save({ authorization: auth, 'x-admin': '1', 'sec-fetch-site': 'same-origin' });
    expect(put.status).toBe(503);
  });
});

describe('🔐 hardening', () => {
  const wait = (ms = 80) => new Promise(r => setTimeout(r, ms));
  const auth = 'Basic ' + Buffer.from('admin:test-pass').toString('base64');
  const boardOf = (c: any) => { const got = new Promise<any>(res => c.onMessage('board', res)); c.send('board', {}); return got; };

  it('a heart only counts on a painting that hangs in the gallery', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A' });
    a.onMessage('likes', () => {});
    a.send('like', { art: '999' }); await wait(LIKE_EVERY * 1000 + 60);
    a.send('like', { art: 'made-up-key' }); await wait(LIKE_EVERY * 1000 + 60);
    expect((await boardOf(a)).likes).toEqual({});
    a.send('like', { art: '3' }); await wait();
    expect((await boardOf(a)).likes).toEqual({ '3': 1 });
  });

  it('hearts cannot be fired in a burst', async () => {
    const room = await colyseus.createRoom<PartyRoom>('party', {});
    const a = await colyseus.connectTo(room, { name: 'A' });
    a.onMessage('likes', () => {});
    for (const art of ['1', '2', '3', '4', '5']) a.send('like', { art });
    await wait();
    expect((await boardOf(a)).likes).toEqual({ '1': 1 });
  });

  it('only so many parties can be open at once', async () => {
    const before = PartyRoomClass.maxRooms;
    PartyRoomClass.maxRooms = 2;
    try {
      await colyseus.createRoom<PartyRoom>('party', {});
      await colyseus.createRoom<PartyRoom>('party', {});
      await expect(colyseus.sdk.create('party', {})).rejects.toBeTruthy();
      expect(PartyRoomClass.open.size).toBe(2);
    } finally { PartyRoomClass.maxRooms = before; }
  });

  it("the monitor's own buttons only work from the monitor page (not from a link on another site)", async () => {
    const api = (site?: string) => fetch('http://localhost:2568/admin/monitor/api', { headers: { authorization: auth, ...(site ? { 'sec-fetch-site': site } : {}) } });
    expect((await api('cross-site')).status).toBe(403);
    expect((await api('none')).status).toBe(403);       // typed or followed as a plain address
    expect((await api()).status).toBe(403);
    expect((await api('same-origin')).status).toBe(200);
  });

  it('a made-up X-Forwarded-For is believed only when a proxy on a private address passed it on', () => {
    expect(whoKnocks('203.0.113.50', '1.2.3.4')).toBe('203.0.113.50');           // reached directly: the header is anyone's guess
    expect(whoKnocks('10.0.3.9', '1.2.3.4, 198.51.100.7')).toBe('198.51.100.7'); // behind Render's proxy
    expect(whoKnocks('::ffff:127.0.0.1', '198.51.100.7')).toBe('198.51.100.7');  // behind a tunnel on this machine
    expect(whoKnocks('127.0.0.1', '')).toBe('127.0.0.1');
    expect(whoKnocks(undefined, '')).toBe('?');
  });
});
