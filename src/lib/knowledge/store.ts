/**
 * 科普数据访问层：内存 store（默认）与 Prisma store（PV_KV_STORE=db）双实现。
 *
 * 关键约束：**同一个用户的所有读写必须落在同一个 store 上**。
 * 早先只有写操作走库、读操作读内存，开 PV_KV_STORE=db 会出现"写进去了却读不到、
 * 重启即丢"；现在读操作（脚本/分镜/任务/批次）全部补齐 Prisma 分支。
 *
 * 走库条件见 isDbStoreFor()：PV_KV_STORE=db + DATABASE_URL + user_id 是 UUID。
 * 演示身份 `demo-user` 不是 UUID（科普表 user_id 为 UUID 且外键到 users），
 * 强行写库会被 Postgres 拒绝，因此演示身份固定落内存，真实登录用户落库。
 *
 * 所有读写强制带 userId 作用域，杜绝跨用户数据串（FR-KV-13）。
 */
import type { Script, Storyboard, InsightsDto } from "../../shared/knowledge.schema";
import { randomUUID } from "node:crypto";
import process from "node:process";

export interface StoredScript {
  id: string;
  userId: string;
  topic: string;
  duration: number;
  audience: string;
  style: string;
  script: Script;
  promptVersion: string;
  model: string | null;
  source: string;
  createdAt: string;
}

export interface StoredStoryboard {
  id: string;
  scriptId: string;
  userId: string;
  storyboard: Storyboard;
  confirmedByUser: boolean;
  confirmedAt: string | null;
  confirmedBy: string | null;
  createdAt: string;
}

/**
 * `reviewing` = 内容命中 needsCheck/low，执行器停在待人工核验（FR-KV-06 闸口不可绕过）。
 * 该状态**不计入月度额度**（未进入渲染），配额口径见 quota.ts。
 */
export type JobStatus =
  | "pending"
  | "processing"
  | "reviewing"
  | "completed"
  | "failed"
  | "cancelled";

export interface StoredJob {
  id: string;
  userId: string;
  contentKind: "knowledge";
  scriptId: string | null;
  storyboardId: string | null;
  batchId: string | null;
  status: JobStatus;
  inputJson: Record<string, unknown>;
  outputPath: string | null;
  errorMessage: string | null;
  /** 已执行次数（每次重试 +1），用于 attempt 上限，防止坏主题无限重试烧钱。 */
  attempt: number;
  idempotencyKey: string;
  voice: string;
  speed: number;
  subtitle: boolean;
  billedChars: number;
  provider: string;
  createdAt: string;
  completedAt: string | null;
}

export interface StoredBatch {
  id: string;
  userId: string;
  topics: string[];
  config: Record<string, unknown>;
  total: number;
  succeeded: number;
  failed: number;
  status: string;
  createdAt: string;
}

interface MemoryDb {
  scripts: Map<string, StoredScript>;
  storyboards: Map<string, StoredStoryboard>;
  jobs: Map<string, StoredJob>;
  batches: Map<string, StoredBatch>;
  jobByKey: Map<string, string>; // `${userId}:${idempotencyKey}` -> jobId
}

const globalForMem = globalThis as unknown as { __kvMemDb?: MemoryDb };

function mem(): MemoryDb {
  if (!globalForMem.__kvMemDb) {
    globalForMem.__kvMemDb = {
      scripts: new Map(),
      storyboards: new Map(),
      jobs: new Map(),
      batches: new Map(),
      jobByKey: new Map(),
    };
    seedDemo(globalForMem.__kvMemDb);
  }
  return globalForMem.__kvMemDb;
}

