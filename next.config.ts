import type { NextConfig } from 'next';
const config: NextConfig = {
  serverExternalPackages: [
    'playwright',
    'playwright-core',
    '@sparticuz/chromium',
    '@uriv/chaff',
    '@browserbasehq/stagehand',
  ],
  outputFileTracingIncludes: {
    '/api/*': ['./node_modules/@sparticuz/chromium/bin/*.br'],
  },
  ...(process.env.IGBOT_NO_BUILD_CACHE === '1' && {
    webpack(config) {
      config.cache = false;
      return config;
    },
  }),
  poweredByHeader: false,
  devIndicators: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
        ],
      },
    ];
  },
};
export default config;
