/**
 * GET /api/knowledge/quota —— 当月额度快照（真实派生自当月任务数）。
 *
 * 前端用它显示"剩余额度"，与提交时的服务端校验同源，避免两边算出不同数字。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { quotaState } from "../../../../lib/knowledge/quota";
import { requireUser } from "../_shared";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const userId = requireUser(request);
    return ok(await quotaState(userId));
  } catch (error) {
    return fail(error);
  }
}
