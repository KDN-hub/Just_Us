import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryOccurrences } from "../lib/memoryAnniversaries.ts";

const milestone = { id: "memory", title: "The day we met", happened_on: "2025-07-23", repeat_yearly: true };

test("a yearly memory shows its original date once and links later anniversaries to it", () => {
  const occurrences = memoryOccurrences([milestone], "2024-01-01", "2027-12-31");
  assert.deepEqual(occurrences.map(({ occurs_on, is_anniversary }) => [occurs_on, is_anniversary]), [
    ["2025-07-23", false], ["2026-07-23", true], ["2027-07-23", true],
  ]);
  assert.ok(occurrences.every(({ id, happened_on }) => id === milestone.id && happened_on === milestone.happened_on));
});

test("a one-time memory and an out-of-range anniversary do not appear this month", () => {
  assert.deepEqual(memoryOccurrences([{ ...milestone, repeat_yearly: false }], "2026-07-01", "2026-07-31"), []);
  assert.deepEqual(memoryOccurrences([milestone], "2026-08-01", "2026-08-31"), []);
});

test("a February 29 anniversary only appears in leap years", () => {
  const leapDay = { ...milestone, happened_on: "2024-02-29" };
  const occurrences = memoryOccurrences([leapDay], "2025-01-01", "2028-12-31");
  assert.deepEqual(occurrences.map(({ occurs_on }) => occurs_on), ["2028-02-29"]);
});
