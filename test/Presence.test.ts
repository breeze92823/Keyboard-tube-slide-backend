import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { AVATAR_MAX_LEN, POSE_BOUNDS, PRESENCE_PETS_MAX } from "../src/constants.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

describe("presence", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("takes the pose, gear and look from the join options", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, {
      userId: "guest-a",
      pose: { x: 3, y: 0.5, z: -12, yaw: Math.PI, speed: 4, mode: 1 },
      loadout: { tube: "duck", trail: "lime", pets: ["dog", "fairy"] },
      avatar: '{"equipped":{}}',
    });
    await sleep(50);
    const p = room.state.players.get(a.sessionId)!;
    assert.deepStrictEqual([p.x, p.y, p.z, p.speed, p.mode], [3, 0.5, -12, 4, 1]);
    assert.ok(Math.abs(Math.abs(p.yaw) - Math.PI) < 1e-5);
    assert.deepStrictEqual([p.tube, p.trail, p.pets], ["duck", "lime", "dog,fairy"]);
    assert.strictEqual(p.avatar, '{"equipped":{}}');
  });

  it("bounds poses and gear and relays them to the others", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a" });
    const b = await colyseus.connectTo(room, { userId: "guest-b" });
    await sleep(50);
    a.send("pose", { x: 1e9, y: "high", z: -1e12, yaw: 7, speed: -3, mode: 9 });
    const pets = [...Array.from({ length: 20 }, () => "cat"), "Bad Id!", 4];
    a.send("loadout", { tube: "Bad Id!", trail: "galaxy", pets });
    a.send("setAvatar", { avatar: "x".repeat(AVATAR_MAX_LEN + 1) });
    await sleep(100);
    const p = room.state.players.get(a.sessionId)!;
    assert.strictEqual(p.x, POSE_BOUNDS.pos);
    assert.strictEqual(p.y, 0, "a non-number is ignored");
    assert.strictEqual(p.z, -POSE_BOUNDS.pos);
    assert.ok(Math.abs(p.yaw - Math.atan2(Math.sin(7), Math.cos(7))) < 1e-5, "yaw wrapped to -PI..PI");
    assert.strictEqual(p.speed, 0);
    assert.strictEqual(p.mode, 0, "an unknown mode is ignored");
    assert.strictEqual(p.tube, "", "a malformed id is ignored");
    assert.strictEqual(p.trail, "galaxy");
    assert.strictEqual(p.pets.split(",").length, PRESENCE_PETS_MAX);
    assert.strictEqual(p.avatar, "", "an oversized look is ignored");

    a.send("pose", { mode: 2, run: 1234.5, lane: -999, lift: 3 });
    await sleep(100);
    assert.deepStrictEqual([p.mode, p.run, p.lane, p.lift], [2, 1234.5, -POSE_BOUNDS.lane, 3], "a rider's place on the slide");
    a.send("pose", { world: 2 });
    a.send("pose", { world: 99 });
    a.send("pose", { world: 1.5 });
    await sleep(100);
    assert.strictEqual(p.world, 2, "which world's slide; out-of-range worlds are ignored");

    // b's synced copy of the roster sees a's presence.
    const seen = (b.state as any).players.get(a.sessionId);
    assert.strictEqual(seen.trail, "galaxy");
    assert.strictEqual(seen.x, POSE_BOUNDS.pos);
  });
});
