import {
  CURRENCY_MAX, REBIRTHS_MAX, LEVEL_MAX, DISTANCE_MAX, PLAY_SECONDS_MAX, COUNT_MAX, OWNED_MAX, PETS_MAX,
  PET_SLOTS_MAX, GIFTS_MAX, PASS_TIERS_MAX, SETTING_KEYS, ID_PATTERN, WORLDS_MAX, SECTIONS_MAX,
} from "./constants.js";
import type { PlayerDoc, SavedPet } from "./db.js";

export function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
export function clampNum(v: number, max: number): number {
  return Math.min(max, Math.max(0, v));
}
export function clampInt(v: number, max: number, min = 0): number {
  return Math.min(max, Math.max(min, Math.floor(v)));
}
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
const isId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v);

// Catalog ids (tubes, slides, trails): slug strings, no duplicates, bounded count.
export function sanitizeIds(raw: unknown, max = OWNED_MAX): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isId))].slice(0, max);
}

// Whole numbers in [min, max): no duplicates, sorted.
function sanitizeIndexes(raw: unknown, max: number, min = 0): number[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((i): i is number => Number.isInteger(i) && i >= min && i < max))].sort((a, b) => a - b);
}

// { id: true } flag sets (bought passes, discovered pets): slug keys, true values only.
function sanitizeFlags(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!isObject(raw)) return out;
  for (const [id, on] of Object.entries(raw)) {
    if (Object.keys(out).length >= OWNED_MAX) break;
    if (isId(id) && on === true) out[id] = true;
  }
  return out;
}

// Owned pets { uid, id, eq }: positive whole uids (unique), slug kinds, at most PETS_MAX, and no
// more than `slots` of them equipped (the extra ones are unequipped, never dropped).
export function sanitizePets(raw: unknown, slots = PET_SLOTS_MAX): SavedPet[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedPet[] = [];
  const uids = new Set<number>();
  let equipped = 0;
  for (const p of raw) {
    if (out.length >= PETS_MAX) break;
    if (!isObject(p) || !isId(p.id) || !Number.isInteger(p.uid) || (p.uid as number) < 1 || (p.uid as number) > COUNT_MAX || uids.has(p.uid as number)) continue;
    uids.add(p.uid as number);
    const on = p.eq === true && equipped < slots;
    if (on) equipped++;
    out.push({ uid: p.uid as number, id: p.id, eq: on });
  }
  return out;
}

// One owned list + its equipped id. The equipped one must be owned; when this save doesn't carry
// the list, trust the id's shape only.
function ownedPair(raw: Record<string, unknown>, out: Partial<PlayerDoc>, listKey: "tubesOwned" | "trailsOwned", idKey: "tube" | "trail") {
  if (raw[listKey] !== undefined) out[listKey] = sanitizeIds(raw[listKey]);
  const id = raw[idKey];
  const owned = out[listKey];
  if (isId(id) && (!owned || owned.includes(id))) out[idKey] = id;
}

const num = (raw: Record<string, unknown>, out: Record<string, unknown>, key: string, max: number, int = false, min = 0) => {
  const v = raw[key];
  if (finite(v)) out[key] = int ? clampInt(v, max, min) : Math.min(max, Math.max(min, v));
};

// The game is client-authoritative -- no server-side gameplay validation. What IS enforced:
// shape and bounds, so a malformed payload can never corrupt this player's own Mongo document.
// A forged number can only ever affect the sender's own save. The Daily Reward fields are the
// server's own and are never taken from here.
export function sanitizeProgress(raw: unknown): Partial<PlayerDoc> | null {
  if (!isObject(raw)) return null;
  const out: Partial<PlayerDoc> = {};
  const o = out as Record<string, unknown>;

  num(raw, o, "wins", CURRENCY_MAX);
  num(raw, o, "slide", CURRENCY_MAX);
  num(raw, o, "totalWins", CURRENCY_MAX);
  num(raw, o, "rebirths", REBIRTHS_MAX, true);
  num(raw, o, "level", LEVEL_MAX, true, 1);
  num(raw, o, "xp", CURRENCY_MAX);
  num(raw, o, "passXp", COUNT_MAX);
  num(raw, o, "nextUid", COUNT_MAX, true, 1);
  num(raw, o, "petSlotsBought", PET_SLOTS_MAX, true);
  num(raw, o, "bonusSlots", PET_SLOTS_MAX, true);
  num(raw, o, "galaxySold", COUNT_MAX, true);
  num(raw, o, "bestSold", COUNT_MAX, true);
  num(raw, o, "giftTime", PLAY_SECONDS_MAX);
  num(raw, o, "rewardAt", PLAY_SECONDS_MAX);
  num(raw, o, "playtime", PLAY_SECONDS_MAX);
  num(raw, o, "bestDistance", DISTANCE_MAX);
  num(raw, o, "runs", COUNT_MAX, true);
  if (finite(raw.lastSeen)) out.lastSeen = clampInt(raw.lastSeen, Date.now() + 10 * 60 * 1000);
  if (typeof raw.autoslide === "boolean") out.autoslide = raw.autoslide;
  // Worlds: how many are open (1..WORLDS_MAX), per-world bests and sections reached. The intro
  // flag only ever turns on (a stale save can't replay the cutscene).
  num(raw, o, "worldsUnlocked", WORLDS_MAX, true, 1);
  if (Array.isArray(raw.worldBest)) out.worldBest = raw.worldBest.slice(0, WORLDS_MAX).map((v) => (finite(v) ? clampNum(v, DISTANCE_MAX) : 0));
  if (Array.isArray(raw.reached)) out.reached = raw.reached.slice(0, WORLDS_MAX).map((v) => (finite(v) ? clampInt(v, SECTIONS_MAX) : 0));
  if (raw.introSeen === true) out.introSeen = true;

  ownedPair(raw, out, "tubesOwned", "tube");
  ownedPair(raw, out, "trailsOwned", "trail");
  if (raw.slidesOwned !== undefined) out.slidesOwned = sanitizeIds(raw.slidesOwned);
  if (raw.passes !== undefined) out.passes = sanitizeFlags(raw.passes);
  if (raw.discovered !== undefined) out.discovered = sanitizeFlags(raw.discovered);
  if (raw.pets !== undefined) out.pets = sanitizePets(raw.pets);
  if (raw.passClaimed !== undefined) out.passClaimed = sanitizeIndexes(raw.passClaimed, PASS_TIERS_MAX + 1, 1);
  if (raw.giftsClaimed !== undefined) out.giftsClaimed = sanitizeIndexes(raw.giftsClaimed, GIFTS_MAX);
  if (isObject(raw.settings)) {
    const s: Record<string, boolean> = {};
    for (const k of SETTING_KEYS) if (typeof raw.settings[k] === "boolean") s[k] = raw.settings[k] as boolean;
    out.settings = s;
  }
  return out;
}
