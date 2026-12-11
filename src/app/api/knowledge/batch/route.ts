/**
 * GET/POST /api/knowledge/batch —— 批量创作中心（FR-KV-10/11）。
 *
 * POST：一次提交 N 主题（≤30），整批额度校验（不足则 409 整批拒绝，不部分提交），
 *       为每个主题建独立任务，失败隔离。演示态直接产出批次统计（含失败项示例）。
 * GET：批次列表（本期返回一个演示批次，稳定可复现）。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { z } from "zod";
import { createJob, advanceJob } from "../../../../lib/knowledge/store";
import { requireUser, DEMO_QUOTA } from "../_shared";
import { errors } from "../../../../lib/errors";

export const runtime = "nodejs";

const BatchSchema = z.object({
  topics: z.array(z.string().trim().min(1)).min(1).max(30),
  duration: z.union([z.literal(15), z.literal(30)]).default(30),
  audience: z.string().default("general"),
  style: z.string().default("tech"),
  voice: z.string().default("female-warm"),
});

/** 演示批次固定 ID，保证刷新稳定。 */
const DEMO_BATCH_ID = "demo-batch-kv2081";

export async function GET(request: NextRequest) {
  try {
    const userId = requireUser(request);
    return ok({
      id: DEMO_BATCH_ID,
      userId,
      topics: [
        "为什么天空是蓝色的？",
        "为什么飞机窗户是圆角的？",
        "为什么手机电池别充到 100%？",
        "为什么海水是咸的？",
      ],
      config: { duration: 30, audience: "general", style: "tech", voice: "female-warm" },
      total: 20,
      succeeded: 17,
      failed: 3,
      status: "partial_failed",
      createdAt: new Date(Date.now() - 3_600_000).toISOString(),
      tasks: [
        { index: 1, topic: "为什么天空是蓝色的？", status: "completed", reason: "" },
        { index: 7, topic: "电池与充电", status: "failed", reason: "核验未通过" },
        { index: 13, topic: "海水为什么是咸的", status: "failed", reason: "TTS 超时" },
      ],
    });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const body = BatchSchema.parse(await request.json());
    // 整批拒绝：额度不足不产生部分提交（PRD §11 边界 / FR-KV-10）。
    if (body.topics.length > DEMO_QUOTA) {
      throw errors.quotaExceeded(`本次需 ${body.topics.length} 次额度，剩余 ${DEMO_QUOTA} 次，已整批拒绝`);
    }
    const created: Array<{ topic: string; jobId: string; status: string }> = [];
    for (let i = 0; i < body.topics.length; i += 1) {
      const topic = body.topics[i];
      const { job } = await createJob({
        userId,
        scriptId: null,
        storyboardId: null,
        batchId: DEMO_BATCH_ID,
        inputJson: { topic, duration: body.duration, style: body.style },
        idempotencyKey: `batch-${DEMO_BATCH_ID}-${i}-${hash(topic)}`,
        voice: body.voice,
        speed: 1,
        subtitle: true,
      });
      const advanced = await advanceJob(userId, job.id);
      created.push({ topic, jobId: job.id, status: advanced?.status ?? job.status });
    }
    return ok({
      batchId: DEMO_BATCH_ID,
      total: body.topics.length,
      consumed: body.topics.length,
      jobs: created,
    });
  } catch (error) {
    return fail(error);
  }
}

function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
