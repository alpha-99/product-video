/**
 * 科普线真实渲染（FR-KV-06 / FR-KV-13）。
 *
 * 与商品线的隔离点：这里 bundle 的是 remotion/knowledge.index.ts（独立 Root），
 * 复用同一套 bundle / renderMedia / 串行锁，但 Composition 与 props 都是科普契约。
 *
 * 流程：任务 → 分镜 → voice/timing.json（真实语音时长）→ 逐段音频转 data URL →
 * renderMedia 出 temp.mp4 → 原子 rename 到 knowledge/{userId}/{jobId}/out.mp4 →
 * markJobCompleted。任一步失败都写 failed + 可读原因，不做静默降级。
 *
 * 音频用 data URL 而非 staticFile：bundle 是跨任务复用的（缓存 serveUrl），
 * 若音频靠 public 目录，后提交的任务在已 bundle 的产物里找不到自己的音频。
 */
import { mkdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { getCompositions, renderMedia } from "@remotion/renderer";
import "../../lib/env";
import { KNOWLEDGE_COMPOSITION_ID, KNOWLEDGE_FPS } from "../../../remotion/knowledge/defaults";
import { getJob, getStoryboard, markJobCompleted, markJobFailed, markJobProcessing } from "./store";
import { fileStorage, resolveDataPath } from "../storage";
import { withRenderLock } from "../renderer";
import type { Scene } from "../../shared/knowledge.schema";
import type { KnowledgeVideoProps, SceneAudioClip } from "../../../remotion/knowledge/KnowledgeVideo";

const ROOT = process.cwd();
const RENDER_TIMEOUT_MS = Number(process.env.PV_KV_RENDER_TIMEOUT_MS ?? 10 * 60 * 1000);

const AUDIO_MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
};

/** 已知在渲染中的任务，保证同一 job 不会被并发触发两次（幂等）。 */
const inFlight = new Set<string>();

function log(event: string, payload: Record<string, unknown>): void {
  console.log(JSON.stringify({ level: "info", event, ...payload }));
}

// 科普入口独立 bundle；失败清空缓存以允许重试。
let knowledgeBundle: Promise<string> | undefined;
function getKnowledgeBundle(): Promise<string> {
  if (!knowledgeBundle) {
    knowledgeBundle = bundle({
      entryPoint: path.join(ROOT, "remotion", "knowledge.index.ts"),
      publicDir: path.join(ROOT, "public"),
      outDir: path.join(os.tmpdir(), `kv-remotion-${process.pid}`),
    }).catch((error: unknown) => {
      knowledgeBundle = undefined;
      throw error;
    });
  }
  return knowledgeBundle;
}

interface TimingFile {
  totalSec: number;
  scenes: Array<{ index: number; durationSec: number; audioPath: string }>;
}

function timingPath(userId: string, jobId: string): string {
  return `knowledge/${userId}/${jobId}/voice/timing.json`;
}

export function knowledgeVideoPath(userId: string, jobId: string): string {
  return `knowledge/${userId}/${jobId}/out.mp4`;
}

