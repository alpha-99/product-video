/**
 * GET/POST /api/knowledge/batch —— 批量创作中心（FR-KV-10/11）。
 *
 * POST：一次提交 N 主题（≤30），按**真实月度额度**整批校验（不足整批拒绝，
 *       不产生部分提交）。批次以 queued 入库后立即启动批处理执行器（batch-runner），
 *       接口不等待执行（一个 30 条批次要跑十几分钟），前端轮询 GET 看真实进度。
 * GET：读真实批次列表 + 每条主题的真实任务状态（status/reason/jobId），
 *      统计口径取自任务表本身，不伪造 succeeded/failed。
 *
 * 已知约束：执行器是**进程内**后台任务，进程重启会中断。中断的批次停留在
 * processing，用 POST /api/knowledge/batch/[id]/run 续跑（已完成条跳过、不重复计费）。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { z } from "zod";
import {
  createBatch,
  getBatch,
  listBatches,
  listJobsByBatch,
} from "../../../../lib/knowledge/store";
import type { StoredBatch } from "../../../../lib/knowledge/store";
import { runBatch } from "../../../../lib/knowledge/batch-runner";
import { assertQuotaAvailable } from "../../../../lib/knowledge/quota";
import { requireUser } from "../_shared";
import { errors } from "../../../../lib/errors";

export const runtime = "nodejs";

const BatchSchema = z.object({
  topics: z.array(z.string().trim().min(1)).min(1).max(30),
  duration: z.union([z.literal(15), z.literal(30)]).default(30),
  audience: z.string().default("general"),
  style: z.string().default("tech"),
  voice: z.string().default("female-warm"),
});

interface BatchTaskDto {
  index: number;
  topic: string;
  status: string;
  reason: string;
  jobId: string | null;
  /** 待核验项跳转核验页用；已生成的条目才有。 */
  storyboardId: string | null;
  /** 该条的内容命中核验时，前端据此给"去核验"深链。 */
  needsReview: boolean;
}

/**
 * 把批次记录补上逐条任务明细。
 *
 * 对齐口径：优先用执行器写入的 input_json.batchIndex；老数据没有该字段时
 * 按任务创建顺序兜底，保证"第 N 行主题"与"第 N 条任务"不会错位。
 */
async function withTasks(
  userId: string,
  batch: StoredBatch
): Promise<StoredBatch & { tasks: BatchTaskDto[] }> {
  const jobs = await listJobsByBatch(userId, batch.id);
  const tasks: BatchTaskDto[] = batch.topics.map((topic, i) => {
    const index = i + 1;
    const job =
      jobs.find((j) => Number(j.inputJson.batchIndex) === index) ?? jobs[i] ?? null;
    return {
      index,
      topic,
      status: job?.status ?? "queued",
      reason: job?.errorMessage ?? "",
      jobId: job?.id ?? null,
      storyboardId: job?.storyboardId ?? null,
      needsReview: Boolean(job && job.status === "reviewing"),
    };
  });
  return { ...batch, tasks };
}

export async function GET(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const id = request.nextUrl.searchParams.get("id");
    if (id) {
      const batch = await getBatch(userId, id);
      if (!batch) throw errors.notFound("批次不存在或无权访问");
      return ok(await withTasks(userId, batch));
    }
    const batches = await listBatches(userId);
    const latest = batches[0] ? await withTasks(userId, batches[0]) : null;
    return ok({ batches, latest });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const body = BatchSchema.parse(await request.json());
    // 整批拒绝：额度不足不产生部分提交（PRD §11 边界 / FR-KV-10）。
    await assertQuotaAvailable(userId, body.topics.length);

    const batch = await createBatch({
      userId,
      topics: body.topics,
      config: {
        duration: body.duration,
        audience: body.audience,
        style: body.style,
        voice: body.voice,
      },
    });

    // 异步启动执行器：不阻塞响应，也不吞异常（失败写日志 + 逐条状态可查）。
    setTimeout(() => {
      void runBatch(userId, batch.id).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            level: "error",
            event: "kv_batch_launch_failed",
            userId,
            batchId: batch.id,
            reason: error instanceof Error ? error.message : String(error),
          })
        );
      });
    }, 0);

    return ok({
      batchId: batch.id,
      total: batch.total,
      consumed: 0,
      status: batch.status,
      // 执行器已启动（不是"等待某个不存在的消费者"）。
      executor: "running",
      message: "批次已入队并启动执行器，逐条生成→核验→配音→渲染",
      tasks: body.topics.map((topic, i) => ({
        index: i + 1,
        topic,
        status: "queued",
        reason: "",
        jobId: null,
        storyboardId: null,
        needsReview: false,
      })),
    });
  } catch (error) {
    return fail(error);
  }
}
