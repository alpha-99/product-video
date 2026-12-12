/**
 * 批处理执行器（FR-KV-10/11，P1-7）。
 *
 * 一个批次 = N 个主题，逐条执行「生成 → 闸口 → 配音 → 渲染」，串行不并发：
 * 渲染本身就有全局串行锁，TTS 也没必要并发抢配额；串行还能让进度按主题顺序可见。
 *
 * 四条硬约束（缺一条这个功能就是演示玩具）：
 * 1. **失败隔离**：单条异常只影响该条，后续主题照跑，异常原因写回该条。
 * 2. **闸口不绕过**：命中 needsCheck/low 的条停下来标 reviewing，等人工确认；
 *    绝不为了"批量出片率"自动确认（FR-KV-06 / R-06 红线）。
 * 3. **逐条回写**：每跑完一条就重算批次 succeeded/failed 并落库，
 *    而不是等整批结束才写一次（否则中途崩溃就全丢）。
 * 4. **可重入**：幂等键 `batch:{batchId}:{index}` 固定，同一批次重复执行不会
 *    重复建任务、不重复计费；已完成条直接跳过；已成功的配音不重配。
 *
 * 触发方式：提交接口创建批次后异步启动；进程重启导致中断时，
 * 由 POST /api/knowledge/batch/[id]/run 续跑（未完成项，不重置 attempt）。
 */
import type { GenerationResult } from "./ai";
import type { TtsProvider, VoiceTrackResult } from "./tts";
import { generateKnowledge } from "./ai";
import { evaluateGate } from "./gate";
import { synthesizeForJob } from "./voice";
import { getTtsProvider } from "./tts";
import { isVoiceId } from "./voice-catalog";
import { renderKnowledgeJob, hasVoiceTiming } from "./render";
import {
  attachStoryboard,
  createJob,
  getBatch,
  getJob,
  getStoryboard,
  listJobsByBatch,
  markJobCompleted,
  markJobFailed,
  markJobReviewing,
  saveScript,
  saveStoryboard,
  updateBatch,
} from "./store";
import type { StoredBatch, StoredJob } from "./store";

export type BatchItemStatus = "completed" | "failed" | "reviewing" | "cancelled" | "pending";

export interface BatchItemResult {
  index: number;
  jobId: string;
  status: BatchItemStatus;
  reason: string;
}

export interface BatchRunSummary {
  batchId: string;
  total: number;
  succeeded: number;
  failed: number;
  reviewing: number;
  status: string;
  items: BatchItemResult[];
}

/** 可注入依赖：默认全用真实实现，测试传假实现即可跑完整管线而不出片。 */
export interface BatchRunDeps {
  generate: (input: BatchTopicInput) => Promise<GenerationResult>;
  tts: () => Pick<TtsProvider, "synthesize">;
  render: (
    userId: string,
    jobId: string
  ) => Promise<{ ok: boolean; outputPath?: string; error?: string }>;
  hasVoice: (userId: string, jobId: string) => Promise<boolean>;
}

export interface BatchTopicInput {
  topic: string;
  duration: 15 | 30;
  audience: string;
  style: string;
}

interface BatchConfig {
  duration: 15 | 30;
  audience: string;
  style: string;
  voice: string;
  speed: number;
  subtitle: boolean;
}

function log(event: string, payload: Record<string, unknown>): void {
  console.log(JSON.stringify({ level: "info", event, ...payload }));
}

function readConfig(raw: Record<string, unknown>): BatchConfig {
  const voiceRaw = String(raw.voice ?? "female-warm");
  return {
    duration: Number(raw.duration) === 15 ? 15 : 30,
    audience: String(raw.audience ?? "general"),
    style: String(raw.style ?? "tech"),
    // 音色走白名单：配置里写了非法值就回落默认，不让一个脏参数把整批打挂。
    voice: isVoiceId(voiceRaw) ? voiceRaw : "female-warm",
    speed: Number.isFinite(Number(raw.speed)) && Number(raw.speed) > 0 ? Number(raw.speed) : 1,
    subtitle: raw.subtitle !== false,
  };
}

function failureReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const realDeps: BatchRunDeps = {
  generate: (input) => generateKnowledge(input),
  // TTS 工厂是惰性的：getTtsProvider 只在真正合成时才读密钥，模块加载期安全。
  tts: () => getTtsProvider(),
  render: (userId, jobId) => renderKnowledgeJob(userId, jobId),
  hasVoice: (userId, jobId) => hasVoiceTiming(userId, jobId),
};

