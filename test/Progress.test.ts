import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

describe("progress", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => __setPlayersForTest(null));

  it("sends a saved player their progress and saves what they send back", async () => {
    const fake = fakePlayers([{ _id: "u1", wins: 5000, tubesOwned: ["orange", "duck"], tube: "duck", bestDistance: 900, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "u1", username: "Ann" });
    let got: any = null;
    c.onMessage("progress", (m: any) => (got = m));
    fake.release();
    await sleep(150);
    assert.strictEqual(got?.wins, 5000);
    assert.deepStrictEqual(got?.tubesOwned, ["orange", "duck"]);
    assert.strictEqual(got?.tube, "duck");

    c.send("saveProgress", { wins: 7000, slide: 3, bestDistance: 400, trailsOwned: ["none", "lime"], trail: "lime", hack: 1 });
    await sleep(150);
    const doc = fake.docs.get("u1")! as any;
    assert.strictEqual(doc.wins, 7000);
    assert.strictEqual(doc.slide, 3);
    assert.strictEqual(doc.trail, "lime");
    assert.strictEqual(doc.bestDistance, 900, "the personal best never goes down");
    assert.strictEqual(doc.username, "Ann");
    assert.ok(!("hack" in doc));
  });

  it("creates a new account's save and never saves a guest without a key", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "new1" });
    let none: any = null;
    c.onMessage("noProgress", (m: any) => (none = m));
    fake.release();
    await sleep(150);
    assert.strictEqual(none?.persist, true, "a signed-in player's saves are stored");
    c.send("saveProgress", { wins: 10 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("new1")?.wins, 10);

    const guest = await colyseus.connectTo(room, { userId: "guest-abc" });
    guest.onMessage("noProgress", () => {});
    await sleep(150);
    guest.send("saveProgress", { wins: 99 });
    await sleep(150);
    assert.strictEqual(fake.docs.size, 1, "a guest is never written");
    assert.strictEqual(room.state.players.get(guest.sessionId)?.signedIn, false);
  });

  it("loads the new identity when a guest signs in mid-session", async () => {
    const fake = fakePlayers([{ _id: "u2", wins: 42, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "guest-x" });
    let got: any = null;
    c.onMessage("noProgress", () => {});
    c.onMessage("progress", (m: any) => (got = m));
    fake.release();
    await sleep(150);
    c.send("identify", { userId: "u2", username: "Bea" });
    await sleep(150);
    assert.strictEqual(got?.wins, 42);
    assert.strictEqual(room.state.players.get(c.sessionId)?.signedIn, true);
  });

  const key = "k".repeat(32);
  const quiet = (c: any) => {
    for (const type of ["daily", "leaderboard", "offline"]) c.onMessage(type, () => {});
  };

  // Reads answer a moment later, so a test's message handlers are registered first.
  const slowPlayers = () => {
    const fake = fakePlayers();
    const read = fake.findOne.bind(fake) as any;
    (fake as any).findOne = async (filter: any) => {
      await sleep(40);
      return read(filter);
    };
    fake.release();
    return fake;
  };

  it("saves a guest under their key and loads it next visit", async () => {
    const fake = slowPlayers();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const first = await colyseus.connectTo(room, { userId: "guest-a", guestKey: key });
    let none: any = null;
    quiet(first);
    first.onMessage("noProgress", (m: any) => (none = m));
    await sleep(150);
    assert.strictEqual(none?.persist, true);
    first.send("saveProgress", { wins: 12, introSeen: true });
    await sleep(150);
    assert.strictEqual(room.state.players.get(first.sessionId)?.signedIn, false);
    const [id] = [...fake.docs.keys()];
    assert.ok(id.startsWith("guest:") && !id.includes(key), "the key itself is not stored");
    assert.strictEqual(fake.docs.get(id)?.guest, true);
    await first.leave();

    const next = await colyseus.createRoom<WorldState>("world", {}); // the empty one closed
    const again = await colyseus.connectTo(next, { userId: "guest-b", guestKey: key });
    let got: any = null;
    quiet(again);
    again.onMessage("progress", (m: any) => (got = m));
    await sleep(150);
    assert.strictEqual(got?.wins, 12);
    assert.strictEqual(got?.introSeen, true);
  });

  it("hands a guest's save to their new account", async () => {
    const fake = slowPlayers();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "guest-a", guestKey: key });
    let got: any = null;
    quiet(c);
    c.onMessage("noProgress", () => {});
    c.onMessage("progress", (m: any) => (got = m));
    await sleep(150);
    c.send("saveProgress", { wins: 31 });
    await sleep(150);
    c.send("identify", { userId: "acct", guestKey: key });
    await sleep(150);
    assert.strictEqual(got?.wins, 31);
    assert.strictEqual(fake.docs.get("acct")?.wins, 31);
    assert.ok(!fake.docs.get("acct")?.guest, "the account is ranked");
  });

  it("keeps saving off when the save could not be read", async () => {
    const fake = fakePlayers([{ _id: "u3", wins: 1e9, version: 1, updatedAt: new Date() }]);
    (fake as any).findOne = async () => {
      await fake.gate;
      throw new Error("down");
    };
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "u3" });
    let failed = false;
    c.onMessage("serverError", () => (failed = true));
    fake.release();
    await sleep(150);
    assert.ok(failed);
    c.send("saveProgress", { wins: 0 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("u3")!.wins, 1e9, "the unread save is never overwritten");
  });
});
