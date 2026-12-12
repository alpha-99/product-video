/**
 * TTS 配置自检：不依赖数据库，验证「密钥 → 签名 → 真实合成 → 落盘」四步。
 *
 *   npm run tts:check                     # 用默认文本、默认音色合成一次
 *   npm run tts:check -- --voice male-calm --text "为什么天空是蓝色的？"
 *
 * 用途：填入腾讯云密钥后先跑一遍，确认 CAM 权限、资源包与音色 ID 都可用，
 * 避免在创作流程里才报 503。合成产物落在 STORAGE_ROOT/knowledge/tts-check 下，
 * 可直接打开试听。注意：会产生按量的合成费用（一条 30 秒脚本约百字量级）。
 */
import process from "node:process";
import "../src/lib/env";
import { resolveDataPath } from "../src/lib/storage";
import { getTtsProvider, isTtsConfigured } from "../src/lib/knowledge/tts";
import { TtsProviderError } from "../src/lib/knowledge/tencent-tts";

const DEFAULT_TEXT = "天空之所以是蓝色的，是因为阳光中的蓝光更容易被空气分子散射。";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function mask(value: string): string {
  if (value.length <= 10) return "***";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

async function main(): Promise<void> {
  const voiceId = arg("voice") ?? "female-warm";
  const text = arg("text") ?? DEFAULT_TEXT;

  const providerId = (process.env.TTS_PROVIDER ?? "mock").trim().toLowerCase();
  const hasCreds = Boolean(
    process.env.TENCENT_TTS_SECRET_ID?.trim() && process.env.TENCENT_TTS_SECRET_KEY?.trim()
  );
  const mode =
    providerId === "tencent"
      ? hasCreds
        ? "真实配音"
        : "配置不完整：密钥缺失会直接报错，不会自动降级"
      : "mock 演示音轨（未接真实配音）";

  console.log("TTS 自检");
  console.log(`  provider      : ${providerId}`);
  console.log(`  secretId      : ${process.env.TENCENT_TTS_SECRET_ID ? mask(process.env.TENCENT_TTS_SECRET_ID) : "(未设置)"}`);
  console.log(`  secretKey     : ${process.env.TENCENT_TTS_SECRET_KEY ? "已设置" : "(未设置)"}`);
  console.log(`  region        : ${process.env.TENCENT_TTS_REGION ?? "ap-guangzhou（默认）"}`);
  console.log(`  sampleRate    : ${process.env.TENCENT_TTS_SAMPLE_RATE ?? "16000（默认）"}`);
  console.log(`  voice         : ${voiceId}`);
  console.log(`  mode          : ${mode}`);
  console.log(`  configured    : ${isTtsConfigured() ? "是" : "否"}`);

  const provider = getTtsProvider();
  const startedAt = Date.now();
  const result = await provider.synthesize({
    text,
    voiceId,
    speed: 1,
    sceneTexts: [text],
    userId: "tts-check",
    jobId: `check-${startedAt}`,
  });
  const elapsed = Date.now() - startedAt;

  console.log("");
  console.log(`✓ 合成完成（${elapsed}ms）`);
  console.log(`  provider      : ${result.provider}`);
  console.log(`  voice         : ${result.voice} (${result.voiceId})`);
  console.log(`  billedChars   : ${result.billedChars}`);
  console.log(`  mock          : ${result.mock ? "是（未产生真实音频）" : "否"}`);
  console.log(`  audio         : ${resolveDataPath(result.audioPath)}`);
  console.log(`  subtitle      : ${resolveDataPath(result.subtitlePath)}`);
  if (result.sceneAudio?.length) {
    console.log(`  sceneAudio    : ${result.sceneAudio.length} 段，首段 ${result.sceneAudio[0].durationSec}s`);
  }
  for (const warning of result.warnings ?? []) console.log(`  ⚠ ${warning}`);
  if (result.srt) console.log(`  srt 首行      : ${result.srt.split("\n").slice(0, 3).join(" | ")}`);
}

main().catch((error) => {
  if (error instanceof TtsProviderError) {
    console.error(`✗ ${error.message}`);
    console.error(`  code=${error.code} retryable=${error.retryable}${error.upstreamCode ? ` upstream=${error.upstreamCode}` : ""}`);
    if (error.code === "AUTH_FAILED") {
      console.error("");
      console.error("  排查顺序：");
      console.error("  1) 控制台 → 访问管理 → 用户 → 选中该密钥所属用户 → 关联策略 QcloudTTSFullAccess");
      console.error("     （语音合成是「操作级」授权，策略里若限定了 resource 会被判无权限，需用 resource:* 的预设策略）");
      console.error("  2) 确认语音合成服务已在控制台开通（未开通时同样报无权限）");
      console.error("  3) 确认密钥未被禁用、且不是临时密钥（临时密钥需另带 Token）");
    }
  } else {
    console.error(`✗ ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  }
  process.exit(1);
});
