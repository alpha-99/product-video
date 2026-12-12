/**
 * TTS 采购抽象层（PRD §0.6 / FR-KV-07 / R-07）。
 *
 * 决策：采购第三方 TTS（不自建）。这里定义统一 TtsProvider 接口 + 确定性
 * MockProvider（无 key 默认），以及真实供应商（腾讯云）的工厂入口。
 * 供应商切换只改 getTtsProvider 的 case 与环境变量，不改分镜契约、不改 API、不改前端。
 *
 * 记录 provider / billed_chars 支撑成本归因与供应商切换（写 voice_tracks）。
 * 音色白名单见 voice-catalog.ts，UI 不展示单价（服务端定价，避免客户端篡改）。
 */
import process from "node:process";
import { VOICE_OPTIONS, findVoice, isVoiceId } from "./voice-catalog";
import { buildSrt } from "./srt";
import { TencentTtsProvider, readTencentTtsConfig } from "./tencent-tts";

export type { VoiceOption } from "./voice-catalog";
export { VOICE_OPTIONS, isVoiceId };
export { buildSrt, formatSrtTime, formatSrtTimestamp } from "./srt";

export interface SynthesizeParams {
  text: string;
  voiceId: string;
  speed: number;
  /** 场景文本数组，用于生成字幕时间轴（FR-KV-08）。 */
  sceneTexts: string[];
  /** 分镜每场景时长（秒），用于计算音画对齐误差（FR-KV-07 验收）。 */
  sceneDurations?: number[];
  userId: string;
  jobId: string;
}

/** 场景级音轨：渲染层按 Sequence 直接挂载，避免切音频。 */
export interface SceneAudio {
  index: number;
  audioPath: string;
  durationSec: number;
}

export interface VoiceTrackResult {
  provider: string;
  voiceId: string;
  voice: string;
  speed: number;
  audioPath: string;
  subtitlePath: string;
  /** 计费字符数（按量计费归因）。 */
  billedChars: number;
  /** 每场景时长与音轨对齐结果（FR-KV-07 验收：误差 ≤0.5s）。 */
  alignmentErrorSec: number;
  mock: boolean;
  /** 真实时间戳生成的字幕内容；缺省时由 API 层按场景均分兜底。 */
  srt?: string;
  /** 逐场景音频（真实供应商返回）。 */
  sceneAudio?: SceneAudio[];
  /** 配音时间轴元数据文件（供渲染层对齐）。 */
  timingPath?: string;
  /** 需要显式告知用户的降级信息（如供应商未返回时间戳）。 */
  warnings?: string[];
}

export interface TtsProvider {
  readonly id: string;
  synthesize(params: SynthesizeParams): Promise<VoiceTrackResult>;
}

/**
 * 确定性 Mock Provider：无外部依赖时产出合法的音轨元数据。
 * 不生成真实音频文件，仅在路径与计费字段上给出可演示的稳定值。
 */
export class MockTtsProvider implements TtsProvider {
  readonly id = "mock-tts";

  async synthesize(params: SynthesizeParams): Promise<VoiceTrackResult> {
    const voice = findVoice(params.voiceId);
    const billedChars = Array.from(params.text).length;
    return {
      provider: this.id,
      voiceId: voice.id,
      voice: voice.name,
      speed: params.speed,
      // 路径遵循存储约定：私有目录，下载走鉴权接口（FR-KV-13）。
      audioPath: `knowledge/${params.userId}/${params.jobId}/voice.mp3`,
      subtitlePath: `knowledge/${params.userId}/${params.jobId}/subtitle.srt`,
      billedChars,
      alignmentErrorSec: 0.3,
      mock: true,
    };
  }
}

/** 当前配置下是否已具备真实配音能力（供 UI/健康检查展示）。 */
export function isTtsConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return (
    (env.TTS_PROVIDER ?? "mock").trim().toLowerCase() === "tencent" &&
    Boolean(env.TENCENT_TTS_SECRET_ID?.trim() && env.TENCENT_TTS_SECRET_KEY?.trim())
  );
}

/**
 * 供应商工厂：读取 TTS_PROVIDER 环境变量。
 *   mock    → MockTtsProvider（默认，无外部依赖）
 *   tencent → 腾讯云语音合成（需 TENCENT_TTS_SECRET_ID/KEY）
 * 配置缺失时抛 TtsProviderError（CONFIG_MISSING），由 API 层转明确 503，
 * 不静默降级成 mock —— 否则用户会以为已经出了真配音（PRD §11）。
 */
export function getTtsProvider(
  env: Record<string, string | undefined> = process.env
): TtsProvider {
  const id = (env.TTS_PROVIDER ?? "mock").trim().toLowerCase();
  switch (id) {
    case "tencent":
      return new TencentTtsProvider(readTencentTtsConfig(env));
    case "mock":
    default:
      return new MockTtsProvider();
  }
}