// ---------------------------------------------------------------------------
// 进程内调度：同一批次不并发跑两遍；批次之间串行排队（避免 N 个批次同时抢 CPU）
// ---------------------------------------------------------------------------

const running = new Map<string, Promise<BatchRunSummary>>();
let queue: Promise<void> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  // 前序任务失败不能把队列卡死：无论成败都推进队列。
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export function isBatchRunning(userId: string, batchId: string): boolean {
  return running.has(`${userId}:${batchId}`);
}

export interface RunBatchOptions {
  /**
   * 只跑这些序号（1-based）。缺省=跑该批次所有未完成项。
   * 重试接口用它把范围精确限制到"失败/待核验"的那几条。
   */
  onlyIndexes?: number[];
  deps?: Partial<BatchRunDeps>;
}

/**
 * 执行一个批次（幂等：同批次已在跑时直接复用同一 Promise）。
 * 返回汇总结果；不抛异常（异常在内部按条隔离并写回状态）。
 */
export async function runBatch(
  userId: string,
  batchId: string,
  options: RunBatchOptions = {}
): Promise<BatchRunSummary> {
  const key = `${userId}:${batchId}`;
  const existing = running.get(key);
  if (existing) return existing;

  const task = enqueue(() => executeBatch(userId, batchId, options));
  running.set(key, task);
  try {
    return await task;
  } finally {
    running.delete(key);
  }
}

async function executeBatch(
  userId: string,
  batchId: string,
  options: RunBatchOptions
): Promise<BatchRunSummary> {
  const batch = await getBatch(userId, batchId);
  if (!batch) throw new Error("批次不存在或无权访问");

  const deps: BatchRunDeps = { ...realDeps, ...options.deps };
  const indexes = resolveIndexes(batch, options.onlyIndexes);

  // queued → processing：告诉前端"已开跑"，也让崩溃后能识别出未收尾的批次。
  if (batch.status !== "processing") {
    await updateBatch(userId, batchId, { status: "processing" });
  }
  log("kv_batch_started", { userId, batchId, total: batch.total, indexes: indexes.length });

  const items: BatchItemResult[] = [];
  for (const index of indexes) {
    const topic = batch.topics[index - 1];
    try {
      const item = await processItem(userId, batch, index, topic, deps);
      items.push(item);
      log("kv_batch_item_done", { userId, batchId, ...item });
    } catch (error) {
      // processItem 内部已尽量把失败写回任务；这里兜底到"未建任务"这类早期异常。
      const reason = failureReason(error);
      items.push({ index, jobId: "", status: "failed", reason });
      log("kv_batch_item_error", { userId, batchId, index, reason });
    }
    // 逐条回写：崩溃时已完成的进度才不会被吞掉。
    await refreshBatchStats(userId, batchId, false);
  }

  const final = await refreshBatchStats(userId, batchId, true);
  log("kv_batch_finished", {
    userId,
    batchId,
    succeeded: final.succeeded,
    failed: final.failed,
    status: final.status,
  });

  return {
    batchId,
    total: final.total,
    succeeded: final.succeeded,
    failed: final.failed,
    reviewing: final.reviewing,
    status: final.status,
    items,
  };
}

/** 缺省 = 所有未完成的主题序号；已完成条会被 processItem 跳过，不额外计费。 */
function resolveIndexes(batch: StoredBatch, only?: number[]): number[] {
  const all = Array.from({ length: batch.total }, (_, i) => i + 1);
  if (!only || only.length === 0) return all;
  const valid = only.filter((i) => Number.isInteger(i) && i >= 1 && i <= batch.total);
  return Array.from(new Set(valid)).sort((a, b) => a - b);
}

