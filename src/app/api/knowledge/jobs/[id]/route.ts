/**
 * GET /api/knowledge/jobs/[id] —— 任务进度轮询（沿用现有队列轮询机制）。
 * 每次读取推进一帧状态，驱动前端进度条；完成后返回可下载 outputPath。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../../lib/api-response";
import { getJob, advanceJob } from "../../../../../lib/knowledge/store";
import { requireUser } from "../../_shared";
import { errors } from "../../../../../lib/errors";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const userId = requireUser(request);
    const existing = await getJob(userId, params.id);
    if (!existing) throw errors.notFound("任务不存在或无权访问");
    const job = await advanceJob(userId, params.id);
    return ok({
      id: job?.id,
      status: job?.status,
      outputPath: job?.outputPath,
      errorMessage: job?.errorMessage,
      createdAt: job?.createdAt,
      completedAt: job?.completedAt,
    });
  } catch (error) {
    return fail(error);
  }
}
