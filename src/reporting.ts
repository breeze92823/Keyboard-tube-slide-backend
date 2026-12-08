// What Boxity shows about this game's players: leaderboards, profile stats and Game Ribbons
// (badges). Rooms hand over each signed-in player's progress as it is loaded and saved
// (notePlayer); changes are sent in batches. NOTE: the game is client-authoritative, so these
// numbers are only as trustworthy as the saves (bounded by sanitize.ts).
import { hosted, legionId, report } from "./bloxity.js";
import type { PlayerDoc } from "./db.js";

const EVERY_MS = 30_000;
const BATCH = 200;
const STAT_MAX = { number: 1_000_000_000, currency: 1_000_000_000_000, seconds: 31_536_000_000 };

// Same ids and settings as the client's LEADERBOARDS (config.js). Permanent once created.
export const BOARDS = [
  { id: "slide", label: "Slide", format: "compact", value: (p: Partial<PlayerDoc>) => p.slide },
  { id: "wins", label: "Wins Earned", format: "compact", value: (p: Partial<PlayerDoc>) => p.totalWins },
  { id: "rebirths", label: "Rebirths", format: "number", value: (p: Partial<PlayerDoc>) => p.rebirths },
  { id: "distance", label: "Best Run (m)", format: "compact", value: (p: Partial<PlayerDoc>) => p.bestDistance },
  { id: "playtime", label: "Playtime", format: "time", value: (p: Partial<PlayerDoc>) => (p.playtime ?? 0) * 1000 },
] as const;

const STATS = [
  { key: "wins_earned", label: "Wins Earned", type: "currency", value: (p: Partial<PlayerDoc>) => p.totalWins },
  { key: "rebirths", label: "Rebirths", type: "number", value: (p: Partial<PlayerDoc>) => p.rebirths },
  { key: "best_run", label: "Best Run (m)", type: "number", value: (p: Partial<PlayerDoc>) => p.bestDistance },
  { key: "runs", label: "Slide Runs", type: "number", value: (p: Partial<PlayerDoc>) => p.runs },
  { key: "pets", label: "Pets Found", type: "number", value: (p: Partial<PlayerDoc>) => p.discovered && Object.keys(p.discovered).length },
] as const;

// Game Ribbons. Keys are permanent: never rename or reuse one.
type Badge = { key: string; name: string; description: string; icon: string; rarity: string; earned: (p: Partial<PlayerDoc>) => boolean };
export const BADGES: Badge[] = [
  { key: "welcome", name: "Splashdown", description: "Join the park.", icon: "🛟", rarity: "common", earned: () => true },
  { key: "first_ride", name: "First Ride", description: "Finish a run in the Slide Zone.", icon: "🛝", rarity: "common", earned: (p) => (p.runs ?? 0) >= 1 },
  { key: "first_pet", name: "Pool Buddy", description: "Hatch or claim your first pet.", icon: "🐣", rarity: "uncommon", earned: (p) => Object.keys(p.discovered ?? {}).length >= 1 },
  { key: "first_rebirth", name: "Born Again", description: "Rebirth once.", icon: "🔁", rarity: "uncommon", earned: (p) => (p.rebirths ?? 0) >= 1 },
  { key: "run_1000", name: "Long Way Down", description: "Slide 1,000 m in one run.", icon: "🌊", rarity: "rare", earned: (p) => (p.bestDistance ?? 0) >= 1000 },
  { key: "rebirth_10", name: "Ten Lives", description: "Reach 10 rebirths.", icon: "👑", rarity: "epic", earned: (p) => (p.rebirths ?? 0) >= 10 },
  { key: "run_4000", name: "Bottom of the Park", description: "Slide 4,000 m in one run.", icon: "🏆", rarity: "legendary", earned: (p) => (p.bestDistance ?? 0) >= 4000 },
];

const dirty = new Map<string, Partial<PlayerDoc>>(); // userId -> progress not yet sent
const owned = new Map<string, Set<string>>(); // userId -> badge keys, while online

// The player's latest known progress (a save carries only part of the document: merge).
export function notePlayer(userId: string, patch: Partial<PlayerDoc>): void {
  if (!hosted() || !userId) return;
  const p = { ...dirty.get(userId), ...patch };
  dirty.set(userId, p);
  void award(userId, p);
}

// On join: ask what they already have (it also counts them as a player), then award what the save
// already shows.
export async function joinPlayer(userId: string, doc: Partial<PlayerDoc>): Promise<void> {
  if (!hosted() || !userId) return;
  const id = legionId(userId);
  const { status, data } = await report((game) => `/v1/game-badges/hosted/${game}/owned`, { userIds: [id] });
  if (status === 200) owned.set(userId, new Set(data?.owned?.[id] ?? data?.owned?.[userId] ?? []));
  notePlayer(userId, doc);
}

export function leavePlayer(userId: string): void {
  owned.delete(userId);
}

async function award(userId: string, p: Partial<PlayerDoc>): Promise<void> {
  const have = owned.get(userId);
  if (!have) return; // not asked yet
  const fresh = BADGES.filter((b) => !have.has(b.key) && b.earned(p));
  if (!fresh.length) return;
  for (const b of fresh) have.add(b.key);
  const { status } = await report((game) => `/v1/game-badges/hosted/${game}/award`, {
    awards: fresh.map((b) => ({ userId: legionId(userId), key: b.key })),
  });
  if (status !== 200) for (const b of fresh) have.delete(b.key); // retried on the next save
}

const valid = (v: unknown, max = Number.MAX_VALUE): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= max;

export async function flushReports(): Promise<void> {
  if (!hosted() || !dirty.size) return;
  const players = [...dirty];
  dirty.clear();
  for (let i = 0; i < players.length; i += BATCH) {
    const batch = players.slice(i, i + BATCH);
    const scores = batch.flatMap(([userId, p]) =>
      BOARDS.flatMap((b) => {
        const score = b.value(p);
        return valid(score) ? [{ board: b.id, userId: legionId(userId), score }] : [];
      }),
    );
    for (let j = 0; j < scores.length; j += BATCH) {
      const { data } = await report((game) => `/v1/leaderboards/hosted/${game}/report`, {
        boards: BOARDS.map(({ id, label, format }) => ({ id, label, format })),
        scores: scores.slice(j, j + BATCH),
      });
      if (data?.dropped) console.log("[bloxity] leaderboard dropped", data.dropped);
    }
    // A value above Boxity's ceiling is left out rather than clamped (it would stick for good).
    const stats = batch.map(([userId, p]) => ({
      userId: legionId(userId),
      values: Object.fromEntries(STATS.flatMap((s) => {
        const v = s.value(p);
        return valid(v, STAT_MAX[s.type]) ? [[s.key, Math.floor(v)]] : [];
      })),
    })).filter((s) => Object.keys(s.values).length);
    if (!stats.length) continue;
    const { data } = await report((game) => `/v1/games/${game}/stats`, {
      definitions: STATS.map(({ key, label, type }, sortOrder) => ({ key, label, type, sortOrder })),
      players: stats,
    });
    if (data?.dropped) console.log("[bloxity] stats dropped", data.dropped);
  }
}

// Once at server start.
export function installReporting(): void {
  if (!hosted()) return;
  const declare = async () => {
    const { status } = await report((game) => `/v1/game-badges/hosted/${game}/declare`, {
      badges: BADGES.map(({ earned: _, ...b }) => b),
    });
    // 403 = a dev-channel server on production: give up quietly.
    if (status !== 200 && status !== 403) setTimeout(declare, 30_000).unref();
  };
  void declare();
  setInterval(() => void flushReports(), EVERY_MS).unref();
}
