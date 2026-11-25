import test from "node:test";
import assert from "node:assert/strict";

import {
  STATUS_RANK,
  classifySendError,
  computeBackoff,
  higherStatus,
  normalizeRemoteStatus,
  offlineFailure,
} from "../lib/messageStatus.ts";

test("status ordering never downgrades a confirmed message", () => {
  assert.equal(higherStatus("sent", "delivered"), "delivered");
  assert.equal(higherStatus("read", "sent"), "read");
  assert.equal(higherStatus("pending", "sent"), "sent");
  assert.equal(higherStatus("failed", "sent"), "sent");
  assert.ok(STATUS_RANK.read > STATUS_RANK.delivered);
  assert.ok(STATUS_RANK.delivered > STATUS_RANK.sent);
});

test("remote statuses map to the local vocabulary", () => {
  assert.equal(normalizeRemoteStatus("read"), "read");
  assert.equal(normalizeRemoteStatus("delivered"), "delivered");
  assert.equal(normalizeRemoteStatus("sent"), "sent");
  assert.equal(normalizeRemoteStatus(null), "sent");
  assert.equal(normalizeRemoteStatus("something-new"), "sent");
});

test("duplicate primary key means the first attempt succeeded", () => {
  const failure = classifySendError({ code: "23505", message: "duplicate key" });
  assert.equal(failure.kind, "duplicate");
  assert.equal(failure.retryable, false);
});

test("transport errors stay retryable", () => {
  assert.equal(classifySendError({ message: "Failed to fetch" }).retryable, true);
  assert.equal(classifySendError({ name: "AbortError", message: "aborted" }).kind, "timeout");
  assert.equal(classifySendError({ name: "TypeError" }).retryable, true);
  assert.equal(classifySendError({ status: 503, message: "upstream" }).kind, "server");
  assert.equal(classifySendError({ status: 429, message: "slow down" }).retryAfterMs, 15_000);
});

test("auth errors retry slowly instead of painting a permanent failure", () => {
  const expired = classifySendError({ status: 401, message: "JWT expired" });
  assert.equal(expired.kind, "auth");
  assert.equal(expired.retryable, true);
  assert.ok((expired.retryAfterMs ?? 0) >= 60_000);

  const forbidden = classifySendError({ status: 403, message: "forbidden" });
  assert.equal(forbidden.retryable, true);
});

test("schema/permission errors are permanent", () => {
  assert.equal(classifySendError({ code: "23514", message: "check" }).retryable, false);
  assert.equal(classifySendError({ code: "22P02", message: "bad uuid" }).retryable, false);
  assert.equal(classifySendError({ code: "42501", message: "RLS" }).retryable, false);
  // PostgREST sends 42501 with HTTP 403; the schema code must win over "auth".
  assert.equal(
    classifySendError({ status: 403, code: "42501", message: "new row violates row-level security policy" }).kind,
    "validation",
  );
  assert.equal(
    classifySendError({ status: 403, message: "new row violates row-level security policy" }).retryable,
    false,
  );
  assert.equal(classifySendError({ status: 422, message: "invalid" }).retryable, false);
});

test("offline sends are not treated as server validation failures", () => {
  const failure = offlineFailure();
  assert.equal(failure.kind, "offline");
  assert.equal(failure.retryable, true);
});

test("backoff grows, caps, and stays inside the jitter envelope", () => {
  const low = computeBackoff(1, { baseMs: 1_000, maxMs: 60_000, jitter: 0.25, random: () => 0 });
  const mid = computeBackoff(4, { baseMs: 1_000, maxMs: 60_000, jitter: 0.25, random: () => 0.5 });
  const high = computeBackoff(20, { baseMs: 1_000, maxMs: 60_000, jitter: 0.25, random: () => 1 });

  assert.equal(low, 1_000); // 1000 * 0.75 clamped to the base
  assert.equal(mid, 8_000);
  assert.equal(high, 60_000);
});

test("higher attempt numbers never produce a shorter delay at fixed jitter", () => {
  let previous = 0;
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const delay = computeBackoff(attempt, { baseMs: 2_000, maxMs: 60_000, jitter: 0, random: () => 0.5 });
    assert.ok(delay >= previous, `attempt ${attempt}: ${delay} < ${previous}`);
    previous = delay;
  }
});
