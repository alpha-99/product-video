/**
 * 配音落库公共函数（FR-KV-07/08）。
 *
 * 单条流程（POST /api/knowledge/voice）与批处理执行器必须走同一条路径，
 * 否则会出现"批量出的片没有 SRT / 计费口径不一致"这类只在一条路上复现的问题。
 *
 * 职责：调供应商 → attachVoice（写 voice_tracks，成本归因）→ SRT 落盘。
 * 供应商异常**不吞**：由调用方决定 503 还是把该条标 failed。
 */
import type { Storyboard } from "../../shared/knowledge.schema";
import type { TtsProvider, VoiceTrackResult } from "./tts";
import { attachVoice } from "./store";
import { getTtsProvider, buildSrt } from "./tts";
import { fileStorage } from "../storage";

export interface SynthesizeForJobInput {
  userId: string;
  jobId: string;
  storyboard: Storyboard;
  voice: string;
  speed: number;
  subtitle: boolean;
  /** 可注入供应商（测试用）；默认按 TTS_PROVIDER 环境变量选真实 provider。 */
  provider?: Pick<TtsProvider, "synthesize">;
}

export interface SynthesizeForJobResult extends VoiceTrackResult {
  /** 最终落盘的字幕文本（subtitle=false 时为空串）。 */
  srt: string;
}

export async function synthesizeForJob(
  input: SynthesizeForJobInput
): Promise<SynthesizeForJobResult> {
  const sceneTexts = input.storyboard.scenes.map((s) => s.text);
  const sceneDurations = input.storyboard.scenes.map((s) => s.durationSec);
  const provider = input.provider ?? getTtsProvider();

  const result = await provider.synthesize({
    text: sceneTexts.join(""),
    voiceId: input.voice,
    speed: input.speed,
    sceneTexts,
    sceneDurations,
    userId: input.userId,
    jobId: input.jobId,
  });

  await attachVoice(input.userId, input.jobId, result);

  // 优先用供应商真实时间戳生成的字幕；Mock/无时间戳时按场景均分兜底。
  const srt = input.subtitle
    ? result.srt ?? buildSrt(sceneTexts, sceneDurations, input.speed)
    : "";

  // 字幕落盘：下载接口按 subtitlePath 取文件（Mock 也写，保证下载链路不空转）。
  if (srt) {
    await fileStorage.save(Buffer.from(srt, "utf8"), result.subtitlePath);
  }

  return { ...result, srt };
}
