import test from "node:test";
import assert from "node:assert/strict";

import { computeIosStandaloneHeight } from "../lib/viewportFix.ts";

test("returns full screen height for iPhone standalone PWA missing top inset", () => {
  // iPhone 16 Pro (402x874) where WebKit reports innerHeight = 874 - 62 = 812
  assert.equal(
    computeIosStandaloneHeight({
      isIOS: true,
      isStandalone: true,
      innerWidth: 402,
      innerHeight: 812,
      screenWidth: 402,
      screenHeight: 874,
    }),
    874,
  );

  // iPhone 15 Pro (393x852) where WebKit reports innerHeight = 852 - 59 = 793
  assert.equal(
    computeIosStandaloneHeight({
      isIOS: true,
      isStandalone: true,
      innerWidth: 393,
      innerHeight: 793,
      screenWidth: 393,
      screenHeight: 852,
    }),
    852,
  );
});

test("handles landscape iOS standalone where screen.width/height remain portrait", () => {
  assert.equal(
    computeIosStandaloneHeight({
      isIOS: true,
      isStandalone: true,
      innerWidth: 852,
      innerHeight: 360,
      screenWidth: 393,
      screenHeight: 852,
    }),
    393,
  );
});

test("returns null when iOS standalone already fills the full screen", () => {
  assert.equal(
    computeIosStandaloneHeight({
      isIOS: true,
      isStandalone: true,
      innerWidth: 393,
      innerHeight: 852,
      screenWidth: 393,
      screenHeight: 852,
    }),
    null,
  );
});

test("returns null in non-standalone Safari, non-iOS browsers, iPad Split View, and keyboard resize", () => {
  // iOS Safari browser (toolbars shrink innerHeight)
  assert.equal(
    computeIosStandaloneHeight({
      isIOS: true,
      isStandalone: false,
      innerWidth: 393,
      innerHeight: 715,
      screenWidth: 393,
      screenHeight: 852,
    }),
    null,
  );

  // Android / desktop
  assert.equal(
    computeIosStandaloneHeight({
      isIOS: false,
      isStandalone: true,
      innerWidth: 412,
      innerHeight: 860,
      screenWidth: 412,
      screenHeight: 915,
    }),
    null,
  );

  // iPad Split View (innerWidth < screenWidth)
  assert.equal(
    computeIosStandaloneHeight({
      isIOS: true,
      isStandalone: true,
      innerWidth: 500,
      innerHeight: 980,
      screenWidth: 1024,
      screenHeight: 1366,
    }),
    null,
  );

  // On-screen keyboard shrink (> 120px)
  assert.equal(
    computeIosStandaloneHeight({
      isIOS: true,
      isStandalone: true,
      innerWidth: 393,
      innerHeight: 500,
      screenWidth: 393,
      screenHeight: 852,
    }),
    null,
  );
});
