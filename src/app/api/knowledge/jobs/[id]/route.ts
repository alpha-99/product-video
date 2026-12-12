/**
 * GET /api/knowledge/jobs/[id] —— 任务进度查询（纯读，不再推进状态）。
 *
 * 状态由真实渲染器（lib/knowledge/render.ts）写入：pending → processing →
 * completed / failed。前端按 status 轮询即可拿到真实进度与可下载产物。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../../lib/api-response";
import { getJob } from "../../../../../lib/knowledge/store";
import { requireUser } from "../../_shared";
import { errors } from "../../../../../lib/errors";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const userId = requireUser(request);
    const job = await getJob(userId, params.id);
    if (!job) throw errors.notFound("任务不存在或无权访问");

    return ok({
      id: job.id,
      status: job.status,
      outputPath: job.outputPath,
      errorMessage: job.errorMessage,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      billedChars: job.billedChars,
      provider: job.provider,
      // 有产物才给下载地址，避免前端拿到必然 404 的链接。
      downloadPath:
        job.status === "completed" && job.outputPath
          ? `/api/knowledge/jobs/${job.id}/download?kind=video`
          : null,
    });
  } catch (error) {
    return fail(error);
  }
}
