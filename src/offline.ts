import { OFFLINE_MAX_S, OFFLINE_MIN_S } from "./constants.js";
import type { PlayerDoc } from "./db.js";

// Offline rewards (client src/offline.js, OFFLINE in config.js): time away is measured on the
// SERVER's clock, from the doc's `lastSeen` (stamped on every save and when a player leaves), so a
// changed device clock earns nothing. Time away that isn't claimed yet is kept in `offlinePending`
// (server-only, like the Daily fields), so a player who closes the game before claiming keeps it.
// At most OFFLINE_MAX_S is ever owed; a gap under OFFLINE_MIN_S (a reload, a short break) counts
// for nothing. The client works out what the seconds are worth (the economy is client-side) and
// only grants them once `claimOffline` answers ok.

// Seconds owed when a player with this doc joins at `now` (ms).
export function offlineOwed(doc: Partial<PlayerDoc> | null, now = Date.now()): number {
  const pending = Number.isFinite(doc?.offlinePending) ? Math.max(0, doc!.offlinePending!) : 0;
  const last = Number.isFinite(doc?.lastSeen) ? doc!.lastSeen! : 0;
  const away = last > 0 ? Math.max(0, (now - last) / 1000) : 0;
  return Math.floor(Math.min(OFFLINE_MAX_S, pending + (away >= OFFLINE_MIN_S ? away : 0)));
}