/** 单条主题的完整管线。异常在这里收敛成"该条 failed + 原因"，不外抛。 */
async function processItem(
  userId: string,
  batch: StoredBatch,
  index: number,
  topic: string,
  deps: BatchRunDeps
): Promise<BatchItemResult> {
  const cfg = readConfig(batch.config);

  // 幂等键固定：同批次同序号永远复用同一条任务（重试不新建、不重复扣费）。
  const { job } = await createJob({
    userId,
    scriptId: null,
    storyboardId: null,
    batchId: batch.id,
    inputJson: {
      topic,
      batchIndex: index,
      duration: cfg.duration,
      audience: cfg.audience,
      style: cfg.style,
    },
    idempotencyKey: `batch:${batch.id}:${index}`,
    voice: cfg.voice,
    speed: cfg.speed,
    subtitle: cfg.subtitle,
  });

  if (job.status === "completed") {
    return { index, jobId: job.id, status: "completed", reason: "已成功，跳过" };
  }
  if (job.status === "cancelled") {
    return { index, jobId: job.id, status: "cancelled", reason: "任务已取消" };
  }

  try {
    // 1. 生成（已有分镜则复用：重试时不再让 AI 重写一遍文案）
    const storyboardId = job.storyboardId ?? (await generateAndAttach(userId, job, topic, cfg, deps));
    const stored = await getStoryboard(userId, storyboardId);
    if (!stored) throw new Error("分镜不存在或无权访问");

    // 2. 闸口（红线）：命中 needsCheck/low 就停在待核验，绝不自动确认。
    const gate = evaluateGate(stored.storyboard, stored.confirmedByUser);
    if (!gate.allowed) {
      await markJobReviewing(userId, job.id, `待人工核验：${gate.reason}`);
      return { index, jobId: job.id, status: "reviewing", reason: gate.reason };
    }

    // 3. 配音（已有时间轴则跳过，重试不重复计费）
    if (!(await deps.hasVoice(userId, job.id))) {
      await synthesizeForJob({
        userId,
        jobId: job.id,
        storyboard: stored.storyboard,
        voice: cfg.voice,
        speed: cfg.speed,
        subtitle: cfg.subtitle,
        provider: deps.tts(),
      });
    }

    // 4. 渲染（renderKnowledgeJob 内部会写 completed / failed）
    const rendered = await deps.render(userId, job.id);
    if (!rendered.ok) {
      return {
        index,
        jobId: job.id,
        status: "failed",
        reason: rendered.error ?? "渲染失败",
      };
    }
    // 兜底：渲染实现若只返回 ok 却没回写状态，这里补一次，避免"文件有了但任务还在 processing"。
    const latest = await getJob(userId, job.id);
    if (latest && latest.status !== "completed" && rendered.outputPath) {
      await markJobCompleted(userId, job.id, rendered.outputPath);
    }
    return { index, jobId: job.id, status: "completed", reason: "" };
  } catch (error) {
    const reason = failureReason(error);
    await markJobFailed(userId, job.id, reason).catch(() => undefined);
    return { index, jobId: job.id, status: "failed", reason };
  }
}

/** 生成脚本 + 分镜并绑定到任务，返回 storyboardId。 */
async function generateAndAttach(
  userId: string,
  job: StoredJob,
  topic: string,
  cfg: BatchConfig,
  deps: BatchRunDeps
): Promise<string> {
  const generated = await deps.generate({
    topic,
    duration: cfg.duration,
    audience: cfg.audience,
    style: cfg.style,
  });
  const script = await saveScript({
    userId,
    topic,
    duration: cfg.duration,
    audience: cfg.audience,
    style: cfg.style,
    script: generated.script,
    promptVersion: generated.promptVersion,
    model: generated.model,
    source: generated.source,
  });
  const storyboard = await saveStoryboard({
    userId,
    scriptId: script.id,
    storyboard: generated.storyboard,
  });
  await attachStoryboard(userId, job.id, {
    scriptId: script.id,
    storyboardId: storyboard.id,
  });
  return storyboard.id;
}

export interface BatchStats {
  total: number;
  succeeded: number;
  failed: number;
  reviewing: number;
  status: string;
}

/**
 * 按该批次全部任务的**真实状态**重算统计并落库。
 *
 * 统计永远从任务表现算，不做增量累加：重试、跳过、崩溃恢复都不会让数字漂移。
 * finalize=true 时才判定终态（避免"刚好跑到一半"被误判成 partial_failed）。
 */
async function refreshBatchStats(
  userId: string,
  batchId: string,
  finalize: boolean
): Promise<BatchStats> {
  const batch = await getBatch(userId, batchId);
  const total = batch?.total ?? 0;
  const jobs = await listJobsByBatch(userId, batchId);

  const succeeded = jobs.filter((j) => j.status === "completed").length;
  const failed = jobs.filter((j) => j.status === "failed").length;
  const reviewing = jobs.filter((j) => j.status === "reviewing").length;
  const settled = succeeded + failed + reviewing;

  let status = batch?.status ?? "processing";
  if (finalize && settled >= total && total > 0) {
    status = failed + reviewing > 0 ? "partial_failed" : "completed";
  }

  if (batch && (batch.succeeded !== succeeded || batch.failed !== failed || batch.status !== status)) {
    await updateBatch(userId, batchId, { succeeded, failed, status });
  }
  return { total, succeeded, failed, reviewing, status };
}
