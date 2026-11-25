import test from "node:test";
import assert from "node:assert/strict";

import {
  callQualityLabel,
  intervalPacketLoss,
  judgeCallQuality,
} from "../lib/callQuality.ts";

test("the first cumulative sample has no interval value", () => {
  assert.equal(intervalPacketLoss(null, { packetsLost: 10, packetsReceived: 100 }), null);
  assert.equal(intervalPacketLoss(undefined, { packetsLost: 0, packetsReceived: 0 }), null);
});

test("interval loss measures this window, not the whole call", () => {
  const badPatch = intervalPacketLoss(
    { packetsLost: 100, packetsReceived: 9_000 },
    { packetsLost: 120, packetsReceived: 9_080 },
  );
  assert.ok(badPatch !== null && Math.abs(badPatch - 20) < 0.001); // 20 lost out of 100

  const quietWindow = intervalPacketLoss(
    { packetsLost: 120, packetsReceived: 9_080 },
    { packetsLost: 122, packetsReceived: 9_880 },
  );
  assert.ok(quietWindow !== null && Math.abs(quietWindow - 0.25) < 0.001);
});

test("counter resets and empty windows are ignored", () => {
  assert.equal(
    intervalPacketLoss(
      { packetsLost: 500, packetsReceived: 5_000 },
      { packetsLost: 10, packetsReceived: 6_000 },
    ),
    0,
  );
  assert.equal(
    intervalPacketLoss(
      { packetsLost: 0, packetsReceived: 100 },
      { packetsLost: 0, packetsReceived: 100 },
    ),
    null,
  );
});

test("quality verdicts use documented thresholds", () => {
  assert.equal(judgeCallQuality({ lossPct: 0, rttSeconds: 0.05, jitterSeconds: 0.01 }), "good");
  assert.equal(judgeCallQuality({ lossPct: 6, rttSeconds: 0.2, jitterSeconds: 0.05 }), "fair");
  assert.equal(judgeCallQuality({ lossPct: 15, rttSeconds: 0.2, jitterSeconds: 0.05 }), "poor");
  assert.equal(judgeCallQuality({ lossPct: null, rttSeconds: 1.5, jitterSeconds: 0.01 }), "poor");
  assert.equal(judgeCallQuality({ lossPct: null, rttSeconds: 0.7, jitterSeconds: 0.01 }), "fair");
});

test("labels only appear for degraded links", () => {
  assert.equal(callQualityLabel("good"), null);
  assert.equal(callQualityLabel("unknown"), null);
  assert.match(callQualityLabel("fair") ?? "", /unstable/i);
  assert.match(callQualityLabel("poor") ?? "", /weak/i);
});
