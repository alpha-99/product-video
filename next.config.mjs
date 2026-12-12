/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Windows 上 .next/trace 偶发文件锁（EPERM），关闭 SWC trace 写入。
  experimental: {
    swcTraceProfiling: false,
    // 渲染器依赖 Chromium 与 esbuild，只能作为 Node 运行时外部依赖按需 require；
    // 交给 webpack 打包会去解析 esbuild 的 .d.ts 而报 ModuleParseError。
    serverComponentsExternalPackages: [
      "@remotion/renderer",
      "@remotion/bundler",
      "@remotion/compositor-win32-x64-msvc",
      "esbuild",
    ],
  },
};

export default nextConfig;