/** 演示数据：让工作台/看板/批量页首次打开就有真实语义的内容（全为虚构，无 PII）。 */
function seedDemo(db: MemoryDb): void {
  const demoUser = "demo-user";
  const now = Date.now();
  const demoTopics = [
    "为什么天空是蓝色的？",
    "为什么飞机窗户是圆角的？",
    "彩虹为什么是弧形的？",
    "为什么海水是咸的？",
    "星星为什么会眨眼？",
  ];
  demoTopics.forEach((topic, i) => {
    const jobId = randomUUID();
    db.jobs.set(jobId, {
      id: jobId,
      userId: demoUser,
      contentKind: "knowledge",
      scriptId: null,
      storyboardId: null,
      batchId: null,
      status: "completed",
      inputJson: { topic },
      outputPath: `knowledge/demo/${jobId}/out.mp4`,
      errorMessage: null,
      attempt: 0,
      idempotencyKey: `demo-${i}`,
      voice: "female-warm",
      speed: 1,
      subtitle: true,
      billedChars: 120 + i * 10,
      provider: "mock-tts",
      createdAt: new Date(now - (i + 1) * 3_600_000).toISOString(),
      completedAt: new Date(now - (i + 1) * 3_600_000 + 38_000).toISOString(),
    });
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 表主键与 user_id 都是 UUID，非 UUID 入参直接判定"不存在"，避免 Postgres 抛 22P02。 */
export function isUuid(value: string | null | undefined): boolean {
  return typeof value === "string" && UUID_RE.test(value);
}

function canUseDb(): boolean {
  return process.env.PV_KV_STORE === "db" && Boolean(process.env.DATABASE_URL);
}

let warnedMemoryFallback = false;

/**
 * 该用户是否走 Prisma。
 *
 * 科普表 user_id 是 UUID 且 REFERENCES users(id)，演示身份 `demo-user` 不是 UUID，
 * 写库会被 Postgres 拒绝（invalid input syntax for type uuid）。因此演示身份固定走
 * 内存 store，真实登录用户走库。**同一用户的读与写落在同一个 store 上**，不会出现
 * "写进库、读内存"。降级只打一次结构化 warn，不逐请求刷日志，也不静默。
 */
function isDbStoreFor(userId: string): boolean {
  if (!canUseDb()) return false;
  if (isUuid(userId)) return true;
  if (!warnedMemoryFallback) {
    warnedMemoryFallback = true;
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "kv_store_memory_fallback",
        reason: "user_id 非 UUID（演示身份），PV_KV_STORE=db 只对真实登录用户生效",
        userId,
      })
    );
  }
  return false;
}

// ---------------------------------------------------------------------------
// 行映射：DB 行 → 领域对象（字段口径与内存 store 完全一致）
// ---------------------------------------------------------------------------

interface ScriptRow {
  id: string;
  userId: string;
  topic: string;
  duration: number;
  audience: string;
  style: string;
  scriptJson: unknown;
  promptVersion: string;
  model: string | null;
  source: string;
  createdAt: Date;
}

interface StoryboardRow {
  id: string;
  scriptId: string;
  userId: string;
  storyboardJson: unknown;
  confirmedByUser: boolean;
  confirmedAt: Date | null;
  createdAt: Date;
}

interface VoiceTrackRow {
  provider: string;
  voice: string;
  /** Prisma Decimal，需转 number。 */
  speed: unknown;
  billedChars: number;
}

interface JobRow {
  id: string;
  userId: string;
  scriptId: string | null;
  storyboardId: string | null;
  batchId: string | null;
  status: string;
  inputJson: unknown;
  outputPath: string | null;
  errorMessage: string | null;
  attempt: number;
  idempotencyKey: string;
  createdAt: Date;
  completedAt: Date | null;
  voiceTracks?: VoiceTrackRow[];
}

interface BatchRow {
  id: string;
  userId: string;
  topics: unknown;
  config: unknown;
  total: number;
  succeeded: number;
  failed: number;
  status: string;
  createdAt: Date;
}

