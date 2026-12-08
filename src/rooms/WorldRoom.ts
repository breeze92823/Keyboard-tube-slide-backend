import { createHash } from "node:crypto";
import { Room, Client, CloseCode } from "colyseus";
import { WorldState, PlayerState } from "./schema/WorldState.js";
import { GUEST_DOC_PREFIX, GUEST_ID_PREFIX, GUEST_KEY_PATTERN, LEADERBOARD_EVERY_MS, NAME_MAX, OFFLINE_MAX_S, OFFLINE_MIN_S, PFP_MAX_LEN, RECONNECT_SECONDS, ROOM_MAX_CLIENTS } from "../constants.js";
import { getPlayers, type PlayerDoc } from "../db.js";
import { sanitizeProgress } from "../sanitize.js";
import { claimDaily, dailyFields, dailyView, readDaily, rollDaily, skipDaily, type DailyState } from "../daily.js";
import { offlineOwed } from "../offline.js";
import { applyAvatar, applyEmote, applyLoadout, applyPose } from "../presence.js";
import { trustClientIds, verifyAdReward, verifyToken } from "../bloxity.js";
import { flushReports, joinPlayer, leavePlayer, notePlayer } from "../reporting.js";
import { liveKnobs } from "../events.js";
import { ranksOf, topBoards } from "../leaderboard.js";

type Identity = { userId?: string; username?: string; token?: string; pfp?: string; guestKey?: string };

function sanitizeName(raw: unknown): string {
  return typeof raw === "string" ? raw.slice(0, NAME_MAX) : "";
}

// A guest's save is filed under a hash of the secret key their browser keeps ("" = no usable key:
// nothing is saved). The prefix keeps it apart from every account id.
export const guestDocId = (key: unknown): string =>
  typeof key === "string" && GUEST_KEY_PATTERN.test(key) ? GUEST_DOC_PREFIX + createHash("sha256").update(key).digest("hex") : "";
const isGuestDoc = (id: string) => id.startsWith(GUEST_DOC_PREFIX);

// Whether a stored doc holds saved progress. The Daily Reward and lastSeen writes can create a doc
// before the first saveProgress; that one is still a new player.
const hasSave = (doc: PlayerDoc | null) => Object.keys(sanitizeProgress(doc) ?? {}).some((k) => k !== "lastSeen");

function sanitizePfp(raw: unknown): string {
  return typeof raw === "string" && raw.length <= PFP_MAX_LEN && /^https?:\/\//i.test(raw) ? raw : "";
}

/**
 * Room every client joins via `client.joinOrCreate("world", { userId, username })`. Loads and
 * saves every player's progress, guests included (MongoDB, see db.ts) -- the client keeps no save of
 * its own, so this is the only place progress lives. The game is client-authoritative: no gameplay
 * rules live here, saves are only bounded (sanitize.ts). Full rooms spill into a fresh one
 * automatically (maxClients).
 */
export class WorldRoom extends Room<{ state: WorldState }> {
  state = new WorldState();
  maxClients = ROOM_MAX_CLIENTS;

  // sessionId -> the id of its save: the Bloxity id, or a guest's `guest:` doc id. Deliberately NOT
  // part of WorldState: it only gates this room's own Mongo reads/writes.
  userIds = new Map<string, string>();

  // sessionIds that already got a progress/noProgress answer for their current identity.
  private identified = new Set<string>();
  // sessionIds whose current identity's save has been read: only these may write. A save sent
  // before the load answered would overwrite the stored progress with a fresh player's defaults.
  private loaded = new Set<string>();
  // sessionId -> Daily Reward state (daily.ts), read with the save. Without a database it lives here
  // only (like the rest of the progress, it lasts the session).
  private dailies = new Map<string, DailyState>();
  // sessionId -> the token last checked and a counter, so a slow check never overrides a newer one.
  private tokens = new Map<string, string>();
  private checks = new Map<string, number>();
  // sessionId -> Boxity guest ids this browser played as before signing in (verified).
  private carried = new Map<string, string[]>();
  // sessionId -> the guest save of this browser, which a new account takes over.
  private guestDocs = new Map<string, string>();
  // sessionId -> offline seconds offered on join and not claimed yet (offline.ts).
  private offline = new Map<string, number>();
  private knobsSent = "";

