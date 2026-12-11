/**
 * POST /api/knowledge/generate —— 两阶段生成脚本 + 分镜（FR-KV-02/03/04/05）。
 *
 * 鉴权 → 主题校验（≤120字，空主题 400 不调 AI）→ AI 两阶段生成 → Schema 校验 → 入库。
 * 敏感词命中随 verification 元数据返回，前端据此渲染核验徽章。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { generateKnowledge } from "../../../../lib/knowledge/ai";
import { saveScript, saveStoryboard } from "../../../../lib/knowledge/store";
import { requireUser, assertTopicInput } from "../_shared";

export const runtime = "nodejs";
export const maxDuration = 75;

export async function POST(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const body = (await request.json()) as Record<string, unknown>;
    assertTopicInput(String(body.topic ?? ""));

    const result = await generateKnowledge({
      topic: body.topic,
      duration: body.duration ?? 30,
      audience: body.audience ?? "general",
      style: body.style ?? "tech",
    });

    const script = await saveScript({
      userId,
      topic: String(body.topic),
      duration: Number(body.duration ?? 30),
      audience: String(body.audience ?? "general"),
      style: String(body.style ?? "tech"),
      script: result.script,
      promptVersion: result.promptVersion,
      model: result.model,
      source: result.source,
    });
    const storyboard = await saveStoryboard({
      userId,
      scriptId: script.id,
      storyboard: result.storyboard,
    });

    return ok({
      scriptId: script.id,
      storyboardId: storyboard.id,
      script: result.script,
      storyboard: result.storyboard,
      mock: result.source === "mock",
      retries: result.retries,
    });
  } catch (error) {
    return fail(error);
  }
}
