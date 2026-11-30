import { Room, type Client } from '@colyseus/core';
import {
  CHAT_EVERY, DISMISS_DELAY, IDLE_KICK, LEAVE_CODE, isOwnerKey, type LeaveReason, ACT_EVERY, isAct, spawnSpot, Board, CLINK, Clinks, TOGETHER, hasCompany, isNear, DOZE_AFTER, ENERGY, FIREWORK_COOLDOWN, GALLERY, LIKE_EVERY, MAX_ROOMS, nearStage, sanitizeHours, MAX_PLAYERS, MAX_SPEED, MOOD_ENERGY, batteryOf, chargeRate, finite, isEmote, isMood, isTheme, mapFor,
  moveWithCollision, nearbyIds, nearestWalkable, stepEnergy, type WorldMap, parseLook, sanitizeChat, sanitizeName, sanitizeTitle, validateVoice,
} from '@party/shared';
import { saveLike, saveNote, sharedBoard, voterOf } from './boards';
import { PartyState, Player } from './schema';
import { stats } from './stats';

/** The keys a heart can be on: the gallery's paintings (the same ids the client sends). */
const PAINTINGS = new Set(GALLERY.items.map(it => String(it.i)));

export interface PartyMetadata { title: string; theme: string; private: boolean }

interface Track {
  at: number; voiceAt: number; chatAt: number;
  /** Exact energy; the synced field is whole numbers. */
  energy: number;
  /** Seconds since the player last did anything. */
  idle: number;
  /** When they last did a little act (dive, squirt, TV). */
  actAt?: number;
  /** When they last pressed a heart. */
  likeAt?: number;
  /** Only the first answer to "how was your day" sets your arrival energy. */
  moodSet: boolean;
}

/**
 * A party in one of the places (gallery, home, pool). The server is the referee: it keeps everyone's
 * position honest and decides who is close enough to receive each chat line,
 * emote or voice note. Voice notes are relayed and never stored.
 */
export class PartyRoom extends Room<{ state: PartyState; metadata: PartyMetadata }> {
  /** Every open party on this server, so the manager page can close one or walk someone out. */
  static readonly open = new Map<string, PartyRoom>();
  /** How many can be open at once (tests lower it). */
  static maxRooms = MAX_ROOMS;
  maxClients = MAX_PLAYERS;
  patchRate = 50;
  maxMessagesPerSecond = 40;
  state = new PartyState();

  private tracks = new Map<string, Track>();
  private map: WorldMap = mapFor('gallery');
  private guestNo = 0;
  private lastFirework = 0;
  private saidBye = new Set<string>();
  private clinks = new Clinks();
  /** 📝 this party's guest book: the theme's shared one, or its own when friends-only */
  private notes = new Board();
  /** ❤️ hearts on paintings: always the theme's shared, saved ones */
  private hearts = new Board();
  private voters = new Map<string, string>();
  /** Proof of being the host; whoever made the room holds it on their device. Never sent out. */
  private ownerKey = '';
  private ownerOf = new Map<string, boolean>();
  /** People already on their way out (so nobody is dismissed twice). */
  private leaving = new Set<string>();
  private closing = false;

