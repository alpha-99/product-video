/**
 * POST /api/knowledge/voice —— 配音合成（FR-KV-07/08，采购 TTS 抽象层）。
 *
 * 服务端定价/计费：billed_chars 由服务端按文本计算，客户端无法篡改。
 * 生成 SRT 字幕轨道（按场景分句打时间轴），记录 provider 供成本归因。
 */
import type { NextRequest } from "next/server";
import { ok, fail } from "../../../../lib/api-response";
import { RenderRequestSchema } from "../../../../shared/knowledge.schema";
import { getStoryboard, createJob } from "../../../../lib/knowledge/store";
import { isVoiceId } from "../../../../lib/knowledge/tts";
import { synthesizeForJob } from "../../../../lib/knowledge/voice";
import { TtsProviderError } from "../../../../lib/knowledge/tencent-tts";
import { requireUser } from "../_shared";
import { errors } from "../../../../lib/errors";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const userId = requireUser(request);
    const body = RenderRequestSchema.parse(await request.json());
    const stored = await getStoryboard(userId, body.storyboardId);
    if (!stored) throw errors.notFound("分镜不存在或无权访问");
    if (!isVoiceId(body.voice)) throw errors.validation("音色不在授权白名单", { voice: "无效音色" });

    // 音轨绑定到一个承载任务（幂等：同一 idempotencyKey 复用），供成本归因与下载鉴权。
    const { job } = await createJob({
      userId,
      scriptId: stored.scriptId,
      storyboardId: stored.id,
      batchId: null,
      inputJson: { topic: stored.storyboard.title },
      idempotencyKey: body.idempotencyKey,
      voice: body.voice,
      speed: body.speed,
      subtitle: body.subtitle,
    });

    // 合成 + 计费 + SRT 落盘统一走 synthesizeForJob，与批处理执行器同一条路径。
    const result = await synthesizeForJob({
      userId,
      jobId: job.id,
      storyboard: stored.storyboard,
      voice: body.voice,
      speed: body.speed,
      subtitle: body.subtitle,
    });

    return ok({
      provider: result.provider,
      voice: result.voice,
      voiceId: result.voiceId,
      speed: result.speed,
      billedChars: result.billedChars,
      alignmentErrorSec: result.alignmentErrorSec,
      audioPath: result.audioPath,
      subtitlePath: result.subtitlePath,
      srt: result.srt,
      mock: result.mock,
      sceneAudio: result.sceneAudio ?? [],
      timingPath: result.timingPath ?? null,
      warnings: result.warnings ?? [],
    });
  } catch (error) {
    // 供应商故障必须显式提示（PRD §11），不静默降级为无声或 mock。
    if (error instanceof TtsProviderError) {
      return fail(
        errors.aiUnavailable(
          error.message,
          error.code === "RATE_LIMITED" || error.code === "UPSTREAM" ? 3000 : undefined
        )
      );
    }
    return fail(error);
  }
}
