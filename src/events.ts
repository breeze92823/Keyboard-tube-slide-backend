// Boxity events (Double Wins weekends and the like): this game declares what may change and how far,
// Boxity sets the values while an event runs, and the room relays them to its players (`knobs`).
// The client's ranges (state.js KNOB_RANGE) match these.
import { hosted, report } from "./bloxity.js";

const KNOBS = [
  { key: "winsMultiplier", kind: "multiplier", group: "reward", role: "coins", label: "Wins", describe: "Multiplies the Wins a player earns.", min: 1, max: 3, step: 0.5, tags: ["generous", "any"], visible: true },
  { key: "slideMultiplier", kind: "multiplier", group: "reward", label: "Slide", describe: "Multiplies the Slide gained on training pads and rings.", min: 1, max: 3, step: 0.5, tags: ["generous", "any"], visible: true },
  { key: "xpMultiplier", kind: "multiplier", group: "reward", role: "xp", label: "XP", describe: "Multiplies level XP.", min: 1, max: 3, step: 0.5, tags: ["generous", "any"], visible: true },
  { key: "moveSpeed", kind: "number", group: "rules", role: "moveSpeed", label: "Run Speed", describe: "How fast players run around the park.", min: 0.8, max: 1.4, default: 1, tags: ["chaotic"], visible: true },
  { key: "jumpPower", kind: "number", group: "rules", role: "jumpPower", label: "Jump Power", describe: "How high players jump.", min: 0.8, max: 1.4, default: 1, tags: ["chaotic"], visible: true },
];

let current: { version: string; knobs: Record<string, unknown> } = { version: "", knobs: {} };
export const liveKnobs = () => current;

// Once at server start: declare, then ask for the live values every ~60 s.
export function installEvents(): void {
  if (!hosted()) return;
  let declared = false;
  const tick = async () => {
    let wait = 60;
    if (!declared) {
      const { status } = await report((game) => `/v1/game-events/hosted/${game}/declare`, { knobs: KNOBS });
      if (status === 403) return;
      declared = status === 200;
    }
    if (declared) {
      const slug = process.env.BLOXITY_GAME_SLUG;
      const { status, data } = await report((game) => `/v1/game-events/hosted/${game}/active${slug ? `?gameSlug=${encodeURIComponent(slug)}` : ""}`);
      if (status === 200 && data?.knobs) current = { version: String(data.version ?? ""), knobs: data.knobs };
      wait = Math.max(15, Number(data?.pollSeconds) || 60);
    }
    setTimeout(tick, wait * 1000).unref();
  };
  void tick();
}
