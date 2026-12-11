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

export interface VoiceResponse {
  provider: string;
  voice: string;
  speed: number;
  billedChars: number;
  alignmentErrorSec: number;
  audioPath: string;
  subtitlePath: string;
  srt: string;
  mock: boolean;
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
}

export interface BatchTask {
  index: number;
  topic: string;
  status: string;
  reason: string;
}

export interface BatchResponse {
  id: string;
  topics: string[];
  config: Record<string, unknown>;
  total: number;
  succeeded: number;
  failed: number;
  status: string;
  createdAt: string;
  tasks: BatchTask[];
}

export interface BatchSubmitResponse {
  batchId: string;
  total: number;
  consumed: number;
  jobs: Array<{ topic: string; jobId: string; status: string }>;
}