  messages = {
    move: (client: Client, m: unknown) => this.onMove(client, m),
    chat: (client: Client, m: unknown) => {
      const text = sanitizeChat((m as { text?: unknown } | null)?.text);
      const track = this.tracks.get(client.sessionId);
      if (!text || !track) return;
      const now = Date.now();
      if (now - track.chatAt < CHAT_EVERY * 1000) return; // no chat flooding
      track.chatAt = now;
      this.active(client.sessionId);
      this.toNearby(client, 'chat', { from: client.sessionId, text, ts: Date.now() });
    },
    emote: (client: Client, m: unknown) => {
      const kind = (m as { kind?: unknown } | null)?.kind;
      if (!isEmote(kind)) return;
      this.active(client.sessionId);
      this.toNearby(client, 'emote', { from: client.sessionId, kind });
      if (kind === 'cheers') this.clink(client);
    },
    /** ⏰ change (or hide, with '') the work hours over your head */
    hours: (client: Client, m: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      p.hours = sanitizeHours((m as { hours?: unknown } | null)?.hours);
    },
    /** 🎆 from the DJ booth: a volley for the whole party (one every few seconds per room). */
    firework: (client: Client) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || !nearStage(this.map, { x: p.x, z: p.z })) return;
      const now = Date.now();
      if (now - this.lastFirework < FIREWORK_COOLDOWN * 1000) return;
      this.lastFirework = now;
      this.active(client.sessionId);
      this.broadcast('firework', { from: client.sessionId, seed: Math.floor(Math.random() * 2 ** 31) });
    },
    /** 🚪 going home: everyone sees the lift come for you (once; the client leaves when the doors shut) */
    bye: (client: Client) => {
      if (!this.state.players.has(client.sessionId) || this.saidBye.has(client.sessionId)) return;
      this.saidBye.add(client.sessionId);
      this.standUp(client.sessionId);
      this.broadcast('bye', { from: client.sessionId });
    },
    /** a dive, a squirt of the water pistol, the next TV channel: everyone sees it */
    act: (client: Client, m: unknown) => {
      const kind = (m as { kind?: unknown } | null)?.kind, t = this.tracks.get(client.sessionId);
      if (!t || !isAct(kind)) return;
      const now = Date.now();
      if (now - (t.actAt ?? 0) < ACT_EVERY * 1000) return;
      t.actAt = now;
      this.active(client.sessionId);
      this.broadcast('act', { from: client.sessionId, kind });
    },
    /** 🍹 change what you're wearing or holding while at the party (a new drink from the bar) */
    look: (client: Client, m: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      const look = parseLook((m as { look?: unknown } | null)?.look);
      p.kind = look.kind; p.color = look.color; p.hat = look.hat; p.hand = look.hand; p.outfit = look.outfit;
      this.active(client.sessionId);
    },
    /** 💤 looking away (phone locked, another tab) or back */
    away: (client: Client, m: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) p.away = (m as { on?: unknown } | null)?.on === true;
    },
    /** 👑 host only: rename the party */
    rename: (client: Client, m: unknown) => {
      if (!this.isHost(client)) return;
      const title = sanitizeTitle((m as { title?: unknown } | null)?.title);
      this.state.title = title;
      void this.setMetadata({ ...this.metadata, title });
    },
    /** 👑 host only: ask someone to leave */
    kick: (client: Client, m: unknown) => {
      const id = (m as { id?: unknown } | null)?.id;
      if (!this.isHost(client) || typeof id !== 'string' || id === client.sessionId) return;
      this.dismiss(id, 'kicked');
    },
    /** 👑 host only: close the party for everyone */
    closeRoom: (client: Client) => { if (this.isHost(client)) this.closeAll(); },
    /** what earlier guests left (asked for once the client is ready to show it) */
    board: (client: Client) => { client.send('board', { notes: this.notes.snapshot().notes, likes: this.hearts.snapshot().likes }); },
    /** 📝 a line in the guest book, for everyone here and whoever comes next */
    note: (client: Client, m: unknown) => {
      const p = this.state.players.get(client.sessionId);
      const n = p && this.notes.note(client.sessionId, p.name, (m as { text?: unknown } | null)?.text, Date.now());
      if (!n) return;
      this.active(client.sessionId);
      if (this.state.isPrivate) { this.broadcast('note', n); return; }
      // the wall is shared: every public party of this theme sees it now, and it is kept
      for (const r of this.sameWall(false)) r.broadcast('note', n);
      void saveNote(this.state.theme, n);
    },
    /** ❤️ on a painting (again to take it back) */
    like: (client: Client, m: unknown) => {
      const t = this.tracks.get(client.sessionId);
      if (!t || !this.state.players.has(client.sessionId)) return;
      const art = (m as { art?: unknown } | null)?.art;
      // only a painting that hangs here can be hearted: a made-up key would be kept (and saved) forever
      if (typeof art !== 'string' || !PAINTINGS.has(art)) return;
      const now = Date.now();
      if (now - (t.likeAt ?? 0) < LIKE_EVERY * 1000) return;
      t.likeAt = now;
      const voter = this.voters.get(client.sessionId) ?? 's' + client.sessionId;
      const r = this.hearts.toggleLike(voter, art);
      if (!r) return;
      for (const room of this.sameWall(true)) room.broadcast('likes', { art, n: r.n });
      void saveLike(this.state.theme, art, voter, r.on);
    },
    sit: (client: Client, m: unknown) => this.onSit(client, (m as { seat?: unknown } | null)?.seat),
    stand: (client: Client) => { this.standUp(client.sessionId); this.active(client.sessionId); },
    mood: (client: Client, m: unknown) => {
      const mood = (m as { mood?: unknown } | null)?.mood;
      const p = this.state.players.get(client.sessionId), t = this.tracks.get(client.sessionId);
      if (!p || !t || !isMood(mood)) return;
      p.mood = mood;
      if (!t.moodSet) {
        t.moodSet = true;
        t.energy = MOOD_ENERGY[mood];
        p.energy = Math.floor(t.energy); p.battery = batteryOf(t.energy);
      }
      this.active(client.sessionId);
    },
    voice: (client: Client, m: unknown) => {
      const note = validateVoice(m);
      const track = this.tracks.get(client.sessionId);
      if (!note || !track) return;
      const now = Date.now();
      if (now - track.voiceAt < 1500) return; // no voice-note spam
      track.voiceAt = now;
      this.toNearby(client, 'voice', { from: client.sessionId, ...note }, true);
    },
  };

  async onCreate(options: Record<string, unknown> = {}) {
    if (PartyRoom.open.size >= PartyRoom.maxRooms) throw new Error('지금은 열린 파티가 너무 많아요. 열려 있는 파티에 들어가 보세요.');
    PartyRoom.open.set(this.roomId, this); // counted from the first moment, so a burst of new parties can't slip past
    try {
      const isPrivate = options.private === true;
      const title = sanitizeTitle(options.title);
      const theme = isTheme(options.theme) ? options.theme : 'gallery';
      this.map = mapFor(theme);
      this.hearts = await sharedBoard(theme);
      this.notes = isPrivate ? new Board() : this.hearts;
      this.state.title = title;
      this.state.theme = theme;
      this.state.isPrivate = isPrivate;
      if (isOwnerKey(options.ownerKey)) this.ownerKey = options.ownerKey;
      this.clock.setInterval(() => this.advance(0.5), 500);
      await this.setMatchmaking({
        metadata: { title, theme, private: isPrivate },
        private: isPrivate,
      });
    } catch (e) {
      PartyRoom.open.delete(this.roomId); // a party that never opened doesn't take a place
      throw e;
    }
  }

  onJoin(client: Client, options: Record<string, unknown> = {}) {
    const look = parseLook(options.look);
    const name = sanitizeName(options.name) ?? `손님${++this.guestNo}`;
    // Step out of the lift near the entrance, but not on top of anyone already standing there.
    const spot = spawnSpot(this.map, this.state.players.values());
    this.state.players.set(client.sessionId, new Player({
      name, kind: look.kind, color: look.color, hat: look.hat, hand: look.hand, outfit: look.outfit,
      x: spot.x, z: spot.z, dir: 0, moving: false,
      energy: ENERGY.start, battery: batteryOf(ENERGY.start), seat: -1, dozing: false, mood: '', hours: sanitizeHours(options.hours), away: false,
    }));
    this.voters.set(client.sessionId, voterOf(options.visitor, client.sessionId));
    this.tracks.set(client.sessionId, { at: Date.now(), voiceAt: 0, chatAt: 0, energy: ENERGY.start, idle: 0, moodSet: false });
    // the one who made the room is its host, also when they come back to it
    if (this.ownerKey && options.ownerKey === this.ownerKey) { this.ownerOf.set(client.sessionId, true); this.state.owner = client.sessionId; }
    stats.join({ id: client.sessionId, name, roomId: this.roomId, roomTitle: this.state.title, isPrivate: this.state.isPrivate, tz: options.tz });
  }

  onLeave(client: Client) {
    this.state.players.delete(client.sessionId);
    this.tracks.delete(client.sessionId);
    this.voters.delete(client.sessionId);
    this.leaving.delete(client.sessionId);
    this.ownerOf.delete(client.sessionId);
    this.clinks.forget(client.sessionId);
    if (this.state.owner === client.sessionId) this.state.owner = '';
    stats.leave(client.sessionId);
  }

  onDispose() { PartyRoom.open.delete(this.roomId); }

  /** The open parties showing the same shared wall (this theme; friends-only ones too when asked, for hearts). */
  private sameWall(withPrivate: boolean): PartyRoom[] {
    return [...PartyRoom.open.values()].filter(r => r.state.theme === this.state.theme && (withPrivate || !r.state.isPrivate));
  }

  private isHost(client: Client) { return !this.closing && this.ownerOf.get(client.sessionId) === true; }

  /**
   * Walk someone out: everyone (them included) sees their lift come, then the connection
   * closes with a code that tells them why (too long without doing anything, or asked to leave).
   */
  dismiss(id: string, reason: LeaveReason) {
    const client = this.clients.find(c => c.sessionId === id);
    if (!client || this.leaving.has(id)) return false;
    this.leaving.add(id);
    this.saidBye.add(id);
    this.standUp(id);
    client.send('dismissed', { reason });
    this.broadcast('bye', { from: id });
    this.clock.setTimeout(() => client.leave(LEAVE_CODE[reason]), DISMISS_DELAY);
    return true;
  }

  /** Close the party: nobody new gets in, everyone is told, and the room goes away. */
  closeAll() {
    if (this.closing) return;
    this.closing = true;
    void this.lock();
    this.broadcast('dismissed', { reason: 'closed' });
    this.clock.setTimeout(() => { for (const c of [...this.clients]) c.leave(LEAVE_CODE.closed); }, DISMISS_DELAY);
  }

  /** For the manager page: who is here. */
  roster() {
    return [...this.state.players.entries()].map(([id, p]) => ({ id, name: p.name, away: p.away, host: this.state.owner === id }));
  }

  private onMove(client: Client, m: unknown) {
    const p = this.state.players.get(client.sessionId);
    const track = this.tracks.get(client.sessionId);
    if (!p || !track || !m || typeof m !== 'object') return;
    const { x, z, dir, moving } = m as Record<string, unknown>;
    if (!finite(x) || !finite(z)) return;

    // walking off a seat: stand up first, then take the step from the floor in front of it
    if (p.seat >= 0) this.standUp(client.sessionId);

    const now = Date.now();
    const dt = Math.min(1, Math.max(0.05, (now - track.at) / 1000));
    track.at = now;
    const dist = Math.hypot(x - p.x, z - p.z);
    if (dist > MAX_SPEED * dt * 1.5 + 0.4) {
      client.send('snap', { x: p.x, z: p.z });
      return;
    }
    const pos = moveWithCollision({ x: p.x, z: p.z }, { x, z }, this.map);
    p.x = pos.x;
    p.z = pos.z;
    if (finite(dir)) p.dir = dir;
    p.moving = moving === true;
    if (p.moving || dist > 0.01) this.active(client.sessionId);
    if (Math.abs(pos.x - x) > 0.3 || Math.abs(pos.z - z) > 0.3) client.send('snap', { x: pos.x, z: pos.z });
  }

  /** Sit on a seat you're standing next to, if nobody else is on it. */
  private onSit(client: Client, seatId: unknown) {
    const p = this.state.players.get(client.sessionId);
    const seat = this.map.seats.find(s => s.id === seatId);
    if (!p || !seat || p.seat === seat.id) return;
    const close = Math.min(Math.hypot(seat.stand.x - p.x, seat.stand.z - p.z), Math.hypot(seat.x - p.x, seat.z - p.z));
    if (close > 1.8) return;
    for (const [id, other] of this.state.players) if (id !== client.sessionId && other.seat === seat.id) return;
    p.seat = seat.id;
    p.x = seat.x; p.z = seat.z; p.dir = seat.dir; p.moving = false;
    this.active(client.sessionId);
  }

  private standUp(id: string) {
    const p = this.state.players.get(id);
    if (!p || p.seat < 0) return;
    const seat = this.map.seats.find(s => s.id === p.seat);
    p.seat = -1;
    if (seat) { p.x = seat.stand.x; p.z = seat.stand.z; }
  }

  /** The player did something: they're awake. */
  private active(id: string) {
    const t = this.tracks.get(id);
    if (t) t.idle = 0;
    const p = this.state.players.get(id);
    if (p) p.dozing = false;
  }

  /**
   * Time passes at the party: everyone recharges (faster sitting or lying
   * down), and anyone who has done nothing for a while nods off. Runs twice a
   * second; tests call it directly to fast-forward.
   */
  advance(dt: number) {
    for (const [id, p] of this.state.players) {
      const t = this.tracks.get(id);
      if (!t) continue;
      t.idle += dt;
      if (t.idle >= IDLE_KICK) { this.dismiss(id, 'idle'); continue; } // a tab left open: walk them out
      const dozing = t.idle >= DOZE_AFTER;
      if (p.dozing !== dozing) p.dozing = dozing;
      const seat = p.seat >= 0 ? this.map.seats.find(s => s.id === p.seat) : undefined;
      const pose = seat ? seat.pose : p.moving ? 'walk' : 'stand';
      const company = hasCompany(p, this.state.players.values()) ? TOGETHER.boost : 1; // sitting together charges faster
      t.energy = stepEnergy(t.energy, chargeRate(pose, dozing) * company, dt);
      const whole = Math.floor(t.energy);
      if (p.energy !== whole) p.energy = whole;
      const battery = batteryOf(t.energy);
      if (p.battery !== battery) p.battery = battery;
    }
  }

  /** 짠! Someone near also raised a glass just now: both get a little charge, and the people around see it. */
  private clink(client: Client) {
    const me = this.state.players.get(client.sessionId);
    if (!me) return;
    const partners = this.clinks.cheer(client.sessionId, Date.now() / 1000, other => {
      const o = this.state.players.get(other);
      return !!o && isNear(me, o);
    });
    for (const id of partners) {
      for (const who of [client.sessionId, id]) {
        const t = this.tracks.get(who), p = this.state.players.get(who);
        if (!t || !p) continue;
        t.energy = stepEnergy(t.energy, CLINK.bonus, 1);
        p.energy = Math.floor(t.energy); p.battery = batteryOf(t.energy);
      }
      this.toNearby(client, 'clink', { a: client.sessionId, b: id });
    }
  }

  /** Send to everyone near the sender (sender included, so their own bubble is confirmed). */
  private toNearby(client: Client, type: string, payload: unknown, skipSelf = false) {
    const me = this.state.players.get(client.sessionId);
    if (!me) return;
    const all = [...this.state.players.entries()].map(([id, p]) => ({ id, x: p.x, z: p.z }));
    const ids = new Set(nearbyIds({ id: client.sessionId, x: me.x, z: me.z }, all));
    if (skipSelf) ids.delete(client.sessionId);
    for (const c of this.clients) if (ids.has(c.sessionId)) c.send(type, payload);
  }
}
