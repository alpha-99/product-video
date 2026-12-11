/**
 * POST /api/knowledge/render —— 提交科普渲染（FR-KV-06 闸口 + FR-KV-13 复用底座）。
 *
 * 顺序：鉴权 → 分镜归属 → 闸口强制校验（不可绕过）→ 幂等建任务。
 * 闸口未通过时不建任务、不扣额度。演示态额度由前端工作台口径管理；
 * 生产接 video_jobs 账本时在此事务内 consumeQuota（保留扩展点注释）。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { RenderRequestSchema } from "../../../../shared/knowledge.schema";
import { getStoryboard, createJob, advanceJob } from "../../../../lib/knowledge/store";
import { assertRenderAllowed } from "../../../../lib/knowledge/gate";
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

    // 生产扩展点：withTransaction 内 consumeQuota(tx, userId, job.id)，失败返还。
    // 演示态用内存推进模拟 Worker 渲染，保证可下载闭环。
    const advanced = created ? await advanceJob(userId, job.id) : job;

    return ok({
      jobId: job.id,
      status: advanced?.status ?? job.status,
      created,
      outputPath: advanced?.outputPath ?? null,
    });
  } catch (error) {
    return fail(error);
  }
}
