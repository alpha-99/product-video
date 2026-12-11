/**
 * POST /api/knowledge/confirm —— 人工确认闸口（FR-KV-06 / R-06，服务端强制）。
 *
 * 只有被逐条确认过的场景列表覆盖全部 needsCheck/low 场景时才置位 confirmed。
 * 前端 disabled 只是提示；绕过前端直接调用本接口也必须走服务端校验。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { ConfirmRequestSchema } from "../../../../shared/knowledge.schema";
import { getStoryboard, confirmStoryboard } from "../../../../lib/knowledge/store";
import { requireUser } from "../_shared";
import { errors } from "../../../../lib/errors";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const body = ConfirmRequestSchema.parse(await request.json());
    const stored = await getStoryboard(userId, body.storyboardId);
    if (!stored) throw errors.notFound("分镜不存在或无权访问");

    // 必须逐条确认所有待核验场景。
    const required = stored.storyboard.scenes
      .filter((s) => s.verification.needsCheck || s.verification.confidence === "low")
      .map((s) => s.id);
    const confirmedSet = new Set(body.confirmedSceneIds);
    const missing = required.filter((id) => !confirmedSet.has(id));
    if (missing.length > 0) {
      throw errors.validation("还有未核验的场景，确认后继续", {
        missingScenes: missing.join(","),
      });
    }

    const updated = await confirmStoryboard(userId, body.storyboardId, userId);
    if (!updated) throw errors.notFound("分镜不存在或无权访问");
    return ok({
      storyboardId: updated.id,
      confirmed: true,
      confirmedAt: updated.confirmedAt,
      confirmedBy: updated.confirmedBy,
    });
  } catch (error) {
    return fail(error);
  }
}
