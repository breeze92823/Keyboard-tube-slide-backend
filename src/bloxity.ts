// Every call this server makes to Boxity (docs.bloxity.io). Hosting injects BLOXITY_API_URL,
// BLOXITY_GAME_ID, BLOXITY_GAME_SLUG and BLOXITY_REPORT_TOKEN; without them (local dev) the
// reporting calls do nothing. Nothing here throws into the game.

export const GAME_SLUG = () => process.env.BLOXITY_GAME_SLUG || "keyboard-tube-slide";
const apiUrl = () => (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
const TIMEOUT_MS = 8000;

export interface BloxityUser {
  _id: string;
  username?: string;
  displayName?: string;
  pfp?: string;
}
export type Verified =
  | { ok: true; user: BloxityUser; carriedFrom: string[] }
  // "refused": not a valid token (play as a guest). "unreachable": Boxity did not answer, so who
  // this is stays unknown and nothing may be written.
  | { ok: false; reason: "refused" | "unreachable" };

let fetcher: typeof fetch = (...args) => fetch(...args);
// Test-only seam.
export function __setFetchForTest(fake: typeof fetch | null): void {
  fetcher = fake ?? ((...args) => fetch(...args));
}

// A client-sent userId is believed only on a developer's own machine: never in the deployed image
// (NODE_ENV=production) or on Boxity hosting.
export const trustClientIds = () => process.env.NODE_ENV !== "production" && !process.env.BLOXITY_GAME_ID;

export async function verifyToken(token: string): Promise<Verified> {
  try {
    const res = await fetcher(`${apiUrl()}/v1/auth/game-token/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ gameSlug: GAME_SLUG() }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 500 || res.status === 429) return { ok: false, reason: "unreachable" };
    const body: any = res.ok ? await res.json() : null;
    if (!body?.valid || !body.user?._id) return { ok: false, reason: "refused" };
    const carriedFrom = Array.isArray(body.carriedFrom) ? body.carriedFrom.filter((id: unknown) => typeof id === "string").slice(0, 5) : [];
    return { ok: true, user: { ...body.user, _id: String(body.user._id) }, carriedFrom };
  } catch (err) {
    console.warn("[bloxity] token check failed", err);
    return { ok: false, reason: "unreachable" };
  }
}

// A rewarded-ad token verifies once, for this game, within 5 minutes of the ad.
export async function verifyAdReward(rewardToken: string): Promise<{ valid: boolean; userId?: string | null }> {
  try {
    const res = await fetcher(`${apiUrl()}/v1/ads/reward/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gameSlug: GAME_SLUG(), rewardToken }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body: any = await res.json();
    return { valid: body?.valid === true, userId: body?.userId };
  } catch (err) {
    console.warn("[bloxity] ad reward check failed", err);
    return { valid: false };
  }
}

export const hosted = () => !!(process.env.BLOXITY_REPORT_TOKEN && process.env.BLOXITY_GAME_ID);

// A call with the report token. `url` gets the game id; status 0 = not hosted or no answer.
export async function report(url: (gameId: string) => string, body?: object): Promise<{ status: number; data: any }> {
  if (!hosted()) return { status: 0, data: null };
  try {
    const slug = process.env.BLOXITY_GAME_SLUG;
    const res = await fetcher(`${apiUrl()}${url(process.env.BLOXITY_GAME_ID!)}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.BLOXITY_REPORT_TOKEN}` },
      body: body ? JSON.stringify({ ...(slug && { gameSlug: slug }), ...body }) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data: any = await res.json().catch((): null => null);
    if (!res.ok) console.warn("[bloxity] report refused", res.status, url(""), data);
    return { status: res.status, data };
  } catch (err) {
    console.warn("[bloxity] report failed", url(""), err);
    return { status: 0, data: null };
  }
}

export const legionId = (userId: string) => (userId.startsWith("legion_") ? userId : `legion_${userId}`).split("#")[0];
