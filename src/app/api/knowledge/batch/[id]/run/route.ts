/**
 * POST /api/knowledge/batch/[id]/run —— 续跑中断的批次（崩溃恢复）。
 *
 * 场景：执行器是进程内后台任务，进程重启/部署会把它打断，批次停在 processing。
 * 这里只挑「还没任务 / pending / processing（遗留）」的序号续跑，
 * **不碰 failed 与 reviewing** —— 那两类要用户明确点重试（failed 会消耗 attempt，
 * reviewing 必须先确认），否则刷新页面就把钱和闸口都绕过去了。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../../../lib/api-response";
import { getBatch, listJobsByBatch } from "../../../../../../lib/knowledge/store";
import { isBatchRunning, runBatch } from "../../../../../../lib/knowledge/batch-runner";
import { requireUser } from "../../../_shared";
import { errors } from "../../../../../../lib/errors";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const userId = requireUser(request);
    const batch = await getBatch(userId, params.id);
    if (!batch) throw errors.notFound("批次不存在或无权访问");

    if (batch.status === "completed") {
      return ok({ started: false, reason: "completed", message: "批次已完成，无需续跑" });
    }
    if (isBatchRunning(userId, batch.id)) {
      return ok({ started: false, reason: "running", message: "批次正在执行中" });
    }

    const jobs = await listJobsByBatch(userId, batch.id);

    const pendingIndexes = batch.topics
      .map((_, i) => i + 1)
      .filter((index) => {
        const job = jobs.find((j) => Number(j.inputJson.batchIndex) === index) ?? jobs[index - 1];
        if (!job) return true;
        return job.status === "pending" || job.status === "processing";
      });

    if (pendingIndexes.length === 0) {
      return ok({
        started: false,
        reason: "nothing_to_run",
        message: "没有待执行条目；失败或待核验项请用重试",
      });
    }

    setTimeout(() => {
      void runBatch(userId, batch.id, { onlyIndexes: pendingIndexes }).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            level: "error",
            event: "kv_batch_resume_failed",
            userId,
            batchId: batch.id,
            reason: error instanceof Error ? error.message : String(error),
          })
        );
      });
    }, 0);

    return ok({
      started: true,
      reason: "resumed",
      indexes: pendingIndexes,
      message: `续跑 ${pendingIndexes.length} 条未完成项`,
    });
  } catch (error) {
    return fail(error);
  }
}
