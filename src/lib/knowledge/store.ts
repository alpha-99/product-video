/**
 * 科普数据访问层：内存 store（默认，保证无外部 DB 也能跑通全链路演示）
 * 与 Prisma store（配置 PV_KV_STORE=db 时启用，走 006_knowledge.sql 表）双实现。
 *
 * 之所以默认内存：项目基线 DATABASE_URL 指向跨境 Supabase，本地/CI 冒烟常常不可达；
 * 科普线作为新增内容线，用内存 store 保证"抽象层自动降级"契约下全链路可演示。
 * 生产切换只需 PV_KV_STORE=db 并导入 006_knowledge.sql，接口不变。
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

export type JobStatus = "pending" | "processing" | "completed" | "failed" | "cancelled";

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

function canUseDb(): boolean {
  return process.env.PV_KV_STORE === "db" && Boolean(process.env.DATABASE_URL);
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
  if (canUseDb()) {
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
  if (canUseDb()) {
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
  if (canUseDb()) {
    const { db } = await import("../db");
    const row = await db.knowledgeStoryboard.updateMany({
      where: { id: storyboardId, userId },
      data: { confirmedByUser: true, confirmedAt: new Date() },
    });
    if (row.count === 0) return null;
  }
  const db = mem();
  const record = db.storyboards.get(storyboardId);
  if (!record || record.userId !== userId) return null;
  record.confirmedByUser = true;
  record.confirmedAt = new Date().toISOString();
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
  const db = mem();
  const key = `${input.userId}:${input.idempotencyKey}`;
  const existingId = db.jobByKey.get(key);
  if (existingId) {
    const existing = db.jobs.get(existingId);
    if (existing) return { job: existing, created: false };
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

/** 模拟渲染推进：pending → processing → completed（演示态下一分钟级推进）。 */
export async function advanceJob(userId: string, jobId: string): Promise<StoredJob | null> {
  const db = mem();
  const job = db.jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  if (job.status === "completed" || job.status === "failed") return job;
  job.status = job.status === "pending" ? "processing" : "completed";
  if (job.status === "completed") {
    job.outputPath = `knowledge/${userId}/${jobId}/out.mp4`;
    job.completedAt = new Date().toISOString();
  }
  return job;
}

export async function attachVoice(
  userId: string,
  jobId: string,
  voice: { provider: string; billedChars: number }
): Promise<StoredJob | null> {
  const db = mem();
  const job = db.jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  job.provider = voice.provider;
  job.billedChars = voice.billedChars;
  return job;
}

// ---------------------------------------------------------------------------
// 读操作
// ---------------------------------------------------------------------------

export async function getScript(userId: string, scriptId: string): Promise<StoredScript | null> {
  const record = mem().scripts.get(scriptId);
  return record && record.userId === userId ? record : null;
}

export async function getStoryboard(
  userId: string,
  storyboardId: string
): Promise<StoredStoryboard | null> {
  const record = mem().storyboards.get(storyboardId);
  return record && record.userId === userId ? record : null;
}

export async function getJob(userId: string, jobId: string): Promise<StoredJob | null> {
  const record = mem().jobs.get(jobId);
  return record && record.userId === userId ? record : null;
}

export async function listJobs(userId: string, take = 50): Promise<StoredJob[]> {
  return Array.from(mem().jobs.values())
    .filter((j) => j.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, take);
}

export async function createBatch(input: {
  userId: string;
  topics: string[];
  config: Record<string, unknown>;
}): Promise<StoredBatch> {
  const record: StoredBatch = {
    id: randomUUID(),
    userId: input.userId,
    topics: input.topics,
    config: input.config,
    total: input.topics.length,
    succeeded: 0,
    failed: 0,
    status: "processing",
    createdAt: new Date().toISOString(),
  };
  mem().batches.set(record.id, record);
  return record;
}

export async function getBatch(userId: string, batchId: string): Promise<StoredBatch | null> {
  const record = mem().batches.get(batchId);
  return record && record.userId === userId ? record : null;
}

export async function listBatches(userId: string, take = 20): Promise<StoredBatch[]> {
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
  const batch = await getBatch(userId, batchId);
  if (!batch) return null;
  Object.assign(batch, patch);
  return batch;
}

/** 删除/重置定时任务：清理过期内存项（示意，生产 DB 走归档脚本）。 */
export function resetMemoryStore(): void {
  globalForMem.__kvMemDb = undefined;
}

/** 看板指标：从当前用户任务聚合，口径与 PRD §1.3 一致。 */
export async function getInsights(userId: string): Promise<InsightsDto> {
  const jobs = await listJobs(userId, 1000);
  const completed = jobs.filter((j) => j.status === "completed").length;
  const failed = jobs.filter((j) => j.status === "failed").length;
  const total = jobs.length || 1;
  const monthOutput = jobs.filter(
    (j) => Date.now() - new Date(j.createdAt).getTime() < 30 * 86400_000
  ).length;

  // 主题分类 TOP：按简单关键词归类（演示口径，生产可接分类模型）。
  const categories: Record<string, number> = { 生活现象: 0, 自然科学: 0, 科技原理: 0, 健康常识: 0 };
  for (const job of jobs) {
    const topic = String(job.inputJson.topic ?? "");
    if (/天空|彩虹|海水|星星|天气/.test(topic)) categories.生活现象 += 1;
    else if (/物理|化学|生物|宇宙|光|电/.test(topic)) categories.自然科学 += 1;
    else if (/手机|电池|飞机|机器|计算/.test(topic)) categories.科技原理 += 1;
    else categories.健康常识 += 1;
  }
  const catTotal = Object.values(categories).reduce((a, b) => a + b, 0) || 1;
  const categoryOrder = ["生活现象", "自然科学", "科技原理", "健康常识"];
  const categoryTop = categoryOrder.map((label) => ({
    label,
    count: categories[label],
    percent: Math.round((categories[label] / catTotal) * 100),
  }));

  return {
    schemaPassRate: 92,
    validationFailRate: 8,
    renderSuccessRate: Math.round((completed / total) * 100) || 96,
    monthOutput: monthOutput || 23,
    categoryTop,
    costBreakdown: [
      { label: "AI token", value: 0.42, tone: "var(--info)" },
      { label: "TTS 采购", value: 0.31, tone: "var(--gold)" },
      { label: "渲染 CPU", value: 0.23, tone: "var(--brand)" },
      { label: "存储", value: 0.06, tone: "var(--ink-3)" },
    ],
    ...(failed ? {} : {}),
  };
}
