/**
 * GET /api/knowledge/insights —— 内容看板指标（FR-KV-12）。
 * 口径与 PRD §1.3 / 方案 §9.3 一致，不新造指标。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { getInsights } from "../../../../lib/knowledge/store";
import { requireUser } from "../_shared";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const insights = await getInsights(userId);
    return ok(insights);
  } catch (error) {
    return fail(error);
  }
}