  messages = {
    // Debounced push of the client's whole progress. Upserts, so a first save creates the document.
    saveProgress: async (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      const patch = sanitizeProgress(msg);
      if (!p || !patch || !this.loaded.has(client.sessionId)) return;

      const userId = this.userIds.get(client.sessionId);
      if (!userId) return;
      const players = getPlayers();
      const guest = isGuestDoc(userId);
      if (!guest) notePlayer(userId, { ...patch }); // Boxity only hears about accounts
      if (!players) return; // Mongo unset/unreachable -- degrade silently
      // The personal best and the worlds opened only ever go up ($max), so a stale or replayed
      // save can't lower them.
      // lastSeen is the server's own clock (offline rewards), never the client's.
      const { bestDistance, worldsUnlocked, lastSeen: _clientClock, ...rest } = patch;
      const max = { ...(bestDistance !== undefined && { bestDistance }), ...(worldsUnlocked !== undefined && { worldsUnlocked }) };
      try {
        await players.updateOne(
          { _id: userId },
          {
            // Display name comes from this connection's own PlayerState, not `msg`.
            $set: { ...rest, ...(guest && { guest }), username: p.username || "Player", lastSeen: Date.now(), updatedAt: new Date() },
            ...(Object.keys(max).length > 0 && { $max: max }),
            $setOnInsert: { version: 1 },
          },
          { upsert: true },
        );
      } catch (err) {
        console.warn("[WorldRoom] saveProgress failed", err);
      }
    },
    // Claims Daily Reward day `msg.day` (0-based). The server decides: answers `dailyResult`
    // { ok, day, ...state }; the client only grants the reward on ok.
    claimDaily: async (client: Client, msg: { day?: unknown }) => {
      const s = this.dailies.get(client.sessionId);
      const day = msg?.day;
      if (!s || !this.loaded.has(client.sessionId)) return client.send("dailyResult", { ok: false, day, reason: "loading" });
      if (rollDaily(s)) void this.saveDaily(client.sessionId, s); // midnight passed while online
      if (!claimDaily(s, day)) return client.send("dailyResult", { ok: false, day, reason: "locked", ...dailyView(s) });
      if (!(await this.saveDaily(client.sessionId, s))) {
        s.claimed = s.claimed.filter((i) => i !== day); // not stored: not claimed
        return client.send("dailyResult", { ok: false, day, reason: "save", ...dailyView(s) });
      }
      client.send("dailyResult", { ok: true, day, ...dailyView(s) });
    },
    // The client's countdown reached the next UTC day: unlock it (server clock) and answer `daily`.
    dailyRefresh: (client: Client) => {
      const s = this.dailies.get(client.sessionId);
      if (!s || !this.loaded.has(client.sessionId)) return;
      if (rollDaily(s)) void this.saveDaily(client.sessionId, s);
      client.send("daily", dailyView(s));
    },
    // "Claim All": the client has paid Wins for it, so every remaining day unlocks and is claimed
    // at once. Answers `dailySkipResult` { ok, days (newly claimed indexes), ...state }; the client
    // grants those days' rewards on ok (and refunds the Wins otherwise).
    dailySkip: async (client: Client) => {
      const s = this.dailies.get(client.sessionId);
      if (!s || !this.loaded.has(client.sessionId)) return client.send("dailySkipResult", { ok: false, days: [], reason: "loading" });
      const before = { day: s.day, claimed: [...s.claimed] };
      const days = skipDaily(s);
      if (!days.length) return client.send("dailySkipResult", { ok: false, days, reason: "none", ...dailyView(s) });
      if (!(await this.saveDaily(client.sessionId, s))) {
        Object.assign(s, before);
        return client.send("dailySkipResult", { ok: false, days: [], reason: "save", ...dailyView(s) });
      }
      client.send("dailySkipResult", { ok: true, days, ...dailyView(s) });
    },
    // Offline rewards: the time away offered on join (`offline`). Answers `offlineResult`
    // { ok, seconds, reason?: "loading" | "none" | "save" } (ok only once stored as claimed);
    // the client grants the reward only on ok, so it can never be claimed twice.
    claimOffline: async (client: Client) => {
      if (!this.loaded.has(client.sessionId)) return client.send("offlineResult", { ok: false, seconds: 0, reason: "loading" });
      const seconds = this.offline.get(client.sessionId) ?? 0;
      if (!seconds) return client.send("offlineResult", { ok: false, seconds: 0, reason: "none" });
      this.offline.delete(client.sessionId);
      if (!(await this.saveOffline(client.sessionId, 0))) {
        this.offline.set(client.sessionId, seconds);
        return client.send("offlineResult", { ok: false, seconds: 0, reason: "save" });
      }
      client.send("offlineResult", { ok: true, seconds });
    },
    // Presence (presence.ts): the sender's pose ~10x/s, its equipped gear and its Bloxity look,
    // relayed through the roster so everyone draws them in the world (client src/remotePlayers.js).
    pose: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyPose(p, msg);
    },
    loadout: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyLoadout(p, msg);
    },
    setAvatar: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyAvatar(p, msg);
    },
    emote: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyEmote(p, msg);
    },
    // A rewarded ad: the client grants its reward only once Boxity confirms the token here.
    adReward: async (client: Client, msg: { rewardToken?: unknown }) => {
      const token = msg?.rewardToken;
      if (typeof token !== "string" || !token || token.length > 4096) return client.send("adResult", { ok: false });
      const { valid } = await verifyAdReward(token);
      client.send("adResult", { ok: valid });
    },
    // Re-states identity after a login/logout that happens AFTER join (a guest who signs in
    // mid-session). The server answers with progress/noProgress for the new identity.
    identify: (client: Client, msg: Identity) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      // A verified player's name is Boxity's, not the client's.
      if (typeof msg?.username === "string" && !p.boxId) p.username = sanitizeName(msg.username);
      if (typeof msg?.pfp === "string") p.pfp = sanitizePfp(msg.pfp);
      if (typeof msg?.userId === "string" || typeof msg?.token === "string") void this.identifyPlayer(client, p, msg);
    },
  };

  // Leaderboards (leaderboard.ts): everyone gets the top lists + their own ranks every
  // LEADERBOARD_EVERY_MS, and once right after their save loads.
  onCreate() {
    this.clock.setInterval(() => {
      for (const c of this.clients) void this.sendLeaderboard(c);
    }, LEADERBOARD_EVERY_MS);
    // Boxity event values, whenever they change.
    this.clock.setInterval(() => {
      const { version, knobs } = liveKnobs();
      if (version === this.knobsSent) return;
      this.knobsSent = version;
      this.broadcast("knobs", knobs);
    }, 5000);
  }

  async onDispose() {
    await flushReports();
  }

  // `leaderboard` { boards: { slide|totalWins|rebirths|playtime: [{ name, value }] }, ranks: { stat: n | null } }.
  private async sendLeaderboard(client: Client) {
    const id = this.userIds.get(client.sessionId) ?? "";
    const userId = isGuestDoc(id) ? "" : id; // guests are not ranked
    const [boards, ranks] = await Promise.all([topBoards(), ranksOf(userId)]);
    if (!this.state.players.has(client.sessionId)) return;
    try {
      client.send("leaderboard", { boards, ranks });
    } catch {
      // Gone meanwhile.
    }
  }

  onJoin(client: Client, options?: Identity & { pfp?: string; pose?: unknown; loadout?: unknown; avatar?: string; emote?: string }) {
    const p = new PlayerState();
    p.username = sanitizeName(options?.username);
    p.pfp = sanitizePfp(options?.pfp);
    // Presence from the join options, so the others draw the newcomer right away.
    applyPose(p, options?.pose);
    applyLoadout(p, options?.loadout);
    applyAvatar(p, options);
    applyEmote(p, options);
    this.state.players.set(client.sessionId, p);
    if (liveKnobs().version) client.send("knobs", liveKnobs().knobs);
    void this.identifyPlayer(client, p, options);
  }

  // Who this is: only what Boxity says about their token. No token, or a refused one, is a guest
  // (saved under their browser's guest key). If Boxity can't be asked, saving stays off. A client-sent userId counts only
  // on a developer's machine (trustClientIds).
  private async identifyPlayer(client: Client, p: PlayerState, msg?: Identity) {
    const sessionId = client.sessionId;
    const token = typeof msg?.token === "string" && msg.token.length <= 4096 ? msg.token : "";
    const check = (this.checks.get(sessionId) ?? 0) + 1;
    this.checks.set(sessionId, check);
    this.guestDocs.set(sessionId, guestDocId(msg?.guestKey));

    if (!token) {
      this.tokens.delete(sessionId);
      this.carried.delete(sessionId);
      p.boxId = "";
      const claimed = typeof msg?.userId === "string" ? msg.userId : "";
      return this.setUserId(client, p, trustClientIds() ? claimed : "");
    }
    if (this.tokens.get(sessionId) === token && this.identified.has(sessionId)) return;

    const result = await verifyToken(token);
    if (this.state.players.get(sessionId) !== p || this.checks.get(sessionId) !== check) return;
    if (result.ok === false) {
      p.boxId = "";
      if (result.reason === "refused") return this.setUserId(client, p, "");
      this.loaded.delete(sessionId);
      client.send("serverError", {});
      return;
    }
    const { user } = result;
    this.tokens.set(sessionId, token);
    this.carried.set(sessionId, result.carriedFrom);
    p.boxId = user._id;
    p.username = sanitizeName(user.displayName || user.username) || p.username;
    if (sanitizePfp(user.pfp)) p.pfp = sanitizePfp(user.pfp);
    this.setUserId(client, p, user._id);
  }

  // A new account takes over the progress its browser made as a guest, once.
  private async carryGuest(sessionId: string, userId: string): Promise<PlayerDoc | null> {
    const players = getPlayers();
    if (!players) return null;
    for (const guestId of [...(this.carried.get(sessionId) ?? []), this.guestDocs.get(sessionId) ?? ""].filter(Boolean)) {
      const guest = await players.findOne({ _id: guestId });
      if (!guest || guest.carriedTo) continue;
      const { _id, carriedTo, guest: _isGuest, ...rest } = guest;
      await players.updateOne({ _id: guestId }, { $set: { carriedTo: userId } });
      const doc = { ...rest, _id: userId, updatedAt: new Date() };
      const { version, ...fields } = rest;
      await players.updateOne({ _id: userId }, { $set: { ...fields, updatedAt: doc.updatedAt }, $setOnInsert: { version: 1 } }, { upsert: true });
      return doc;
    }
    return null;
  }

  // A deliberate `room.leave()` closes with CONSENTED -- drop the player at once. Anything
  // else (WiFi blip, backgrounded tab) gets RECONNECT_SECONDS to reconnect with the same session.
  async onLeave(client: Client, code?: number) {
    if (code === CloseCode.CONSENTED) {
      void this.stampLastSeen(client.sessionId);
      this.forgetSession(client.sessionId);
      return;
    }
    try {
      await this.allowReconnection(client, RECONNECT_SECONDS);
    } catch {
      void this.stampLastSeen(client.sessionId);
      this.forgetSession(client.sessionId);
    }
  }

  // Server-clock "last seen" for a player who has really gone. Call before forgetSession.
  private async stampLastSeen(sessionId: string) {
    const userId = this.userIds.get(sessionId);
    const players = getPlayers();
    if (!userId || !players) return;
    try {
      await players.updateOne({ _id: userId }, { $set: { lastSeen: Date.now() } });
    } catch (err) {
      console.warn("[WorldRoom] stampLastSeen failed", err);
    }
  }

  // Drops a session's per-connection bookkeeping.
  private forgetSession(sessionId: string) {
    leavePlayer(this.userIds.get(sessionId) ?? "");
    this.tokens.delete(sessionId);
    this.checks.delete(sessionId);
    this.carried.delete(sessionId);
    this.guestDocs.delete(sessionId);
    this.state.players.delete(sessionId);
    this.userIds.delete(sessionId);
    this.identified.delete(sessionId);
    this.loaded.delete(sessionId);
    this.dailies.delete(sessionId);
    this.offline.delete(sessionId);
  }

  // Stores what is still owed for time away and stamps lastSeen (server clock). True when stored.
  private async saveOffline(sessionId: string, pending: number): Promise<boolean> {
    const userId = this.userIds.get(sessionId);
    const players = getPlayers();
    if (!userId || !players) return false;
    try {
      await players.updateOne({ _id: userId }, { $set: { offlinePending: pending, lastSeen: Date.now() } });
      return true;
    } catch (err) {
      console.warn("[WorldRoom] saveOffline failed", err);
      return false;
    }
  }

  // Stores a session's Daily Reward state. True when stored, or when there is nowhere to store it
  // (no database, or no guest key: it lives in `dailies` for the session).
  private async saveDaily(sessionId: string, s: DailyState): Promise<boolean> {
    const userId = this.userIds.get(sessionId);
    const players = getPlayers();
    if (!userId || !players) return true;
    try {
      await players.updateOne(
        { _id: userId },
        { $set: { ...dailyFields(s), ...(isGuestDoc(userId) && { guest: true }), updatedAt: new Date() }, $setOnInsert: { version: 1 } },
        { upsert: true },
      );
      return true;
    } catch (err) {
      console.warn("[WorldRoom] saveDaily failed", err);
      return false;
    }
  }

  // Switches a session to the account identifyPlayer settled on ("" = guest, saved under the guest
  // key; the client's own `guest-` ids are never an account). Answers with progress / noProgress / serverError.
  private setUserId(client: Client, p: PlayerState, raw: string) {
    let userId = raw.slice(0, 128);
    // A client-made `guest-...` id (or a forged guest doc id) is not an account.
    if (userId.startsWith(GUEST_ID_PREFIX) || isGuestDoc(userId)) userId = "";
    userId ||= this.guestDocs.get(client.sessionId) ?? "";
    const prev = this.userIds.get(client.sessionId) || "";
    // No change (e.g. a username-only identify) -- but the very first call must still answer.
    if (userId === prev && this.identified.has(client.sessionId)) return;
    this.identified.add(client.sessionId);
    this.loaded.delete(client.sessionId); // no writes until the new identity's save is read
    p.signedIn = !!userId && !isGuestDoc(userId);

    if (userId) {
      // Evict any OTHER live session already claiming this account, so one account never has
      // two racing Mongo writers (a crashed tab lingers up to RECONNECT_SECONDS via
      // allowReconnection in onLeave).
      for (const [sid, uid] of this.userIds) {
        if (sid === client.sessionId || uid !== userId) continue;
        this.forgetSession(sid);
        const stale = this.clients.find((c) => c.sessionId === sid);
        if (stale) {
          try {
            stale.leave(CloseCode.CONSENTED);
          } catch {
            // Already gone -- nothing to clean up.
          }
        }
      }
      this.userIds.set(client.sessionId, userId);
    } else {
      // No identity: stop persisting for this connection. (The client flushes a final
      // saveProgress under the OLD id before sending `identify`.)
      this.userIds.delete(client.sessionId);
    }

    void this.loadProgress(client, userId, p);
  }

  // Sends the saved doc to just this client so it can hydrate its state ("progress"), or
  // "noProgress" when there is nothing to load (new player or Mongo unset). A failed read
  // sends "serverError" and keeps saving off, so a save that could not be read is never overwritten.
  private async loadProgress(client: Client, userId: string, p: PlayerState) {
    const players = getPlayers();
    let doc: PlayerDoc | null = null;
    if (userId && players) {
      try {
        doc = await players.findOne({ _id: userId });
        if (!hasSave(doc) && !isGuestDoc(userId)) doc = (await this.carryGuest(client.sessionId, userId)) ?? doc;
      } catch (err) {
        console.warn("[WorldRoom] loadProgress failed", err);
        client.send("serverError", {});
        return;
      }
    }
    // The player may have left, or switched identity again, while the read was in flight.
    if (this.state.players.get(client.sessionId) !== p || (this.userIds.get(client.sessionId) ?? "") !== userId) return;

    this.loaded.add(client.sessionId);
    const now = Date.now();
    // `persist`: whether this session's saves are stored (a database, and an account or guest key).
    if (!hasSave(doc)) client.send("noProgress", { serverTime: now, persist: !!(userId && players) });
    else client.send("progress", { ...(sanitizeProgress(doc) ?? {}), serverTime: now });
    if (userId && !isGuestDoc(userId)) void joinPlayer(userId, sanitizeProgress(doc ?? {}) ?? {});

    // Daily Reward: today's day unlocks on join (server clock), then the client gets the calendar.
    const daily = readDaily(doc);
    this.dailies.set(client.sessionId, daily);
    if (rollDaily(daily)) await this.saveDaily(client.sessionId, daily);
    if (this.dailies.get(client.sessionId) === daily) client.send("daily", dailyView(daily));

    // Offline rewards: the time away since lastSeen (server clock) becomes pending in the doc
    // straight away (and lastSeen moves to now), so a reload or a second tab can't count it again.
    if (doc && userId && players) {
      const owed = offlineOwed(doc, now);
      this.offline.delete(client.sessionId);
      if (await this.saveOffline(client.sessionId, owed)) {
        if (owed >= OFFLINE_MIN_S && (this.userIds.get(client.sessionId) ?? "") === userId) {
          this.offline.set(client.sessionId, owed);
          client.send("offline", { seconds: owed, maxSeconds: OFFLINE_MAX_S, serverTime: Date.now() });
        }
      }
    }
    void this.sendLeaderboard(client);
  }
}
