import { MongoClient, type Collection } from "mongodb";

import { LEADERBOARD_STATS } from "./constants.js";

// Bloxity Legion hosting injects MONGODB_URI per game+channel -- an isolated database with
// scoped credentials. A local `npm start` normally has no Mongo reachable, so a missing or
// unreachable URI must degrade to "no persistence" rather than crash the room.

// The persisted client state (what `saveProgress` carries, see sanitize.ts; client src/state.js
// snapshot()). Every player's progress lives only here.
export interface PlayerDoc {
  _id: string; // Bloxity user id, or `guest:<hash>` for a guest -- see WorldRoom.ts
  guest?: boolean; // a guest's save: kept off the leaderboards and Boxity reports
  username?: string; // display name as of the last save
  wins?: number; // the shop currency (trophy counter)
  slide?: number; // the Slide stat (decides run distance)
  totalWins?: number; // Wins ever earned (leaderboard)
  rebirths?: number;
  level?: number; // reset by a rebirth
  xp?: number;
  passXp?: number; // Winter Pass xp
  passClaimed?: number[]; // claimed pass tiers (1-based)
  tube?: string; // the equipped tube (an owned one; shop or crate tube)
  tubesOwned?: string[]; // client TUBES + CRATE_TUBES ids
  slidesOwned?: string[]; // bought training slides (client SLIDES with a price)
  trail?: string; // the equipped trail (an owned one), "none" = none
  trailsOwned?: string[];
  passes?: Record<string, boolean>; // bought shop passes (client SHOP.passes ids)
  discovered?: Record<string, boolean>; // pet kinds ever owned
  pets?: SavedPet[];
  nextUid?: number; // the client's next pet uid
  petSlotsBought?: number; // extra equip slots bought with the "+" button
  bonusSlots?: number; // extra equip slots from rewards (Daily day 3)
  galaxySold?: number; // limited Galaxy Tube bought (0/1)
  bestSold?: number; // limited best pet bought
  giftTime?: number; // Playtime Rewards clock, s played this round
  giftsClaimed?: number[]; // GIFTS indexes claimed this round
  rewardAt?: number; // playtime s when the Reward chest is next ready
  playtime?: number; // s played, all sessions
  bestDistance?: number; // personal best run in World 1, m (only ever goes up)
  worldBest?: number[]; // best runs in Worlds 2.., m
  worldsUnlocked?: number; // worlds opened through the end portals (1 = just World 1; only goes up)
  reached?: number[]; // furthest section index entered per world (first-reach rewards)
  introSeen?: boolean; // the first-join cutscene has played (only ever becomes true)
  runs?: number;
  autoslide?: boolean;
  settings?: Partial<Record<string, boolean>>; // client settings switches (SETTING_KEYS)
  lastSeen?: number; // epoch ms of the last activity
  // Daily Reward (daily.ts): written by the server only, never by saveProgress.
  dailyDay?: number; // days unlocked this cycle
  dailyLast?: number; // UTC day index of the last unlock
  dailyClaimed?: number[]; // claimed day indexes this cycle
  // Offline rewards (offline.ts): written by the server only.
  offlinePending?: number; // s of time away owed and not claimed yet
  carriedTo?: string; // a guest save already copied into this account (never copied twice)
  version: number;
  updatedAt: Date;
}

// One owned pet: the client's uid, its kind (client PETS key) and whether it is equipped.
export interface SavedPet {
  uid: number;
  id: string;
  eq: boolean;
}

let client: MongoClient | null = null;
let players: Collection<PlayerDoc> | null = null;

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.warn("[db] MONGODB_URI not set -- player progress will not persist");
    return;
  }
  try {
    client = new MongoClient(uri);
    await client.connect();
    // No dbName passed to .db() -- the injected URI already points at this game+channel's database.
    players = client.db().collection<PlayerDoc>("players");
    console.log("[db] connected to MongoDB");
    // The leaderboards sort and count by these (leaderboard.ts).
    for (const stat of LEADERBOARD_STATS) {
      players.createIndex({ [stat]: -1 }).catch((err) => console.warn(`[db] index on ${stat} failed`, err));
    }
  } catch (err) {
    console.warn("[db] connect failed -- player progress will not persist:", err);
    client = null;
    players = null;
  }
}

// Null whenever Mongo is unset/unreachable -- every caller must treat that as "skip persistence".
export function getPlayers(): Collection<PlayerDoc> | null {
  return players;
}

// Test-only seam: exercise the save/load logic against an in-memory fake collection.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}
