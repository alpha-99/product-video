/**
 * 科普 API 共享助手：鉴权 + 额度（演示态）+ 统一包装。
 * 复用现有 auth / api-response / errors，不引入新机制。
 */
import type { NextRequest } from "next/server";
import { resolveUserId } from "../../../lib/auth";
import { errors } from "../../../lib/errors";

/** 演示态用户 ID：无认证凭据且非生产时给出稳定用户，保证页面可直接演示。 */
export function requireUser(req: NextRequest): string {
  try {
    return resolveUserId(req.headers);
  } catch (error) {
    if (process.env.NODE_ENV !== "production") return "demo-user";
    throw error;
  }
}

/** 演示态额度（工作台侧栏与提交校验共用口径）。 */
export const DEMO_QUOTA = 48;

export function assertTopicInput(topic: string): void {
  if (!topic || topic.trim().length === 0) {
    throw errors.validation("主题不能为空", { topic: "请输入科普主题" });
  }
  if (topic.trim().length > 120) {
    throw errors.validation("主题不能超过 120 字", { topic: "主题不能超过 120 字" });
  }
}
