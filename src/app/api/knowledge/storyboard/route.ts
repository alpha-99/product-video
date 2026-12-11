/**
 * GET /api/knowledge/storyboard?id=xxx —— 读取核验态（含闸口状态）。
 * PATCH /api/knowledge/storyboard —— 手动编辑分镜（AI 降级时的人工接管，FR-KV-05）。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { StoryboardSchema } from "../../../../shared/knowledge.schema";
import { getScript, getStoryboard, saveStoryboard } from "../../../../lib/knowledge/store";
import { evaluateGate } from "../../../../lib/knowledge/gate";
import { requireUser } from "../_shared";
import { errors } from "../../../../lib/errors";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const id = request.nextUrl.searchParams.get("id");
    if (!id) throw errors.validation("缺少 storyboardId", { id: "必填" });
    const stored = await getStoryboard(userId, id);
    if (!stored) throw errors.notFound("分镜不存在或无权访问");
    const script = await getScript(userId, stored.scriptId);
    const gate = evaluateGate(stored.storyboard, stored.confirmedByUser);
    return ok({
      storyboardId: stored.id,
      storyboard: stored.storyboard,
      script: script?.script ?? null,
      confirmed: stored.confirmedByUser,
      confirmedSceneIds: stored.confirmedByUser
        ? stored.storyboard.scenes.map((s) => s.id)
        : [],
      needsCheckSceneIds: stored.storyboard.scenes
        .filter((s) => s.verification.needsCheck)
        .map((s) => s.id),
      lowConfidenceSceneIds: stored.storyboard.scenes
        .filter((s) => s.verification.confidence === "low")
        .map((s) => s.id),
      confirmedBy: stored.confirmedBy,
      confirmedAt: stored.confirmedAt,
      gate,
    });
  } catch (error) {
    return fail(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const body = (await request.json()) as Record<string, unknown>;
    const id = String(body.storyboardId ?? "");
    if (!id) throw errors.validation("缺少 storyboardId", { storyboardId: "必填" });
    const stored = await getStoryboard(userId, id);
    if (!stored) throw errors.notFound("分镜不存在或无权访问");
    // Zod 校验：时长之和、类型白名单、文案非空（FR-KV-04）。
    const parsed = StoryboardSchema.parse(body.storyboard);
    // 编辑后需重新核验：确认态复位（FR-KV-06 服务端强制）。
    const updated = await saveStoryboard({
      userId,
      scriptId: stored.scriptId,
      storyboard: parsed,
    });
    updated.confirmedByUser = false;
    updated.confirmedAt = null;
    return ok({ storyboardId: updated.id, storyboard: parsed, confirmed: false });
  } catch (error) {
    return fail(error);
  }
}
