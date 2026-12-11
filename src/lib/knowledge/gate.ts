/**
 * 发布前人工确认闸口（FR-KV-06 / R-06，方案 §10.3 底线不可砍）。
 *
 * 核心安全约束：前端按钮 disabled 只是提示，服务端必须强制校验。
 * 任何绕过前端直接调用 /api/knowledge/render 的请求，只要存在未确认的
 * needsCheck / low 场景，一律拒绝，且不产生渲染任务、不扣额度。
 */
import type { Storyboard } from "../../shared/knowledge.schema";
import { errors } from "../errors";

export interface GateState {
  /** 是否允许进入渲染。 */
  allowed: boolean;
  /** 待核验场景序号（1-based），用于前端定位。 */
  pendingScenes: number[];
  reason: string;
}

/**
 * 计算核验闸口状态。
 * 规则：任一场景 verification.needsCheck=true 或 confidence=low 且 storyboard 未确认，
 * 则拦截。confirmedByUser=true 表示用户已逐条确认（确认动作由 confirm API 留痕后置位）。
 */
export function evaluateGate(
  storyboard: Storyboard,
  confirmedByUser: boolean
): GateState {
  if (confirmedByUser) {
    return { allowed: true, pendingScenes: [], reason: "已人工确认" };
  }
  const pendingScenes: number[] = [];
  storyboard.scenes.forEach((scene, i) => {
    if (scene.verification.needsCheck || scene.verification.confidence === "low") {
      pendingScenes.push(i + 1);
    }
  });
  if (pendingScenes.length > 0) {
    return {
      allowed: false,
      pendingScenes,
      reason: `存在 ${pendingScenes.length} 处待核验内容（场景 ${pendingScenes.join("、")}），请在核验页逐条确认后再渲染`,
    };
  }
  return { allowed: true, pendingScenes: [], reason: "无需核验" };
}

/** 服务端强制断言：不满足闸口直接抛领域错误（VALIDATION_ERROR 400）。 */
export function assertRenderAllowed(storyboard: Storyboard, confirmedByUser: boolean): void {
  const gate = evaluateGate(storyboard, confirmedByUser);
  if (!gate.allowed) {
    throw errors.validation(gate.reason, {
      gate: gate.reason,
      pendingScenes: gate.pendingScenes.join(","),
    });
  }
}
