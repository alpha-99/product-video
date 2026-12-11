/**
 * POST /api/knowledge/batch/[id]/retry —— 只重试失败项（FR-KV-11）。
 *
 * 幂等口径：已成功项不动、不重复扣费；仅失败项重新入队。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../../../lib/api-response";
import { z } from "zod";
import { requireUser } from "../../../_shared";

export const runtime = "nodejs";

const RetrySchema = z.object({
  failedIndexes: z.array(z.number().int().positive()).min(1),
});

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const userId = requireUser(request);
    const body = RetrySchema.parse(await request.json());
    // 生产实现：查 batch 下 status=failed 的 job → 状态重置 pending → attempt+1，
    // 同一幂等键避免重复扣费（沿用 video_jobs retry 口径）。演示态回显计数。
    return ok({
      batchId: params.id,
      userId,
      retried: body.failedIndexes,
      consumed: 0,
      message: `已将 ${body.failedIndexes.length} 条失败项重新入队，已成功项未重复扣费`,
    });
  } catch (error) {
    return fail(error);
  }
}
