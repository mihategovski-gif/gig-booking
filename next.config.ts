import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/** Gallery photos are served from the public "gallery" bucket of this Supabase project (plan section 21). */
function galleryImagePattern(): URL[] {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  if (!base) return [];
  try {
    return [new URL(`${base}/storage/v1/object/public/gallery/**`)];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  // Gmail sending (lib/email.ts): loaded with Node's require, not bundled.
  serverExternalPackages: ["nodemailer"],
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    remotePatterns: galleryImagePattern(),
  },
  // Private pages and routes are never indexed (plan section 22). The pages
  // also carry a robots meta tag, and robots.txt disallows them; this header
  // covers the API responses too. The admin proxy sets the same header.
  async headers() {
    const noindex = [{ key: "X-Robots-Tag", value: "noindex, nofollow" }];
    return [
      { source: "/api/:path*", headers: noindex },
      { source: "/admin/:path*", headers: noindex },
      { source: "/:locale(mk|en)/booking/:path*", headers: noindex },
      { source: "/:locale(mk|en)/review/:path*", headers: noindex },
    ];
  },
  experimental: {
    // The proxy (proxy.ts) runs on /api/admin/*, and Next.js then buffers the
    // request body up to this size and silently cuts off the rest (default
    // 10 MB). Gallery uploads may be up to 20 MB (admin Settings), plus the
    // multipart envelope.
    proxyClientMaxBodySize: "21mb",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withNextIntl(nextConfig);
