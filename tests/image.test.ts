import test from "node:test";
import assert from "node:assert/strict";

import { fitWithin, imageBudget } from "../lib/image.ts";

test("fitWithin preserves aspect ratio and never upscales", () => {
  assert.deepEqual(fitWithin(4000, 3000, 2048), { width: 2048, height: 1536 });
  assert.deepEqual(fitWithin(1080, 1920, 2048), { width: 1080, height: 1920 });
  assert.deepEqual(fitWithin(4000, 1000, 2000), { width: 2000, height: 500 });
});

test("fitWithin tolerates tiny/invalid dimensions", () => {
  assert.deepEqual(fitWithin(0, 0, 2048), { width: 1, height: 1 });
  assert.deepEqual(fitWithin(1, 1, 0), { width: 1, height: 1 });
});

test("data saver and slow links get smaller budgets", () => {
  const saved = imageBudget(true, "4g");
  const slow = imageBudget(false, "2g");
  const three = imageBudget(false, "3g");
  const fast = imageBudget(false, "4g");

  assert.ok(saved.maxDimension <= slow.maxDimension);
  assert.ok(saved.quality < fast.quality);
  assert.ok(slow.maxDimension < three.maxDimension);
  assert.ok(three.maxDimension < fast.maxDimension);
  assert.equal(fast.maxDimension, 2048);
  assert.equal(fast.quality, 0.82);
});

test("unknown effective type uses the normal mobile budget", () => {
  const budget = imageBudget(false, undefined);
  assert.equal(budget.maxDimension, 2048);
  assert.ok(budget.quality >= 0.7 && budget.quality <= 0.9);
});