function toStoredScript(row: ScriptRow): StoredScript {
  return {
    id: row.id,
    userId: row.userId,
    topic: row.topic,
    duration: row.duration,
    audience: row.audience,
    style: row.style,
    script: row.scriptJson as unknown as Script,
    promptVersion: row.promptVersion,
    model: row.model,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * `confirmedBy` 在 006 迁移里没有对应列（只存 confirmed_by_user / confirmed_at），
 * 因此库读回的确认人恒为 null，确认事实与时间以 confirmedAt 为准。
 */
function toStoredStoryboard(row: StoryboardRow): StoredStoryboard {
  return {
    id: row.id,
    scriptId: row.scriptId,
    userId: row.userId,
    storyboard: row.storyboardJson as unknown as Storyboard,
    confirmedByUser: row.confirmedByUser,
    confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    confirmedBy: null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * voice / speed / subtitle 不在 knowledge_jobs 列里，落库位置是 input_json；
 * provider / billed_chars 在 voice_tracks（一个 job 可有多条，取最新一条做成本归因）。
 */
function toStoredJob(row: JobRow): StoredJob {
  const input = (row.inputJson ?? {}) as Record<string, unknown>;
  const track = row.voiceTracks?.[0];
  const speedFromInput = typeof input.speed === "number" ? input.speed : undefined;
  const speedFromTrack = track ? Number(track.speed) : undefined;
  return {
    id: row.id,
    userId: row.userId,
    contentKind: "knowledge",
    scriptId: row.scriptId,
    storyboardId: row.storyboardId,
    batchId: row.batchId,
    status: row.status as JobStatus,
    inputJson: input,
    outputPath: row.outputPath,
    errorMessage: row.errorMessage,
    attempt: row.attempt ?? 0,
    idempotencyKey: row.idempotencyKey,
    voice: typeof input.voice === "string" ? input.voice : track?.voice ?? "female-warm",
    speed:
      speedFromInput ?? (Number.isFinite(speedFromTrack) ? (speedFromTrack as number) : 1),
    subtitle: input.subtitle === undefined ? true : Boolean(input.subtitle),
    billedChars: track?.billedChars ?? 0,
    provider: track?.provider ?? "",
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

function toStoredBatch(row: BatchRow): StoredBatch {
  return {
    id: row.id,
    userId: row.userId,
    topics: (row.topics ?? []) as string[],
    config: (row.config ?? {}) as Record<string, unknown>,
    total: row.total,
    succeeded: row.succeeded,
    failed: row.failed,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

/** 幂等命中时补齐 input_json 缺失键（配音先建任务只带 topic，渲染时才带 scenes/subtitle）。 */
function mergeInputJson(
  existing: unknown,
  incoming: Record<string, unknown>
): { merged: Record<string, unknown>; changed: boolean } {
  const base = (existing ?? {}) as Record<string, unknown>;
  let changed = false;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (merged[key] === undefined && value !== undefined) {
      merged[key] = value;
      changed = true;
    }
  }
  return { merged, changed };
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "P2002");
}

// ---------------------------------------------------------------------------
// 写操作
// ---------------------------------------------------------------------------

export async function saveScript(input: {
  userId: string;
  topic: string;
  duration: number;
  audience: string;
  style: string;
  script: Script;
  promptVersion: string;
  model: string | null;
  source: string;
}): Promise<StoredScript> {
  const record: StoredScript = {
    id: randomUUID(),
    ...input,
    createdAt: new Date().toISOString(),
  };
  // DB 分支（生产）：走 Prisma。此处保持接口一致，字段与 schema 对应。
  if (isDbStoreFor(input.userId)) {
    const { db } = await import("../db");
    await db.knowledgeScript.create({
      data: {
        id: record.id,
        userId: record.userId,
        topic: record.topic,
        duration: record.duration,
        audience: record.audience,
        style: record.style,
        scriptJson: record.script as unknown as object,
        verificationJson: {},
        promptVersion: record.promptVersion,
        model: record.model,
        source: record.source,
      },
    });
    return record;
  }
  mem().scripts.set(record.id, record);
  return record;
}

export async function saveStoryboard(input: {
  userId: string;
  scriptId: string;
  storyboard: Storyboard;
}): Promise<StoredStoryboard> {
  const record: StoredStoryboard = {
    id: randomUUID(),
    ...input,
    confirmedByUser: false,
    confirmedAt: null,
    confirmedBy: null,
    createdAt: new Date().toISOString(),
  };
  if (isDbStoreFor(input.userId)) {
    const { db } = await import("../db");
    await db.knowledgeStoryboard.create({
      data: {
        id: record.id,
        userId: record.userId,
        scriptId: record.scriptId,
        storyboardJson: record.storyboard as unknown as object,
      },
    });
    return record;
  }
  mem().storyboards.set(record.id, record);
  return record;
}

export async function confirmStoryboard(
  userId: string,
  storyboardId: string,
  confirmedBy: string
): Promise<StoredStoryboard | null> {
  const confirmedAt = new Date();
  if (isDbStoreFor(userId)) {
    if (!isUuid(storyboardId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeStoryboard.updateMany({
      where: { id: storyboardId, userId },
      data: { confirmedByUser: true, confirmedAt },
    });
    // 必须从库里读回：确认人字段库里没有列，但确认事实与时间要以库为准，
    // 不能像旧实现那样"更新完库再回内存找记录"→ 必然返回 null。
    if (row.count === 0) return null;
    return getStoryboard(userId, storyboardId);
  }
  const db = mem();
  const record = db.storyboards.get(storyboardId);
  if (!record || record.userId !== userId) return null;
  record.confirmedByUser = true;
  record.confirmedAt = confirmedAt.toISOString();
  record.confirmedBy = confirmedBy;
  return record;
}

export async function createJob(input: {
  userId: string;
  scriptId: string | null;
  storyboardId: string | null;
  batchId: string | null;
  inputJson: Record<string, unknown>;
  idempotencyKey: string;
  voice: string;
  speed: number;
  subtitle: boolean;
}): Promise<{ job: StoredJob; created: boolean }> {
  if (isDbStoreFor(input.userId)) {
    const { db } = await import("../db");
    // 幂等键落 input_json 之外由唯一约束兜底；先查后建，冲突再查，避免并发双建。
    const existing = await db.knowledgeJob.findUnique({
      where: {
        uq_kjobs_idem: {
          userId: input.userId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      include: { voiceTracks: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    if (existing) {
      const { merged, changed } = mergeInputJson(existing.inputJson, {
        ...input.inputJson,
        voice: input.voice,
        speed: input.speed,
        subtitle: input.subtitle,
      });
      if (changed) {
        await db.knowledgeJob.update({
          where: { id: existing.id },
          data: { inputJson: merged as unknown as object },
        });
      }
      return { job: toStoredJob({ ...existing, inputJson: merged }), created: false };
    }

    const data = {
      userId: input.userId,
      scriptId: input.scriptId,
      storyboardId: input.storyboardId,
      batchId: input.batchId,
      status: "pending",
      inputJson: { ...input.inputJson, voice: input.voice, speed: input.speed, subtitle: input.subtitle },
      idempotencyKey: input.idempotencyKey,
    };
    try {
      const row = await db.knowledgeJob.create({ data });
      return { job: toStoredJob({ ...row, voiceTracks: [] }), created: true };
    } catch (error) {
      if (isUniqueViolation(error)) {
        const row = await db.knowledgeJob.findUnique({
          where: {
            uq_kjobs_idem: {
              userId: input.userId,
              idempotencyKey: input.idempotencyKey,
            },
          },
          include: { voiceTracks: { orderBy: { createdAt: "desc" }, take: 1 } },
        });
        if (row) return { job: toStoredJob(row), created: false };
      }
      throw error;
    }
  }

  const db = mem();
  const key = `${input.userId}:${input.idempotencyKey}`;
  const existingId = db.jobByKey.get(key);
  if (existingId) {
    const existing = db.jobs.get(existingId);
    if (existing) {
      // 与 DB 分支同语义：幂等命中时补齐 input_json 缺失键，两 store 行为不分叉。
      const { merged } = mergeInputJson(existing.inputJson, {
        ...input.inputJson,
        voice: input.voice,
        speed: input.speed,
        subtitle: input.subtitle,
      });
      existing.inputJson = merged;
      return { job: existing, created: false };
    }
  }
  const job: StoredJob = {
    id: randomUUID(),
    userId: input.userId,
    contentKind: "knowledge",
    scriptId: input.scriptId,
    storyboardId: input.storyboardId,
    batchId: input.batchId,
    status: "pending",
    inputJson: input.inputJson,
    outputPath: null,
    errorMessage: null,
    attempt: 0,
    idempotencyKey: input.idempotencyKey,
    voice: input.voice,
    speed: input.speed,
    subtitle: input.subtitle,
    billedChars: 0,
    provider: "",
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  db.jobs.set(job.id, job);
  db.jobByKey.set(key, job.id);
  return { job, created: true };
}

/**
 * 任务状态流转：pending → processing → completed / failed。
 * 由真实渲染器（src/lib/knowledge/render.ts）调用，绝不再做假推进。
 * 带 userId 条件更新，杜绝跨用户改任务（FR-KV-13）。
 */
export async function markJobProcessing(
  userId: string,
  jobId: string
): Promise<StoredJob | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(jobId)) return null;
    const { db } = await import("../db");
    // 与内存语义一致：已完成/已失败的任务不再被回退成 processing。
    // count=0 只可能是"已是终态"或"不存在"，统一读回由上层判断。
    await db.knowledgeJob.updateMany({
      where: { id: jobId, userId, status: { in: ["pending", "processing", "reviewing"] } },
      data: { status: "processing" },
    });
    return getJob(userId, jobId);
  }
  const job = mem().jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  if (job.status === "completed" || job.status === "failed") return job;
  job.status = "processing";
  return job;
}

export async function markJobCompleted(
  userId: string,
  jobId: string,
  outputPath: string
): Promise<StoredJob | null> {
  const completedAt = new Date();
  if (isDbStoreFor(userId)) {
    if (!isUuid(jobId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeJob.updateMany({
      where: { id: jobId, userId },
      data: { status: "completed", outputPath, completedAt, errorMessage: null },
    });
    if (row.count === 0) return null;
    return getJob(userId, jobId);
  }
  const job = mem().jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  job.status = "completed";
  job.outputPath = outputPath;
  job.completedAt = completedAt.toISOString();
  job.errorMessage = null;
  return job;
}

export async function markJobFailed(
  userId: string,
  jobId: string,
  errorMessage: string
): Promise<StoredJob | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(jobId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeJob.updateMany({
      where: { id: jobId, userId },
      data: { status: "failed", errorMessage },
    });
    if (row.count === 0) return null;
    return getJob(userId, jobId);
  }
  const job = mem().jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  job.status = "failed";
  job.errorMessage = errorMessage;
  return job;
}

/** @deprecated 仅保留给历史脚本；真实渲染已改由 render.ts + markJob* 驱动。 */
export async function advanceJob(userId: string, jobId: string): Promise<StoredJob | null> {
  return getJob(userId, jobId);
}

/**
 * 待人工核验（FR-KV-06 闸口）：执行器不得绕过，只能把任务停在 reviewing，
 * 等用户在核验页逐条确认后再重试。reviewing 不计额度（见 quota.ts）。
 */
export async function markJobReviewing(
  userId: string,
  jobId: string,
  reason: string
): Promise<StoredJob | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(jobId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeJob.updateMany({
      where: { id: jobId, userId, status: { in: ["pending", "processing", "failed"] } },
      data: { status: "reviewing", errorMessage: reason },
    });
    if (row.count === 0) return getJob(userId, jobId);
    return getJob(userId, jobId);
  }
  const job = mem().jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  if (job.status === "completed") return job;
  job.status = "reviewing";
  job.errorMessage = reason;
  return job;
}

export interface ResetJobResult {
  reset: boolean;
  /** not_found / completed / cancelled / attempt_exceeded / reset */
  reason: string;
  job: StoredJob | null;
}

/**
 * 单条主题最多尝试次数（首发 1 次 + 重试 1 次）。
 * 放在 store 层是为了让"执行器"和"重试接口"共用同一个上限，避免两处常量漂移。
 */
export const MAX_ATTEMPT = 2;

/**
 * 重试前把任务重置为 pending（FR-KV-11 只重试失败项）。
 *
 * 幂等口径：已成功（completed）的绝不重置、不重复扣费；attempt 达到上限
 * （默认 2 次）直接拒绝，避免坏主题在批量里无限重试烧 TTS 与渲染成本。
 * 重置**不清理**分镜/音轨：生成与配音的产物可复用，重试只补没成功的那一段。
 */
export async function resetJobForRetry(
  userId: string,
  jobId: string,
  maxAttempts = MAX_ATTEMPT
): Promise<ResetJobResult> {
  const job = await getJob(userId, jobId);
  if (!job) return { reset: false, reason: "not_found", job: null };
  if (job.status === "completed") return { reset: false, reason: "completed", job };
  if (job.status === "cancelled") return { reset: false, reason: "cancelled", job };
  if (job.attempt >= maxAttempts) return { reset: false, reason: "attempt_exceeded", job };

  if (isDbStoreFor(userId)) {
    if (!isUuid(jobId)) return { reset: false, reason: "not_found", job: null };
    const { db } = await import("../db");
    const row = await db.knowledgeJob.updateMany({
      where: { id: jobId, userId, status: { not: "completed" } },
      data: { status: "pending", errorMessage: null, attempt: job.attempt + 1 },
    });
    if (row.count === 0) return { reset: false, reason: "completed", job };
    return { reset: true, reason: "reset", job: await getJob(userId, jobId) };
  }
  const record = mem().jobs.get(jobId);
  if (!record || record.userId !== userId) return { reset: false, reason: "not_found", job: null };
  record.status = "pending";
  record.errorMessage = null;
  record.attempt = record.attempt + 1;
  return { reset: true, reason: "reset", job: record };
}

/** 把生成好的脚本/分镜绑定到任务（批处理执行器用，单条流程由 createJob 直接带上）。 */
export async function attachStoryboard(
  userId: string,
  jobId: string,
  refs: { scriptId: string; storyboardId: string }
): Promise<StoredJob | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(jobId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeJob.updateMany({
      where: { id: jobId, userId },
      data: { scriptId: refs.scriptId, storyboardId: refs.storyboardId },
    });
    if (row.count === 0) return null;
    return getJob(userId, jobId);
  }
  const job = mem().jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  job.scriptId = refs.scriptId;
  job.storyboardId = refs.storyboardId;
  return job;
}

export async function attachVoice(
  userId: string,
  jobId: string,
  voice: {
    provider: string;
    billedChars: number;
    voice?: string;
    voiceId?: string;
    speed?: number;
    audioPath?: string;
    subtitlePath?: string;
  }
): Promise<StoredJob | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(jobId)) return null;
    const job = await getJob(userId, jobId);
    if (!job) return null;
    const { db } = await import("../db");
    // 每次配音追加一条音轨（保留重配历史），成本归因取最新一条。
    await db.voiceTrack.create({
      data: {
        jobId,
        provider: voice.provider,
        voiceId: voice.voiceId ?? voice.voice ?? "unknown",
        voice: voice.voice ?? "unknown",
        speed: voice.speed ?? 1,
        audioPath: voice.audioPath ?? null,
        subtitlePath: voice.subtitlePath ?? null,
        billedChars: voice.billedChars,
      },
    });
    return getJob(userId, jobId);
  }
  const db = mem();
  const job = db.jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  job.provider = voice.provider;
  job.billedChars = voice.billedChars;
  if (voice.voice) job.voice = voice.voice;
  if (typeof voice.speed === "number") job.speed = voice.speed;
  return job;
}

// ---------------------------------------------------------------------------
// 读操作
// ---------------------------------------------------------------------------

export async function getScript(userId: string, scriptId: string): Promise<StoredScript | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(scriptId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeScript.findFirst({ where: { id: scriptId, userId } });
    return row ? toStoredScript(row) : null;
  }
  const record = mem().scripts.get(scriptId);
  return record && record.userId === userId ? record : null;
}

export async function getStoryboard(
  userId: string,
  storyboardId: string
): Promise<StoredStoryboard | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(storyboardId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeStoryboard.findFirst({ where: { id: storyboardId, userId } });
    return row ? toStoredStoryboard(row) : null;
  }
  const record = mem().storyboards.get(storyboardId);
  return record && record.userId === userId ? record : null;
}

export async function getJob(userId: string, jobId: string): Promise<StoredJob | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(jobId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeJob.findFirst({
      where: { id: jobId, userId },
      include: { voiceTracks: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    return row ? toStoredJob(row) : null;
  }
  const record = mem().jobs.get(jobId);
  return record && record.userId === userId ? record : null;
}

export async function listJobs(userId: string, take = 50): Promise<StoredJob[]> {
  if (isDbStoreFor(userId)) {
    const { db } = await import("../db");
    const rows = await db.knowledgeJob.findMany({
      where: { userId },
      take,
      orderBy: { createdAt: "desc" },
      include: { voiceTracks: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    return rows.map(toStoredJob);
  }
  return Array.from(mem().jobs.values())
    .filter((j) => j.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, take);
}

/**
 * 批次下的全部任务（按批次创建顺序）。
 *
 * 顺序取 input_json.batchIndex（执行器写入的 1-based 序号），不按 created_at：
 * 串行执行时创建顺序与主题顺序一致，但重试会新建任务/更新时间，
 * 用序号排序才能保证前端「第 N 条」与用户输入的第 N 行永远对应。
 */
export async function listJobsByBatch(userId: string, batchId: string): Promise<StoredJob[]> {
  const jobs = await listJobs(userId, 500);
  return jobs
    .filter((job) => job.batchId === batchId)
    .sort((a, b) => {
      const ai = Number(a.inputJson.batchIndex ?? 0);
      const bi = Number(b.inputJson.batchIndex ?? 0);
      if (ai !== bi) return ai - bi;
      return a.createdAt.localeCompare(b.createdAt);
    });
}

export async function createBatch(input: {
  userId: string;
  topics: string[];
  config: Record<string, unknown>;
}): Promise<StoredBatch> {
  if (isDbStoreFor(input.userId)) {
    const { db } = await import("../db");
    const row = await db.knowledgeBatch.create({
      data: {
        userId: input.userId,
        topics: input.topics,
        config: input.config as unknown as object,
        total: input.topics.length,
        // 007 迁移已放宽 ck_kbatch_status：queued 表示"已入队、执行器还没领取"。
        // 之前用 processing 冒充，导致"正在跑"和"还没跑"在库里不可区分，崩溃后无法判断续跑范围。
        status: "queued",
      },
    });
    return toStoredBatch(row);
  }
  const record: StoredBatch = {
    id: randomUUID(),
    userId: input.userId,
    topics: input.topics,
    config: input.config,
    total: input.topics.length,
    succeeded: 0,
    failed: 0,
    // 与 DB 分支同口径（见上方说明），保持一致避免两种 store 行为分叉。
    status: "queued",
    createdAt: new Date().toISOString(),
  };
  mem().batches.set(record.id, record);
  return record;
}

export async function getBatch(userId: string, batchId: string): Promise<StoredBatch | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(batchId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeBatch.findFirst({ where: { id: batchId, userId } });
    return row ? toStoredBatch(row) : null;
  }
  const record = mem().batches.get(batchId);
  return record && record.userId === userId ? record : null;
}

export async function listBatches(userId: string, take = 20): Promise<StoredBatch[]> {
  if (isDbStoreFor(userId)) {
    const { db } = await import("../db");
    const rows = await db.knowledgeBatch.findMany({
      where: { userId },
      take,
      orderBy: { createdAt: "desc" },
    });
    return rows.map(toStoredBatch);
  }
  return Array.from(mem().batches.values())
    .filter((b) => b.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, take);
}

export async function updateBatch(
  userId: string,
  batchId: string,
  patch: Partial<Pick<StoredBatch, "succeeded" | "failed" | "status">>
): Promise<StoredBatch | null> {
  if (isDbStoreFor(userId)) {
    if (!isUuid(batchId)) return null;
    const { db } = await import("../db");
    const row = await db.knowledgeBatch.updateMany({ where: { id: batchId, userId }, data: patch });
    if (row.count === 0) return null;
    return getBatch(userId, batchId);
  }
  const batch = await getBatch(userId, batchId);
  if (!batch) return null;
  Object.assign(batch, patch);
  return batch;
}

/** 删除/重置定时任务：清理过期内存项（示意，生产 DB 走归档脚本）。 */
export function resetMemoryStore(): void {
  globalForMem.__kvMemDb = undefined;
}

/**
 * 看板指标：全部由当前用户的真实任务派生，口径与 PRD §1.3 一致。
 *
 * 刻意不编造：没有埋点的指标（一次通过率 / 校验失败率）返回 null，
 * 未配置单价的成本维度不出现。之前用 `|| 96` / `|| 23` / 硬编码 92% 兜底，
 * 接真库后这些兜底会把"0 产出"显示成漂亮数字，属于误导，已全部去掉。
 */
export async function getInsights(userId: string): Promise<InsightsDto> {
  const jobs = await listJobs(userId, 1000);
  const completedJobs = jobs.filter((j) => j.status === "completed");
  const failed = jobs.filter((j) => j.status === "failed").length;
  const terminal = completedJobs.length + failed;
  const monthOutput = completedJobs.filter(
    (j) => Date.now() - new Date(j.createdAt).getTime() < 30 * 86400_000
  ).length;

  // 主题分类 TOP：按关键词归类（占位口径，生产可换分类模型）。
  const categories: Record<string, number> = { 生活现象: 0, 自然科学: 0, 科技原理: 0, 健康常识: 0 };
  for (const job of jobs) {
    const topic = String(job.inputJson.topic ?? "");
    if (/天空|彩虹|海水|星星|天气/.test(topic)) categories.生活现象 += 1;
    else if (/物理|化学|生物|宇宙|光|电/.test(topic)) categories.自然科学 += 1;
    else if (/手机|电池|飞机|机器|计算/.test(topic)) categories.科技原理 += 1;
    else categories.健康常识 += 1;
  }
  const catTotal = Object.values(categories).reduce((a, b) => a + b, 0);
  const categoryTop = ["生活现象", "自然科学", "科技原理", "健康常识"].map((label) => ({
    label,
    count: categories[label],
    percent: catTotal ? Math.round((categories[label] / catTotal) * 100) : 0,
  }));

  // TTS 单条成本：仅当配置了每千字符单价，且确有计费字符时才给出。
  const costBreakdown: InsightsDto["costBreakdown"] = [];
  const ttsPrice = Number(process.env.TTS_PRICE_PER_1K_CHARS);
  const billedTotal = jobs.reduce((sum, job) => sum + (job.billedChars || 0), 0);
  if (Number.isFinite(ttsPrice) && ttsPrice > 0 && billedTotal > 0) {
    const pricedJobs = jobs.filter((job) => (job.billedChars || 0) > 0).length;
    // 单条均值 = 计费字符总数 / 有计费的任务数，再按千字符单价折算。
    const avgChars = billedTotal / Math.max(1, pricedJobs);
    costBreakdown.push({
      label: "TTS 采购",
      value: Math.round((avgChars / 1000) * ttsPrice * 100) / 100,
      tone: "var(--gold)",
    });
  }

  return {
    schemaPassRate: null,
    validationFailRate: null,
    renderSuccessRate: terminal ? Math.round((completedJobs.length / terminal) * 100) : null,
    monthOutput,
    categoryTop,
    costBreakdown,
  };
}
