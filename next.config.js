const runtimeCaching = require("next-pwa/cache");

// Private data must never enter CacheStorage. Workbox's default "cross-origin"
// NetworkFirst rule would otherwise cache Supabase REST JSON and signed media
// responses; next-pwa's image rule would do the same for storage images.
// The matcher is written without closure variables because Workbox serializes
// it into the generated service worker.

// Phase 6: on-demand bundle audit — PowerShell: $env:ANALYZE='true'; npm run build.
// Writes .next/analyze/*.json (kept off otherwise).
let withBundleAnalyzer = (config) => config;
if (process.env.ANALYZE === "true") {
  withBundleAnalyzer = require("@next/bundle-analyzer")({
    enabled: true,
    analyzerMode: "json",
    openAnalyzer: false,
  });
}

const withPWA = require("next-pwa")({
  dest: "public",
  register: true,
  skipWaiting: true,
  disable: process.env.NODE_ENV === "development",
  // Next.js keeps this manifest on the server. A 404 during precache blocks installation.
  buildExcludes: [/app-build-manifest\.json$/],
  // Keeps next-pwa's default exclusion ('!noprecache/**/*') and drops three
  // unreferenced heavy files from the precache list. images/logo.png and
  // icons/icon-source.png are ~1.5MB each; test.html is a dev artifact. All three
  // stay in /public and are still served on demand — they're just not downloaded
  // during service-worker install.
  publicExcludes: [
    "!noprecache/**/*",
    "!images/logo.png",
    "!icons/icon-source.png",
    "!test.html",
  ],
  // Offline shell (Phase 4): a navigation that can't reach the network falls
  // back to the cached copy of that page; if even that is missing (a route
  // never visited before) the precached /offline page is served instead.
  fallbacks: {
    document: "/offline",
  },
  // next-pwa's default runtime caching plus one curated rule: page documents
  // live in their own long-lived cache instead of the generic 24h bucket,
  // with a shorter network timeout so the offline shell shows up fast.
  runtimeCaching: [
    {
      // No private API/Storage response may be cached on disk. This rule is
      // first so it wins over next-pwa's cross-origin/image defaults.
      urlPattern: ({ url }) =>
        url.hostname.endsWith(".supabase.co") ||
        url.hostname.endsWith(".supabase.in") ||
        url.pathname.startsWith("/api/") ||
        url.pathname.includes("/storage/v1/") ||
        url.pathname.includes("/rest/v1/") ||
        url.pathname.includes("/auth/v1/") ||
        url.pathname.includes("/realtime/v1/"),
      handler: "NetworkOnly",
      method: "GET",
      options: {},
    },
    {
      urlPattern: ({ request, url }) => request.mode === "navigate" && url.origin === self.location.origin,
      handler: "NetworkFirst",
      options: {
        cacheName: "pages",
        networkTimeoutSeconds: 5,
        expiration: {
          maxEntries: 64,
          maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
        },
      },
    },
    ...runtimeCaching,
  ],
});

/** @type {import('next').NextConfig} */
const nextConfig = {};

module.exports = withBundleAnalyzer(withPWA(nextConfig));
