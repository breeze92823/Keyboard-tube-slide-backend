// Keep in step with the client's src/config.js by hand (../Keyboard-tube-slide).
export const ROOM_MAX_CLIENTS = 50;

// Longest accepted strings.
export const NAME_MAX = 64;
// Profile picture URL (Bloxity `pfp`), relayed so other players can draw it.
export const PFP_MAX_LEN = 512;
// Presence (presence.ts): the Bloxity avatar JSON relayed for the others to draw, the most pets
// drawn per player, the pose bounds (metres from the origin, m/s) and the pose modes (on foot,
// training, riding).
export const AVATAR_MAX_LEN = 4000;
// "<emote catalogue id>#<play counter>".
export const EMOTE_PATTERN = /^[A-Za-z0-9_-]{1,40}#\d{1,9}$/;
export const PRESENCE_PETS_MAX = 8;
export const POSE_BOUNDS = { pos: 10_000, speed: 2000, lane: 50, lift: 100 };
export const POSE_MODES = 3;
// Worlds (client config.js WORLDS): a rider's pose says whose slide it is on (0-based), and the
// save keeps how many are open, the best run in each after the first, and the furthest section
// reached in each (client state.js worldsUnlocked / worldBest / reached).
export const WORLDS_MAX = 8;
export const SECTIONS_MAX = 64;
// Offline rewards (offline.ts; client config.js OFFLINE): a gap shorter than this earns nothing,
// and no more than this is ever owed (s).
export const OFFLINE_MIN_S = 300;
export const OFFLINE_MAX_S = 8 * 3600;

// Colyseus drops the whole connection for a WebSocket message above this (default 4 KB).
export const MAX_PAYLOAD_BYTES = 128 * 1024;

// How long a dropped connection (WiFi blip, backgrounded tab) may reconnect with the same session.
export const RECONNECT_SECONDS = 20;

// Upper bounds for saved values, so a forged payload cannot store a bogus number. Generous
// ceilings, not game rules (client src/config.js: TUBES, TRAILS, PETS, ECON).
export const CURRENCY_MAX = 1e33; // wins, slide, totalWins
export const REBIRTHS_MAX = 1e9;
export const LEVEL_MAX = 1e7;
export const DISTANCE_MAX = 1e15; // personal best run, m
export const PLAY_SECONDS_MAX = 31_536_000 * 5; // ~5 years
export const COUNT_MAX = 1e9; // runs, pass xp, uid counter, limited-stock counters

// Owned catalog ids (client TUBES + CRATE_TUBES ~25, TRAILS ~9, SLIDES 6, passes 4, pets ~20).
export const OWNED_MAX = 256;
// Pets (client PET_INVENTORY = 200): at most PETS_MAX owned, extra equip slots bought.
export const PETS_MAX = 1000;
export const PET_SLOTS_MAX = 50;
// Playtime gifts (client GIFTS, 10 of them) and Winter Pass tiers (client PASS.tiers).
export const GIFTS_MAX = 64;
export const PASS_TIERS_MAX = 200;
// Daily Reward (client DAILY): days in one calendar cycle.
export const DAILY_DAYS = 7;
// Client settings saved with the account (client state.js SETTINGS_KEYS): on/off switches.
export const SETTING_KEYS = ["music", "sfx", "fovShake", "popups", "vibration"] as const;

// Leaderboards (leaderboard.ts; client hub.js boards): the saved doc fields ranked (Slide,
// Wins earned, Rebirths, Playtime), rows per board and how often the lists are re-read and re-sent.
export const LEADERBOARD_STATS = ["slide", "totalWins", "rebirths", "playtime"] as const;
export type LeaderboardStat = (typeof LEADERBOARD_STATS)[number];
export const LEADERBOARD_SIZE = 10;
export const LEADERBOARD_EVERY_MS = 60 * 1000;

// Ids from the client's catalogs (tubes, crate tubes, slides, trails, passes, pet kinds):
// camelCase slugs, so nothing odd is stored.
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

// The client's per-browser fallback id for players who are not signed in to Bloxity.
// It is never an account: a guest's save is filed under their secret key instead (below).
export const GUEST_ID_PREFIX = "guest-";
export const GUEST_DOC_PREFIX = "guest:"; // the _id of a guest's save: this + sha256(key)
export const GUEST_KEY_PATTERN = /^[A-Za-z0-9_-]{32,64}$/; // long enough that it can't be guessed
