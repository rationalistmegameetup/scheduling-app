/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    // Serve images as-is (no Next.js image optimizer) so the app runs on Cloudflare Workers.
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "rationalistmegameetup.com",
      },
    ],
  },
};

module.exports = nextConfig;

if (process.env.NODE_ENV === "development") {
  require("@opennextjs/cloudflare").initOpenNextCloudflareForDev();
}
