import assert from "assert";

import { CURRENCY_MAX } from "../src/constants.js";
import { sanitizeProgress } from "../src/sanitize.js";

describe("sanitizeProgress", () => {
  it("rejects non-objects and bounds numbers", () => {
    assert.strictEqual(sanitizeProgress(null), null);
    assert.strictEqual(sanitizeProgress([1]), null);
    const out = sanitizeProgress({ wins: 1e40, slide: -5, totalWins: NaN, rebirths: 3.7, level: 0, autoslide: "yes", hack: "x" })!;
    assert.strictEqual(out.wins, CURRENCY_MAX);
    assert.strictEqual(out.slide, 0);
    assert.strictEqual(out.totalWins, undefined);
    assert.strictEqual(out.rebirths, 3);
    assert.strictEqual(out.level, 1, "level starts at 1");
    assert.strictEqual(out.autoslide, undefined);
    assert.ok(!("hack" in out));
  });

  it("keeps well-formed catalog ids and only equips an owned one", () => {
    const out = sanitizeProgress({ tubesOwned: ["orange", "duck", "duck", "Bad Id!", 7], tube: "duck", trailsOwned: ["none", "lime"], trail: "galaxy" })!;
    assert.deepStrictEqual(out.tubesOwned, ["orange", "duck"]);
    assert.strictEqual(out.tube, "duck");
    assert.deepStrictEqual(out.trailsOwned, ["none", "lime"]);
    assert.strictEqual(out.trail, undefined);
    assert.strictEqual(sanitizeProgress({ trail: "mango" })!.trail, "mango");
    assert.deepStrictEqual(sanitizeProgress({ passes: { x2slide: true, luck: false, "bad id": true, x2wins: 1 } })!.passes, { x2slide: true });
  });

  it("keeps well-formed pets with unique uids", () => {
    const out = sanitizeProgress({
      pets: [
        { uid: 1, id: "dog", eq: true },
        { uid: 1, id: "cat", eq: true },
        { uid: 2.5, id: "cat" },
        { uid: 3, id: "Bad Id!" },
        { uid: 4, id: "fairy", eq: "yes" },
        "x",
      ],
    })!;
    assert.deepStrictEqual(out.pets, [
      { uid: 1, id: "dog", eq: true },
      { uid: 4, id: "fairy", eq: false },
    ]);
  });

  it("bounds the gifts, pass and settings state", () => {
    const out = sanitizeProgress({
      giftTime: -4,
      giftsClaimed: [3, 0, 0, 99, "1"],
      passClaimed: [0, 1, 2, 2],
      settings: { music: false, fovShake: true, vibration: "no", hack: true },
    })!;
    assert.strictEqual(out.giftTime, 0);
    assert.deepStrictEqual(out.giftsClaimed, [0, 3]);
    assert.deepStrictEqual(out.passClaimed, [1, 2]);
    assert.deepStrictEqual(out.settings, { music: false, fovShake: true });
  });
});
