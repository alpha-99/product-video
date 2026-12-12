/**
 * 腾讯云语音合成（TTS）Provider —— 采购第三方 TTS 的落地实现（PRD §0.6 / FR-KV-07）。
 *
 * 为什么不用官方 SDK：项目基线坚持「零新增运行时依赖、密钥只在服务端」，
 * 云 API 3.0 的 TC3-HMAC-SHA256 签名用 node:crypto 三十行即可覆盖，
 * 比引入 tencentcloud-sdk-nodejs 更可控（体积、供应链、审计面）。
 *
 * 关键实现约束：
 *   1. **逐场景合成**：接口单次上限中文 150 字，且字幕需要场景级时间轴，
 *      因此按分镜场景调用，天然与 Sequence 对齐（不用事后切音频）。
 *   2. **真实时间戳**：EnableSubtitle=true 返回逐字 Begin/EndTime，
 *      字幕行由 srt.ts 合并而成，比按字数均分准确得多。
 *   3. **失败显式化**：供应商超时/限流/欠费/未开通一律抛 TtsProviderError，
 *      由 API 层转 503 明确提示（PRD §11：不得静默失败）。
 *   4. **成本归因**：provider + billedChars 由服务端记录（生成本次请求的字符数）。
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import process from "node:process";
import { fileStorage, toDataRelative } from "../storage";
import { findVoice, VOICE_OPTIONS } from "./voice-catalog";
import {
  buildSrtFromCues,
  mergeSubtitleEntries,
  splitTextByLimit,
  type RawSubtitleEntry,
} from "./srt";
import type {
  SceneAudio,
  SynthesizeParams,
  TtsProvider,
  VoiceTrackResult,
} from "./tts";

const DEFAULT_ENDPOINT = "https://tts.tencentcloudapi.com";
const DEFAULT_REGION = "ap-guangzhou";
const DEFAULT_TIMEOUT_MS = 20_000;
const SERVICE = "tts";
const API_VERSION = "2019-08-23";
const ACTION = "TextToVoice";
/** 单次请求上限：中文 150 汉字 / 英文 500 字母，取保守的中文口径。 */
const MAX_CHARS_PER_REQUEST = 150;
/** 仅对瞬时故障重试（与 AI 层策略一致：密钥/参数类错误重试无意义）。 */
const MAX_ATTEMPTS = 3;

export type TtsErrorCode =
  | "CONFIG_MISSING"
  | "AUTH_FAILED"
  | "QUOTA_EXCEEDED"
  | "RATE_LIMITED"
  | "TEXT_INVALID"
  | "NETWORK"
  | "UPSTREAM";

/** 供应商调用错误：retryable 决定是否继续消耗重试次数。 */
export class TtsProviderError extends Error {
  constructor(
    message: string,
    public readonly code: TtsErrorCode,
    public readonly retryable: boolean,
    public readonly upstreamCode?: string
  ) {
    super(message);
    this.name = "TtsProviderError";
  }
}

export interface TencentTtsConfig {
  secretId: string;
  secretKey: string;
  region: string;
  endpoint: string;
  /** 精品音色仅支持 8k/16k；换大模型音色时可调到 24k。 */
  sampleRate: 8000 | 16000 | 24000;
  codec: "mp3" | "wav";
  modelType: number;
  timeoutMs: number;
  /** voiceId → VoiceType，可由环境变量按音色覆盖。 */
  voiceTypeMap: Record<string, number>;
}

