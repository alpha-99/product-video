/**
 * POST /api/knowledge/batch/[id]/retry —— 只重试失败/待核验项（FR-KV-11）。
 *
 * 与旧实现的区别：旧版只回显 failedIndexes、consumed=0，既不重置任务也不入队，
 * 属于"点了按钮什么都没发生"。这里真的把目标任务从 failed/reviewing 重置为 pending、
 * attempt+1，再启动执行器只跑这几条。
 *
 * 幂等口径（不可破）：
 *   * 已成功（completed）的条目绝不重置、绝不重复扣费 —— 由 resetJobForRetry 拒绝；
 *   * attempt 达到上限（MAX_ATTEMPT）直接跳过并如实返回原因，不在坏主题上无限烧钱；
 *   * 待核验（reviewing）项必须先在核验页确认，否则重跑仍会被闸口挡回。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../../../lib/api-response";
import { z } from "zod";
import { getBatch, listJobsByBatch, resetJobForRetry } from "../../../../../../lib/knowledge/store";
import { runBatch } from "../../../../../../lib/knowledge/batch-runner";
import { requireUser } from "../../../_shared";
import { errors } from "../../../../../../lib/errors";

export const runtime = "nodejs";

const RetrySchema = z.object({
  /** 只重试这些序号（1-based）；缺省=该批次所有 failed + reviewing 项。 */
  indexes: z.array(z.number().int().positive()).max(30).optional(),
  /** 是否把待核验项一并纳入（用户确认后重跑时用；默认纳入）。 */
  includeReviewing: z.boolean().default(true),
});

interface RetryOutcome {
  index: number;
  jobId: string;
  status: string;
  reason: string;
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const userId = requireUser(request);
    const body = RetrySchema.parse(await request.json().catch(() => ({})));

    const batch = await getBatch(userId, params.id);
    if (!batch) throw errors.notFound("批次不存在或无权访问");

    const jobs = await listJobsByBatch(userId, params.id);
    if (jobs.length === 0) {
      // 批次还没被执行器领取过（或提交后立刻崩溃），此时没有可重置的任务。
      throw errors.validation("该批次尚未创建任务，请先执行批次", {
        batchId: "无可重试任务",
      });
    }

    const indexOf = (job: (typeof jobs)[number]): number =>
      Number(job.inputJson.batchIndex ?? 0);

    const candidates = body.indexes?.length
      ? body.indexes
          .map((index) => jobs.find((job) => indexOf(job) === index))
          .filter((job): job is (typeof jobs)[number] => Boolean(job))
      : jobs.filter(
          (job) =>
            job.status === "failed" || (body.includeReviewing && job.status === "reviewing")
        );

    const retried: RetryOutcome[] = [];
    const skipped: RetryOutcome[] = [];

    for (const job of candidates) {
      const result = await resetJobForRetry(userId, job.id);
      const target = {
        index: indexOf(job),
        jobId: job.id,
        status: result.job?.status ?? job.status,
        reason: result.reason,
      };
      if (result.reset) retried.push(target);
      else skipped.push(target);
    }

    const retriedIndexes = retried.map((item) => item.index).filter((i) => i > 0);
    if (retriedIndexes.length > 0) {
      setTimeout(() => {
        void runBatch(userId, batch.id, { onlyIndexes: retriedIndexes }).catch((error: unknown) => {
          console.error(
            JSON.stringify({
              level: "error",
              event: "kv_batch_retry_launch_failed",
              userId,
              batchId: batch.id,
              reason: error instanceof Error ? error.message : String(error),
            })
          );
        });
      }, 0);
    }

    return ok({
      batchId: batch.id,
      retried,
      skipped,
      consumed: 0,
      executor: retriedIndexes.length > 0 ? "running" : "idle",
      message:
        retriedIndexes.length > 0
          ? `已重置 ${retriedIndexes.length} 条并重新入队，已成功项未重复扣费`
          : "没有可重试的条目（已成功或已达重试上限）",
    });
  } catch (error) {
    return fail(error);
  }
}
