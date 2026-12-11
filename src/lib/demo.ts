/**
 * 本地演示模式开关（仅用于无数据库/无认证环境下直接预览科普 V2）。
 *
 * - 由 NEXT_PUBLIC_PV_DEMO=1 开启，前端与服务端均可读取。
 * - 生产环境恒为 false（fail-closed），不影响线上鉴权。
 * - 默认关闭，测试与既有行为完全不变。
 * - 仅在「无有效凭据」时提供降级数据；真实登录用户仍走原有数据库链路。
 */
export const DEMO_MODE =
  process.env.NEXT_PUBLIC_PV_DEMO === "1" && process.env.NODE_ENV !== "production";

/** 演示态合成用户：不查库，字段与 /api/me 契约一致。 */
export const DEMO_ME = {
  id: "demo-user",
  email: "demo@frame.video",
  quotaLeft: 48,
  role: "user",
  createdAt: "2026-01-01T00:00:00.000Z",
} as const;
