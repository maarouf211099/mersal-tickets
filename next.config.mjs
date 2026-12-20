/** @type {import('next').NextConfig} */
const nextConfig = {
  // standalone = نسخة تشغيل مستقلة بتتنسخ لفولدر النشر (scripts/deploy.mjs)
  output: "standalone",
  poweredByHeader: false,
  experimental: {
    // المرفقات بتترفع لوحدها على /api/uploads (من غير حد) — الحد ده للملفات اللي بتيجي جوه الفورم نفسه (الطريقة القديمة)
    serverActions: { bodySizeLimit: "55mb" },
  },
  serverExternalPackages: ["bcryptjs"],
};
export default nextConfig;
