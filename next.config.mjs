/** @type {import('next').NextConfig} */
const nextConfig = {
  /* config options here */
  reactCompiler: true,
  // Keep PDF.js's Node runtime and worker at their original package paths.
  serverExternalPackages: ["@napi-rs/canvas", "pdfjs-dist", "pdfkit", "fontkit"],
  outputFileTracingIncludes: {
    '/api/dispatch/missing-job-summary': ['./assets/fonts/*'],
    '/api/dispatch/export': ['./assets/fonts/*'],
  },
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ] }, {
      // The plate workspace embeds its authenticated source PDF in an iframe.
      // This rule must follow the global DENY rule so it overrides that header.
      source: '/api/plates/imports/:id/source', headers: [
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
      ],
    }];
  },
};

export default nextConfig;