/** 读取配置：缺密钥直接抛不可重试错误，避免悄悄降级成 mock（PRD §11）。 */
export function readTencentTtsConfig(
  env: Record<string, string | undefined> = process.env
): TencentTtsConfig {
  const secretId = env.TENCENT_TTS_SECRET_ID?.trim();
  const secretKey = env.TENCENT_TTS_SECRET_KEY?.trim();
  if (!secretId || !secretKey) {
    throw new TtsProviderError(
      "未配置腾讯云 TTS 密钥：请设置 TENCENT_TTS_SECRET_ID / TENCENT_TTS_SECRET_KEY",
      "CONFIG_MISSING",
      false
    );
  }

  const sampleRateRaw = Number(env.TENCENT_TTS_SAMPLE_RATE ?? 16000);
  const sampleRate = ([8000, 16000, 24000] as const).includes(
    sampleRateRaw as 8000 | 16000 | 24000
  )
    ? (sampleRateRaw as 8000 | 16000 | 24000)
    : 16000;
  const codec = (env.TENCENT_TTS_CODEC ?? "mp3").trim().toLowerCase() === "wav" ? "wav" : "mp3";

  const voiceTypeMap: Record<string, number> = {};
  for (const voice of VOICE_OPTIONS) {
    const override = Number(env[voice.envKey] ?? "");
    voiceTypeMap[voice.id] =
      Number.isFinite(override) && override > 0 ? override : voice.tencentVoiceType;
  }

  const timeoutRaw = Number(env.TENCENT_TTS_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const modelTypeRaw = Number(env.TENCENT_TTS_MODEL_TYPE ?? 1);

  return {
    secretId,
    secretKey,
    region: env.TENCENT_TTS_REGION?.trim() || DEFAULT_REGION,
    endpoint: (env.TENCENT_TTS_ENDPOINT?.trim() || DEFAULT_ENDPOINT).replace(/\/+$/, ""),
    sampleRate,
    codec,
    modelType: Number.isFinite(modelTypeRaw) && modelTypeRaw > 0 ? modelTypeRaw : 1,
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw >= 1000 ? timeoutRaw : DEFAULT_TIMEOUT_MS,
    voiceTypeMap,
  };
}

// ---------------------------------------------------------------------------
// TC3-HMAC-SHA256 签名（云 API 3.0 公共参数）
// ---------------------------------------------------------------------------

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function hmac(key: string | Buffer, message: string): Buffer {
  return createHmac("sha256", key).update(message, "utf8").digest();
}

export interface Tc3SignInput {
  secretId: string;
  secretKey: string;
  host: string;
  action: string;
  version: string;
  region?: string;
  /** Unix 秒。 */
  timestamp: number;
  payload: string;
}

export interface Tc3SignResult {
  authorization: string;
  headers: Record<string, string>;
}

/**
 * 规范请求串（CanonicalRequest）。单独导出以便用官方文档示例做向量校验
 * （文档「签名方法 v3」给出 payload/canonical 的 SHA256 期望值）。
 */
export function buildCanonicalRequest(input: Tc3SignInput): string {
  const contentType = "application/json; charset=utf-8";
  const signedHeaders = "content-type;host;x-tc-action";
  return [
    "POST",
    "/",
    "",
    `content-type:${contentType}`,
    `host:${input.host}`,
    `x-tc-action:${input.action.toLowerCase()}`,
    "",
    signedHeaders,
    sha256Hex(input.payload),
  ].join("\n");
}

/**
 * 按腾讯云文档生成签名头。纯函数，便于单测与回归（时间戳由调用方注入）。
 * 规范请求固定 POST + 空 query，签名头为 content-type;host;x-tc-action，
 * 其中 action 取值按官方示例小写（文档「签名方法 v3」示例）。
 */
export function buildTc3Headers(input: Tc3SignInput): Tc3SignResult {
  const date = new Date(input.timestamp * 1000).toISOString().slice(0, 10);
  const contentType = "application/json; charset=utf-8";
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalRequest = buildCanonicalRequest(input);

  const credentialScope = `${date}/${SERVICE}/tc3_request`;
  const stringToSign = [
    "TC3-HMAC-SHA256",
    String(input.timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const secretDate = hmac(`TC3${input.secretKey}`, date);
  const secretService = hmac(secretDate, SERVICE);
  const secretSigning = hmac(secretService, "tc3_request");
  const signature = createHmac("sha256", secretSigning).update(stringToSign, "utf8").digest("hex");

  const headers: Record<string, string> = {
    "content-type": contentType,
    host: input.host,
    "x-tc-action": input.action,
    "x-tc-version": input.version,
    "x-tc-timestamp": String(input.timestamp),
  };
  if (input.region) headers["x-tc-region"] = input.region;

  return {
    authorization:
      `TC3-HMAC-SHA256 Credential=${input.secretId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    headers,
  };
}

// ---------------------------------------------------------------------------
// 响应解析与音频处理
// ---------------------------------------------------------------------------

interface TencentSubtitle {
  BeginTime?: number;
  EndTime?: number;
  Text?: string;
  BeginIndex?: number;
  EndIndex?: number;
}

interface TencentTtsResponse {
  Response?: {
    Audio?: string;
    SessionId?: string;
    Subtitles?: TencentSubtitle[];
    Error?: { Code?: string; Message?: string };
    RequestId?: string;
  };
}

/** 业务错误码 → 是否值得重试。 */
function classifyError(code: string): { retryable: boolean; mapped: TtsErrorCode } {
  if (code.startsWith("InternalError")) return { retryable: true, mapped: "UPSTREAM" };
  if (code.startsWith("LimitExceeded") || code === "RequestLimitExceeded") {
    return { retryable: true, mapped: "RATE_LIMITED" };
  }
  if (code.startsWith("AuthFailure") || code === "UnsupportedOperation.AuthorizationExpired") {
    return { retryable: false, mapped: "AUTH_FAILED" };
  }
  if (
    code === "UnsupportedOperation.NoFreeAccount" ||
    code === "UnsupportedOperation.PkgExhausted" ||
    code === "UnsupportedOperation.AccountArrears"
  ) {
    return { retryable: false, mapped: "QUOTA_EXCEEDED" };
  }
  if (code.startsWith("InvalidParameter")) return { retryable: false, mapped: "TEXT_INVALID" };
  return { retryable: false, mapped: "UPSTREAM" };
}

const FRIENDLY: Record<TtsErrorCode, string> = {
  CONFIG_MISSING: "配音服务未配置密钥，请联系管理员",
  AUTH_FAILED:
    "配音服务鉴权失败：密钥无效，或该账号未被授予「语音合成(tts)」权限。请在访问管理为用户关联策略 QcloudTTSFullAccess（覆盖 tts:TextToVoice）",
  QUOTA_EXCEEDED: "配音服务资源包已用尽或账号欠费，请充值后重试",
  RATE_LIMITED: "配音请求过于频繁，请稍后重试",
  TEXT_INVALID: "配音文本包含无法合成的内容，请检查分镜文案",
  NETWORK: "配音服务网络请求失败，请稍后重试",
  UPSTREAM: "配音服务暂时不可用，请稍后重试",
};

function friendlyMessage(code: TtsErrorCode, detail?: string): string {
  const base = FRIENDLY[code] ?? FRIENDLY.UPSTREAM;
  return detail ? `${base}（${detail}）` : base;
}

/**
 * 去掉 MP3 的 ID3v2 头：多段音频字节级拼接时，若每段都带 ID3 头，
 * 解码器会把后续 ID3 当噪声。剥头后可安全按帧拼接。
 */
export function stripId3v2(buffer: Buffer): Buffer {
  if (buffer.length >= 10 && buffer.toString("latin1", 0, 3) === "ID3") {
    const size =
      ((buffer[6] & 0x7f) << 21) |
      ((buffer[7] & 0x7f) << 14) |
      ((buffer[8] & 0x7f) << 7) |
      (buffer[9] & 0x7f);
    const footer = (buffer[5] & 0x10) !== 0 ? 10 : 0;
    const end = 10 + size + footer;
    if (end > 0 && end <= buffer.length) return buffer.subarray(end);
  }
  return buffer;
}

/** 应用语速（0.6–1.4）→ 腾讯云 Speed（-2≈0.6x、0≈1x、2≈1.5x），线性换算后钳制。 */
export function toTencentSpeed(speed: number): number {
  const mapped = (Math.min(Math.max(speed, 0.6), 1.4) - 1) * 5;
  return Math.round(Math.min(Math.max(mapped, -2), 6) * 100) / 100;
}

export interface TencentTtsDeps {
  fetchImpl: typeof fetch;
  save: (data: Buffer, relativePath: string) => Promise<string>;
  now: () => Date;
  sessionId: () => string;
}

export interface TencentTtsOptions {
  /** 单次请求失败后的等待基数（毫秒），仅重试瞬时故障。 */
  retryDelayMs?: number;
}

export class TencentTtsProvider implements TtsProvider {
  readonly id = "tencent-tts";

  constructor(
    private readonly config: TencentTtsConfig,
    private readonly deps: TencentTtsDeps = {
      fetchImpl: fetch,
      save: (data, relativePath) => fileStorage.save(data, relativePath),
      now: () => new Date(),
      sessionId: () => randomUUID(),
    },
    private readonly options: TencentTtsOptions = {}
  ) {}

  async synthesize(params: SynthesizeParams): Promise<VoiceTrackResult> {
    const scenes = params.sceneTexts.length ? params.sceneTexts : [params.text];
    const voice = findVoice(params.voiceId);
    const voiceType = this.config.voiceTypeMap[voice.id] ?? voice.tencentVoiceType;
    const speed = toTencentSpeed(params.speed);
    const warnings: string[] = [];

    const dir = toDataRelative("knowledge", params.userId, params.jobId);
    const sceneAudio: SceneAudio[] = [];
    const cues: Array<{ startMs: number; endMs: number; text: string }> = [];
    const combined: Buffer[] = [];
    let offsetMs = 0;
    let billedChars = 0;
    let subtitleSupported = true;

    for (let i = 0; i < scenes.length; i++) {
      const sceneText = scenes[i] ?? "";
      if (!sceneText.trim()) {
        sceneAudio.push({ index: i, audioPath: "", durationSec: 0 });
        continue;
      }

      const chunks = splitTextByLimit(sceneText, MAX_CHARS_PER_REQUEST);
      const sceneBuffers: Buffer[] = [];
      const sceneEntries: RawSubtitleEntry[] = [];
      let sceneMs = 0;

      for (const chunk of chunks) {
        const result = await this.request(chunk, voiceType, speed, params);
        billedChars += Array.from(chunk).length;
        const audio = stripId3v2(result.audio);
        sceneBuffers.push(audio);
        combined.push(audio);

        if (result.subtitles.length) {
          for (const entry of result.subtitles) {
            sceneEntries.push({
              beginMs: entry.beginMs + sceneMs,
              endMs: entry.endMs + sceneMs,
              text: entry.text,
            });
          }
          sceneMs += result.durationMs;
        } else {
          subtitleSupported = false;
          // 无时间戳时按字数估算该段时长（中文约 5 字/秒）。
          sceneMs += Math.max(
            600,
            Math.round((Array.from(chunk).length / 5) * 1000 / params.speed)
          );
        }
      }

      // 供应商未给时间戳时按字数估算（中文约 5 字/秒），并显式提示。
      if (!sceneEntries.length) {
        const estimatedMs = Math.max(600, Math.round((Array.from(sceneText).length / 5) * 1000 / params.speed));
        sceneEntries.push({ beginMs: 0, endMs: estimatedMs, text: sceneText });
        sceneMs = estimatedMs;
        subtitleSupported = false;
      }

      for (const cue of mergeSubtitleEntries(sceneEntries)) {
        cues.push({
          startMs: cue.startMs + offsetMs,
          endMs: cue.endMs + offsetMs,
          text: cue.text,
        });
      }
      offsetMs += sceneMs;

      const audioPath = toDataRelative(dir, "voice", `scene-${i + 1}.${this.config.codec}`);
      await this.deps.save(Buffer.concat(sceneBuffers), audioPath);
      sceneAudio.push({ index: i, audioPath, durationSec: round3(sceneMs / 1000) });
    }

    if (!subtitleSupported) {
      warnings.push("供应商未返回时间戳，字幕已按字数估算，建议核对音画对齐");
    }

    const audioPath = toDataRelative(dir, `voice.${this.config.codec}`);
    await this.deps.save(Buffer.concat(combined), audioPath);

    const srt = buildSrtFromCues(cues);
    const subtitlePath = toDataRelative(dir, "subtitle.srt");
    await this.deps.save(Buffer.from(srt, "utf8"), subtitlePath);

    const totalSec = round3(offsetMs / 1000);
    const timingPath = toDataRelative(dir, "voice", "timing.json");
    await this.deps.save(
      Buffer.from(
        JSON.stringify(
          {
            provider: this.id,
            voiceId: voice.id,
            voiceType,
            speed: params.speed,
            tencentSpeed: speed,
            sampleRate: this.config.sampleRate,
            totalSec,
            scenes: sceneAudio.map((scene) => ({
              index: scene.index,
              durationSec: scene.durationSec,
              audioPath: scene.audioPath,
            })),
          },
          null,
          2
        ),
        "utf8"
      ),
      timingPath
    );

    return {
      provider: this.id,
      voiceId: voice.id,
      voice: voice.name,
      speed: params.speed,
      audioPath,
      subtitlePath,
      billedChars,
      alignmentErrorSec: alignmentError(sceneAudio, params.sceneDurations),
      mock: false,
      srt,
      sceneAudio,
      timingPath,
      warnings,
    };
  }

  /** 单次 TextToVoice，按瞬时故障重试 ≤ MAX_ATTEMPTS。 */
  private async request(
    text: string,
    voiceType: number,
    speed: number,
    params: SynthesizeParams
  ): Promise<{ audio: Buffer; subtitles: RawSubtitleEntry[]; durationMs: number }> {
    const payload = JSON.stringify({
      Text: text,
      SessionId: this.deps.sessionId(),
      VoiceType: voiceType,
      Speed: speed,
      Volume: 0,
      ModelType: this.config.modelType,
      PrimaryLanguage: 1,
      SampleRate: this.config.sampleRate,
      Codec: this.config.codec,
      EnableSubtitle: true,
    });

    let lastError: TtsProviderError | undefined;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const parsed = await this.send(payload);
        const audio = Buffer.from(parsed.audio, "base64");
        if (!audio.length) {
          throw new TtsProviderError(friendlyMessage("UPSTREAM", "返回音频为空"), "UPSTREAM", true);
        }
        return {
          audio,
          subtitles: parsed.subtitles,
          durationMs: parsed.durationMs,
        };
      } catch (error) {
        const err = error instanceof TtsProviderError
          ? error
          : new TtsProviderError(friendlyMessage("NETWORK", errorText(error)), "NETWORK", true);
        lastError = err;
        if (!err.retryable || attempt === MAX_ATTEMPTS) break;
        await delay((this.options.retryDelayMs ?? 400) * attempt);
      }
    }
    throw lastError ?? new TtsProviderError(friendlyMessage("UPSTREAM"), "UPSTREAM", false);
  }

  private async send(payload: string): Promise<{
    audio: string;
    subtitles: RawSubtitleEntry[];
    durationMs: number;
  }> {
    const host = new URL(this.config.endpoint).host;
    const timestamp = Math.floor(this.deps.now().getTime() / 1000);
    const signed = buildTc3Headers({
      secretId: this.config.secretId,
      secretKey: this.config.secretKey,
      host,
      action: ACTION,
      version: API_VERSION,
      region: this.config.region,
      timestamp,
      payload,
    });

    let response: Response;
    try {
      response = await this.deps.fetchImpl(this.config.endpoint, {
        method: "POST",
        // host 由 undici 按 URL 自动写入，显式传入会被忽略，故不放进头部。
        headers: omitHost({ ...signed.headers, authorization: signed.authorization }),
        body: payload,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      throw new TtsProviderError(friendlyMessage("NETWORK", errorText(error)), "NETWORK", true);
    }

    if (!response.ok) {
      const detail = await readBodySnippet(response);
      const retryable = response.status === 429 || response.status >= 500;
      throw new TtsProviderError(
        friendlyMessage(response.status === 429 ? "RATE_LIMITED" : "UPSTREAM", `HTTP ${response.status}${detail ? ` ${detail}` : ""}`),
        response.status === 429 ? "RATE_LIMITED" : "UPSTREAM",
        retryable
      );
    }

    let body: TencentTtsResponse;
    try {
      body = (await response.json()) as TencentTtsResponse;
    } catch {
      throw new TtsProviderError(friendlyMessage("UPSTREAM", "响应不是合法 JSON"), "UPSTREAM", true);
    }

    const payloadBody = body.Response;
    if (!payloadBody) {
      throw new TtsProviderError(friendlyMessage("UPSTREAM", "响应缺少 Response"), "UPSTREAM", true);
    }
    if (payloadBody.Error?.Code) {
      const code = payloadBody.Error.Code;
      const { retryable, mapped } = classifyError(code);
      throw new TtsProviderError(
        friendlyMessage(mapped, `${code} ${payloadBody.Error.Message ?? ""}`.trim()),
        mapped,
        retryable,
        code
      );
    }
    if (!payloadBody.Audio) {
      throw new TtsProviderError(friendlyMessage("UPSTREAM", "响应缺少音频"), "UPSTREAM", true);
    }

    const subtitles: RawSubtitleEntry[] = (payloadBody.Subtitles ?? []).map((item) => ({
      beginMs: Number(item.BeginTime ?? 0),
      endMs: Number(item.EndTime ?? 0),
      text: String(item.Text ?? ""),
    }));
    const lastEnd = subtitles.reduce((max, item) => Math.max(max, item.endMs), 0);

    return {
      audio: payloadBody.Audio,
      subtitles,
      durationMs: lastEnd,
    };
  }
}

function omitHost(headers: Record<string, string>): Record<string, string> {
  const { host: _host, ...rest } = headers;
  void _host;
  return rest;
}

function alignmentError(sceneAudio: SceneAudio[], expected?: number[]): number {
  if (!expected?.length) return 0;
  let max = 0;
  sceneAudio.forEach((scene, i) => {
    const target = expected[i];
    if (typeof target === "number" && target > 0 && scene.durationSec > 0) {
      max = Math.max(max, Math.abs(scene.durationSec - target));
    }
  });
  return round3(max);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readBodySnippet(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.replace(/\s+/g, " ").slice(0, 160);
  } catch {
    return "";
  }
}
