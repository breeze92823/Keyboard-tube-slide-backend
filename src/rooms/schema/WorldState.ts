import { schema, t, type SchemaType } from "@colyseus/schema";

// The live roster: who is in the room. Durable progress lives in Mongo (src/db.ts).
// To sync something new about a player, add a field here and accept it in a WorldRoom message.
export const PlayerState = schema(
  {
    username: t.string().default(""), // Boxity name (from the verified token; else client-reported)
    signedIn: t.boolean().default(false), // has a Bloxity id: only signed-in players are saved
    pfp: t.string().default(""), // Bloxity profile picture URL ("" = none), relayed for the others
    // Presence (presence.ts, `pose` / `loadout` / `setAvatar`): what the others draw in the world.
    x: t.float64().default(0), // feet position, world metres
    y: t.float64().default(0),
    z: t.float64().default(0),
    yaw: t.float32().default(0), // heading, rad (PI = facing -Z)
    speed: t.float32().default(0), // m/s, for the run animation
    mode: t.uint8().default(0), // 0 on foot, 1 on a training slide, 2 riding the Slide Zone
    run: t.float64().default(0), // riding: metres down the slide...
    lane: t.float32().default(0), // ...across it (arc length from the centre, up the walls)...
    lift: t.float32().default(0), // ...and above its surface (jumps)
    world: t.uint8().default(0), // ...of which world's slide (0 = World 1)
    tube: t.string().default(""), // equipped catalog ids (client config.js), "" = the default
    trail: t.string().default(""),
    pets: t.string().default(""), // equipped pet kinds, comma separated
    avatar: t.string().default(""), // Bloxity look JSON { equipped, proportions, outfitKey }, "" = default
    boxId: t.string().default(""), // verified Boxity user id: matches chat lines to characters
    emote: t.string().default(""), // "<emote id>#<n>" while one plays, "" = none
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

export const WorldState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
