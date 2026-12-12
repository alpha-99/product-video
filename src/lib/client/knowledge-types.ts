/** 科普视频 V2 前端 DTO：与 /api/knowledge/* 响应对齐。 */
import type {
  GenerateResult,
  ReviewStateDto,
  InsightsDto,
  Script,
  Storyboard,
} from "../../shared/knowledge.schema";

export type { Script, Storyboard, InsightsDto, ReviewStateDto };

export interface GenerateResponse extends GenerateResult {
  scriptId: string;
  storyboardId: string;
  mock: boolean;
  retries: number;
}

export interface GateStateDto {
  allowed: boolean;
  pendingScenes: number[];
  reason: string;
}

export interface ReviewResponse extends ReviewStateDto {
  gate: GateStateDto;
}

export interface SceneAudioDto {
  index: number;
  audioPath: string;
  durationSec: number;
}

export interface VoiceResponse {
  provider: string;
  voice: string;
  voiceId?: string;
  speed: number;
  billedChars: number;
  alignmentErrorSec: number;
  audioPath: string;
  subtitlePath: string;
  srt: string;
  mock: boolean;
  sceneAudio?: SceneAudioDto[];
  timingPath?: string | null;
  warnings?: string[];
}

export interface RenderResponse {
  jobId: string;
  status: string;
  created: boolean;
  outputPath: string | null;
}

export interface JobResponse {
  id: string;
  status: "pending" | "processing" | "completed" | "failed";
  outputPath: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
  billedChars?: number;
  provider?: string;
  downloadPath?: string | null;
}

export interface BatchTask {
  index: number;
  topic: string;
  /** queued / pending / processing / reviewing / completed / failed / cancelled */
  status: string;
  reason: string;
  jobId?: string | null;
  storyboardId?: string | null;
  needsReview?: boolean;
}

/** 批次记录（服务端真实入库，统计口径取自批次自身）。 */
export interface BatchRecord {
  id: string;
  topics: string[];
  config: Record<string, unknown>;
  total: number;
  succeeded: number;
  failed: number;
  status: string;
  createdAt: string;
  tasks?: BatchTask[];
}

export interface BatchResponse {
  batches: BatchRecord[];
  latest: BatchRecord | null;
}

export interface BatchRetryResponse {
  batchId: string;
  retried: BatchTask[];
  skipped: BatchTask[];
  consumed: number;
  executor: string;
  message: string;
}

export interface BatchSubmitResponse {
  batchId: string;
  total: number;
  consumed: number;
  status: string;
  executor: string;
  message?: string;
  tasks: BatchTask[];
}

/** 月度额度快照（真实派生自当月任务数）。 */
export interface QuotaResponse {
  limit: number;
  used: number;
  remaining: number;
  periodStart: string;
}