/** 读取配音时间轴；不存在或格式不对时返回 null（无配音，按分镜时长渲染）。 */
async function readTiming(userId: string, jobId: string): Promise<TimingFile | null> {
  try {
    const raw = await fileStorage.read(timingPath(userId, jobId));
    const parsed = JSON.parse(raw.toString("utf8")) as TimingFile;
    if (!Array.isArray(parsed?.scenes) || parsed.scenes.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 是否已有可用配音时间轴：重试时据此跳过已完成配音，避免同一段文本重复计费。 */
export async function hasVoiceTiming(userId: string, jobId: string): Promise<boolean> {
  return (await readTiming(userId, jobId)) !== null;
}

async function buildSceneAudio(
  timing: TimingFile | null,
  sceneCount: number
): Promise<SceneAudioClip[] | undefined> {
  if (!timing) return undefined;
  if (timing.scenes.length !== sceneCount) {
    // 时间轴与分镜数量不一致说明分镜在配音后被改过，宁可报错也不出音画错位的片。
    throw new Error(
      `配音时间轴与分镜场景数不一致（timing ${timing.scenes.length} 段 / 分镜 ${sceneCount} 段），请重新配音`
    );
  }
  const clips: SceneAudioClip[] = [];
  for (const scene of timing.scenes) {
    const ext = path.extname(scene.audioPath).toLowerCase();
    const mime = AUDIO_MIME[ext];
    if (!mime) throw new Error(`不支持的音频格式：${ext || "(无扩展名)"}`);
    const buffer = await fileStorage.read(scene.audioPath);
    clips.push({
      src: `data:${mime};base64,${buffer.toString("base64")}`,
      durationSec: scene.durationSec,
    });
  }
  return clips;
}

/** 组装渲染 props：分镜场景 + 真实语音 + 输出偏好。 */
async function buildProps(userId: string, jobId: string): Promise<KnowledgeVideoProps> {
  const job = await getJob(userId, jobId);
  if (!job) throw new Error("任务不存在");
  if (!job.storyboardId) throw new Error("任务未绑定分镜，无法渲染");

  const stored = await getStoryboard(userId, job.storyboardId);
  if (!stored) throw new Error("分镜不存在或无权访问");

  const scenes = stored.storyboard.scenes as Scene[];
  const timing = await readTiming(userId, jobId);
  const sceneAudio = await buildSceneAudio(timing, scenes.length);
  const style = (String(job.inputJson.style ?? "tech") === "minimal" ? "minimal" : "tech") as
    | "tech"
    | "minimal";

  const durationSec =
    sceneAudio?.reduce((sum, clip) => sum + clip.durationSec, 0) ??
    scenes.reduce((sum, scene) => sum + scene.durationSec, 0);

  return {
    title: stored.storyboard.title,
    scenes,
    fps: KNOWLEDGE_FPS,
    durationSec: Math.round(durationSec * 1000) / 1000,
    style,
    subtitle: job.subtitle,
    ...(sceneAudio ? { sceneAudio } : {}),
  };
}

/**
 * 渲染单个科普任务。幂等：同一 jobId 正在渲染时直接返回。
 * 失败会把任务标记 failed 并写入可读原因，绝不留下"已完成但没文件"的假状态。
 */
export async function renderKnowledgeJob(
  userId: string,
  jobId: string
): Promise<{ ok: boolean; outputPath?: string; error?: string }> {
  const key = `${userId}:${jobId}`;
  if (inFlight.has(key)) return { ok: false, error: "该任务正在渲染中" };
  inFlight.add(key);

  const tempDir = resolveDataPath(`renders/knowledge/${jobId}`);
  const tempVideo = path.join(tempDir, "out.mp4");
  const outputRel = knowledgeVideoPath(userId, jobId);
  const outputAbs = resolveDataPath(outputRel);

  try {
    const job = await getJob(userId, jobId);
    if (!job) throw new Error("任务不存在或无权访问");
    // 已完成且文件真实存在才算可跳过；老数据可能"completed 但没有文件"，需重渲。
    if (job.status === "completed" && job.outputPath) {
      const exists = await fileStorage.exists(job.outputPath);
      if (exists) return { ok: true, outputPath: job.outputPath };
    }

    await markJobProcessing(userId, jobId);
    const props = await buildProps(userId, jobId);

    await rm(tempDir, { recursive: true, force: true });
    await mkdir(tempDir, { recursive: true });

    const startedAt = Date.now();
    const serveUrl = await getKnowledgeBundle();
    // Remotion 的 props 类型是 Record<string, unknown>，结构化 props 需显式转换。
    const inputProps = props as unknown as Record<string, unknown>;
    const compositions = await getCompositions(serveUrl, { inputProps });
    const composition = compositions.find((c) => c.id === KNOWLEDGE_COMPOSITION_ID);
    if (!composition) throw new Error(`Composition 不存在: ${KNOWLEDGE_COMPOSITION_ID}`);

    // 与商品线共用串行锁：单机多任务并发会打爆 Chromium。
    await withRenderLock(() =>
      renderMedia({
        composition,
        serveUrl,
        codec: "h264",
        outputLocation: tempVideo,
        inputProps,
        timeoutInMilliseconds: RENDER_TIMEOUT_MS,
      })
    );

    await mkdir(path.dirname(outputAbs), { recursive: true });
    await rename(tempVideo, outputAbs);
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);

    await markJobCompleted(userId, jobId, outputRel);
    log("kv_render_completed", {
      userId,
      jobId,
      durationSec: props.durationSec,
      frames: composition.durationInFrames,
      voiced: Boolean(props.sceneAudio),
      elapsedMs: Date.now() - startedAt,
    });
    return { ok: true, outputPath: outputRel };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markJobFailed(userId, jobId, message);
    log_error("kv_render_failed", { userId, jobId, reason: message });
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    return { ok: false, error: message };
  } finally {
    inFlight.delete(key);
  }
}

function log_error(event: string, payload: Record<string, unknown>): void {
  console.error(JSON.stringify({ level: "error", event, ...payload }));
}

/** 是否已有同任务在渲染（供接口避免重复提交）。 */
export function isRendering(userId: string, jobId: string): boolean {
  return inFlight.has(`${userId}:${jobId}`);
}
