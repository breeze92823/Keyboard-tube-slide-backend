import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { OFFLINE_MAX_S, OFFLINE_MIN_S } from "../src/constants.js";
import { offlineOwed } from "../src/offline.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

describe("offline reward rules", () => {
  it("counts time away since lastSeen, capped, ignoring short gaps", () => {
    const now = 10_000_000_000;
    assert.strictEqual(offlineOwed(null, now), 0, "a new player has been nowhere");
    assert.strictEqual(offlineOwed({ lastSeen: now - 3600_000 }, now), 3600);
    assert.strictEqual(offlineOwed({ lastSeen: now - (OFFLINE_MIN_S - 1) * 1000 }, now), 0, "a reload earns nothing");
    assert.strictEqual(offlineOwed({ lastSeen: now - 60_000, offlinePending: 900 }, now), 900, "an unclaimed earlier gap stays owed");
    assert.strictEqual(offlineOwed({ lastSeen: now - 30 * 86_400_000 }, now), OFFLINE_MAX_S);
    assert.strictEqual(offlineOwed({ lastSeen: now + 3600_000 }, now), 0, "a clock going back owes nothing");
  });
});

describe("offline reward room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => __setPlayersForTest(null));

  it("offers the time away on join and lets it be claimed once", async () => {
    const fake = fakePlayers([{ _id: "o1", wins: 5, lastSeen: Date.now() - 2 * 3600_000, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "o1" });
    let offer: any = null;
    const results: any[] = [];
    c.onMessage("progress", () => {});
    c.onMessage("daily", () => {});
    c.onMessage("offline", (m: any) => (offer = m));
    c.onMessage("offlineResult", (m: any) => results.push(m));
    fake.release();
    await sleep(150);
    assert.ok(offer && Math.abs(offer.seconds - 7200) < 5, "two hours away");
    assert.strictEqual(offer.maxSeconds, OFFLINE_MAX_S);
    const doc = fake.docs.get("o1") as any;
    assert.ok(Math.abs(doc.offlinePending - 7200) < 5, "owed is stored at once");
    assert.ok(Date.now() - doc.lastSeen < 1000, "lastSeen moves to now on join");

    c.send("claimOffline", {});
    c.send("claimOffline", {});
    await sleep(150);
    assert.strictEqual(results.length, 2);
    assert.strictEqual(results.filter((r) => r.ok).length, 1, "only one claim pays");
    assert.ok(Math.abs(results.find((r) => r.ok).seconds - 7200) < 5);
    assert.strictEqual((fake.docs.get("o1") as any).offlinePending, 0);

    // A save can't move the server's clock or the pending time.
    c.send("saveProgress", { wins: 9, lastSeen: 1, offlinePending: 99999 });
    await sleep(150);
    assert.ok(Date.now() - (fake.docs.get("o1") as any).lastSeen < 1000);
    assert.strictEqual((fake.docs.get("o1") as any).offlinePending, 0);
  });

  it("offers nothing after a short gap, and nothing to guests", async () => {
    const fake = fakePlayers([{ _id: "o2", lastSeen: Date.now() - 30_000, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "o2" });
    const g = await colyseus.connectTo(room, { userId: "guest-zz" });
    const offers: string[] = [];
    const results: any[] = [];
    for (const [c, id] of [[a, "a"], [g, "g"]] as const) {
      c.onMessage("progress", () => {});
      c.onMessage("noProgress", () => {});
      c.onMessage("daily", () => {});
      c.onMessage("offline", () => offers.push(id));
      c.onMessage("offlineResult", (m: any) => results.push(m));
    }
    fake.release();
    await sleep(150);
    assert.deepStrictEqual(offers, []);
    g.send("claimOffline", {});
    await sleep(100);
    assert.deepStrictEqual(results.map((r) => [r.ok, r.reason]), [[false, "none"]]);
  });
});
