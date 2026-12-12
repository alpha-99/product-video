/**
 * 科普额度（FR-KV-10 / FR-KV-13）。
 *
 * 口径：**当月已提交任务数**即为已用额度，不再维护独立账本。
 * 这样做的理由：账本与任务表天然会漂移（回滚、重试、删任务都要对账），
 * 而"一次成片=一次额度"的事实已经完整存在于 knowledge_jobs 里，派生即可，
 * 既不会漏扣也不会重复扣。升级到计费账本时只需替换 usedThisMonth 的实现。
 */
import process from "node:process";
import { listJobs } from "./store";
import { errors } from "../errors";

const DEFAULT_MONTHLY_QUOTA = 20;

export interface QuotaState {
  limit: number;
  used: number;
  remaining: number;
  /** 额度周期起始（当月 1 日 00:00 本地时间）。 */
  periodStart: string;
}

/** 月度额度上限，KV_MONTHLY_QUOTA 覆盖，非法值回落默认值。 */
export function monthlyQuota(): number {
  const raw = Number(process.env.KV_MONTHLY_QUOTA);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MONTHLY_QUOTA;
}

export function monthStart(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
}

/**
 * 当月已用额度 = 当月**进入渲染**的任务数（processing / completed / failed）。
 *
 * 为什么排除 pending：配音接口会先按同一幂等键建任务占位（音轨要落到该任务目录），
 * 此时还没开始渲染。若把 pending 也计入，同一条内容会被重复扣两次额度；
 * 而 failed 仍计入，因为那是一次真实的渲染尝试。
 *
 * 为什么排除 reviewing：批处理里命中 needsCheck 的条目停在待人工核验，
 * 一行字都没出片。若计入额度，用户会"没成片却被扣次数"，与"一次成片=一次额度"矛盾。
 */
export async function usedThisMonth(userId: string): Promise<number> {
  const start = monthStart().getTime();
  const jobs = await listJobs(userId, 1000);
  return jobs.filter((job) => {
    if (new Date(job.createdAt).getTime() < start) return false;
    if (job.status === "processing" || job.status === "completed") return true;
    // 失败要区分阶段：只有**配音已产生计费**（billedChars>0）的失败才算真实消耗，
    // 因为这证明任务已走到配音/渲染；生成阶段就失败的（billedChars=0）不出片也不扣额度，
    // 否则批量里 AI 抖动一次就把用户额度吃掉，与"一次成片=一次额度"矛盾。
    if (job.status === "failed") return (job.billedChars ?? 0) > 0;
    return false;
  }).length;
}

export async function quotaState(userId: string): Promise<QuotaState> {
  const limit = monthlyQuota();
  const used = await usedThisMonth(userId);
  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    periodStart: monthStart().toISOString(),
  };
}

/**
 * 额度校验：不足则整批拒绝（不产生部分提交，PRD §11 边界）。
 * 必须在闸口校验之后、建任务之前调用，避免被拒的请求白占额度。
 */
export async function assertQuotaAvailable(userId: string, need: number): Promise<QuotaState> {
  const state = await quotaState(userId);
  if (state.remaining < need) {
    throw errors.quotaExceeded(
      `本次需 ${need} 次额度，本月剩余 ${state.remaining} 次（上限 ${state.limit} 次/月），已拒绝提交`
    );
  }
  return state;
}
