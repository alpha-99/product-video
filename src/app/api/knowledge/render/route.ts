/**
 * POST /api/knowledge/render —— 提交科普渲染（FR-KV-06 闸口 + FR-KV-13 复用底座）。
 *
 * 顺序：鉴权 → 额度 → 分镜归属 → 闸口强制校验（不可绕过）→ 幂等建任务 →
 * 后台真实渲染（render.ts）。接口立即返回 pending，前端轮询 /jobs/[id] 取真实状态。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { RenderRequestSchema } from "../../../../shared/knowledge.schema";
import { getStoryboard, createJob } from "../../../../lib/knowledge/store";
import { assertRenderAllowed } from "../../../../lib/knowledge/gate";
import { assertQuotaAvailable } from "../../../../lib/knowledge/quota";
import { renderKnowledgeJob } from "../../../../lib/knowledge/render";
import { requireUser } from "../_shared";
import { errors } from "../../../../lib/errors";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const body = RenderRequestSchema.parse(await request.json());
    const stored = await getStoryboard(userId, body.storyboardId);
    if (!stored) throw errors.notFound("分镜不存在或无权访问");

    // 【服务端强制闸口】存在未确认的 needsCheck/low 场景一律拒绝（R-06）。
    assertRenderAllowed(stored.storyboard, stored.confirmedByUser);

    // 【额度】按当月已提交任务数占位，闸口未通过时绝不扣减。
    await assertQuotaAvailable(userId, 1);

    const { job, created } = await createJob({
      userId,
      scriptId: stored.scriptId,
      storyboardId: stored.id,
      batchId: null,
      inputJson: {
        title: stored.storyboard.title,
        scenes: stored.storyboard.scenes,
        voice: body.voice,
        speed: body.speed,
        subtitle: body.subtitle,
      },
      idempotencyKey: body.idempotencyKey,
      voice: body.voice,
      speed: body.speed,
      subtitle: body.subtitle,
    });

    // 配音接口会先按同一 idempotencyKey 建任务（音轨落盘到该任务目录），
    // 因此这里 created 可能为 false —— 只要还没出片就要触发渲染。
    if (job.status !== "completed") {
      setTimeout(() => {
        void renderKnowledgeJob(userId, job.id);
      }, 0);
    }

    return ok({
      jobId: job.id,
      status: job.status,
      created,
      outputPath: job.outputPath ?? null,
    });
  } catch (error) {
    return fail(error);
  }
}
