import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { __setFetchForTest } from "../src/bloxity.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// Boxity's answer for a token: "good" is account u-real (formerly guest g1), anything else refused.
const fakeBoxity = (async (url: any, init: any) => {
  if (String(url).endsWith("/v1/ads/reward/verify")) {
    const { rewardToken } = JSON.parse(init.body);
    return new Response(JSON.stringify({ valid: rewardToken === "watched" }));
  }
  if (init.headers.Authorization !== "Bearer good") return new Response("{}", { status: 401 });
  return new Response(JSON.stringify({ valid: true, user: { _id: "u-real", displayName: "Real Name" }, carriedFrom: ["g1"] }));
}) as typeof fetch;

describe("boxity", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    __setFetchForTest(fakeBoxity);
    process.env.NODE_ENV = "production"; // client-sent ids are not believed
  });
  afterEach(() => {
    __setFetchForTest(null);
    __setPlayersForTest(null);
    delete process.env.NODE_ENV;
  });

  const join = async (options: object, seed: any[] = []) => {
    const fake = fakePlayers(seed);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, options);
    const got: Record<string, any> = {};
    for (const type of ["progress", "noProgress", "adResult"]) c.onMessage(type, (m: any) => (got[type] = m));
    c.onMessage("daily", () => {});
    c.onMessage("leaderboard", () => {});
    fake.release();
    await sleep(150);
    return { fake, room, c, got, me: () => room.state.players.get(c.sessionId)! };
  };

  it("takes the account from the verified token, never from the join options", async () => {
    const { got, me } = await join({ token: "good", userId: "victim", username: "Liar" }, [{ _id: "u-real", wins: 7, version: 1 }]);
    assert.strictEqual(got.progress?.wins, 7);
    assert.strictEqual(me().boxId, "u-real");
    assert.strictEqual(me().username, "Real Name");
  });

  it("treats a refused or missing token as a guest", async () => {
    for (const options of [{ userId: "victim" }, { userId: "victim", token: "forged" }]) {
      const { c, got, me, fake } = await join(options, [{ _id: "victim", wins: 7, version: 1 }]);
      c.send("saveProgress", { wins: 0 });
      await sleep(100);
      assert.strictEqual(got.progress, undefined);
      assert.strictEqual(fake.docs.get("victim")?.wins, 7, "nothing is written for a guest");
      assert.strictEqual(me().signedIn, false);
    }
  });

  it("copies a guest's progress into a new account once", async () => {
    const { got, fake } = await join({ token: "good" }, [{ _id: "g1", wins: 55, version: 1 }]);
    assert.strictEqual(got.progress?.wins, 55);
    assert.strictEqual(fake.docs.get("u-real")?.wins, 55);
    assert.strictEqual(fake.docs.get("g1")?.carriedTo, "u-real");
  });

  it("relays emotes and checks rewarded-ad tokens", async () => {
    const { c, got, me } = await join({ token: "good" });
    c.send("emote", { emote: "000000000000000000000e01#1" });
    c.send("adReward", { rewardToken: "watched" });
    await sleep(150);
    assert.strictEqual(me().emote, "000000000000000000000e01#1");
    assert.strictEqual(got.adResult?.ok, true);
    c.send("emote", { emote: "<script>" });
    c.send("adReward", { rewardToken: "made-up" });
    await sleep(150);
    assert.strictEqual(me().emote, "000000000000000000000e01#1");
    assert.strictEqual(got.adResult?.ok, false);
  });
});
