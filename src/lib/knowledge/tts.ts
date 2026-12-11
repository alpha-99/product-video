/**
 * TTS 采购抽象层（PRD §0.6 / FR-KV-07 / R-07）。
 *
 * 决策：采购第三方 TTS（不自建），具体供应商待联调前定案。
 * 因此这里定义统一 TtsProvider 接口 + 确定性 MockProvider（无 key 默认），
 * 供应商一旦确定只需实现接口并注册，不改分镜契约、不改 API、不改前端。
 *
 * 记录 provider / billed_chars 支撑成本归因与供应商切换（写 voice_tracks）。
 * 音色白名单为授权音色，UI 不展示单价（服务端定价，避免客户端篡改）。
 */
import process from "node:process";

export interface VoiceOption {
  id: string;
  name: string;
  desc: string;
  tone: string;
}

/** 授权音色白名单（3 个，对应 Step 3 音色卡）。 */
export const VOICE_OPTIONS: VoiceOption[] = [
  { id: "female-warm", name: "知性女声", desc: "普通话 · 授权音色", tone: "var(--gold)" },
  { id: "male-calm", name: "沉稳男声", desc: "普通话 · 授权音色", tone: "var(--brand)" },
  { id: "female-bright", name: "亲和女声", desc: "普通话 · 授权音色", tone: "var(--info)" },
];

export function isVoiceId(id: string): boolean {
  return VOICE_OPTIONS.some((v) => v.id === id);
}

export interface SynthesizeParams {
  text: string;
  voiceId: string;
  speed: number;
  /** 场景文本数组，用于生成字幕时间轴（FR-KV-08）。 */
  sceneTexts: string[];
  userId: string;
  jobId: string;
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
    const voice = VOICE_OPTIONS.find((v) => v.id === params.voiceId) ?? VOICE_OPTIONS[0];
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

/**
 * 供应商工厂：读取 TTS_PROVIDER 环境变量。
 * 未配置 / 配置为 mock → MockTtsProvider；
 * 未来接入真实供应商时，在此 switch 中新增 case，实现 TtsProvider 接口即可。
 */
export function getTtsProvider(
  env: Record<string, string | undefined> = process.env
): TtsProvider {
  const id = (env.TTS_PROVIDER ?? "mock").trim().toLowerCase();
  switch (id) {
    case "mock":
    default:
      return new MockTtsProvider();
  }
}

/** 生成 SRT 字幕内容（按场景文本均分时长，FR-KV-08）。 */
export function buildSrt(
  sceneTexts: string[],
  perSceneSec: number[],
  speed: number
): string {
  let cursor = 0;
  return sceneTexts
    .map((text, i) => {
      const dur = (perSceneSec[i] ?? 5) / speed;
      const start = cursor;
      const end = cursor + dur;
      cursor = end;
      return `${i + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${text}\n`;
    })
    .join("\n");
}

function formatSrtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = String(Math.floor(ms / 3_600_000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0");
  const mm = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${mm}`;
}
