import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const nextConfig: NextConfig = {
  // Hosts allowed to load /_next dev resources during `next dev`.
  // 127.0.0.1 is the disposable Supabase site URL, so the magic-link
  // callback can hydrate. Ngrok covers mobile and HTTPS tunnels.
  allowedDevOrigins: ["127.0.0.1", "localhost", "*.ngrok-free.dev", "*.ngrok-free.app"],
  // The Allow button hands a key to another company, so no other site may frame it.
  headers: async () => [{ source: "/connect/:path*", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }, { key: "X-Frame-Options", value: "DENY" }] }],
};

// Sentry wrapper. No-ops in dev / when SENTRY_AUTH_TOKEN is missing —
// the runtime SDK still initializes via instrumentation.ts; this
// wrapper is what uploads source maps + injects the build-time hook.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  // Sentry CLI auth token. When absent, source map upload is skipped.
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  // Don't ship source maps to clients; Sentry has them, browsers don't.
  sourcemaps: { deleteSourcemapsAfterUpload: true },
  // Tree-shake Sentry debug statements for both Turbopack and webpack builds.
  bundleSizeOptimizations: { excludeDebugStatements: true },
});
