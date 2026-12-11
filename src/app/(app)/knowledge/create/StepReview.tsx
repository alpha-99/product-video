"use client";

/**
 * Step 2 脚本与分镜核验（核心页，FR-KV-03/04/06，设计原型场景③）。
 *
 * 闸口交互：存在 needsCheck / low 场景时「确认并继续配音」disabled，
 * 前端置灰只是提示；服务端 confirm/render 双重强制校验，绕过也会被拒。
 * 点「逐条核验」→ 徽章转 ok → 解除闸口（本演示通过确认 API 留痕）。
 */
import { useMemo, useState } from "react";
import { Button, VerificationBadge } from "../../../../components/ui";
import { api, messageOf } from "../../../../lib/client/api";
import type { ReviewResponse, Script, Storyboard } from "../../../../lib/client/knowledge-types";
import { SCENE_TYPE_LABELS } from "../../../../shared/knowledge.schema";

export default function StepReview({
  initial,
  mock,
  onBack,
  onConfirmed,
}: {
  initial: ReviewResponse;
  mock: boolean;
  onBack: () => void;
  onConfirmed: (r: ReviewResponse) => void;
}) {
  const [review, setReview] = useState(initial);
  const [confirmedIds, setConfirmedIds] = useState<string[]>(initial.confirmedSceneIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { script, storyboard } = review;
  const pendingScenes = useMemo(
    () => storyboard.scenes
      .map((s, i) => ({ scene: s, index: i + 1 }))
      .filter(({ scene }) => scene.verification.needsCheck || scene.verification.confidence === "low"),
    [storyboard]
  );
  const allCleared = pendingScenes.every(({ scene }) => confirmedIds.includes(scene.id));
  const totalDuration = storyboard.scenes.reduce((sum, s) => sum + s.durationSec, 0);

  function stateOf(sceneId: string): "ok" | "check" | "low" {
    const scene = storyboard.scenes.find((s) => s.id === sceneId);
    if (!scene) return "ok";
    if (confirmedIds.includes(sceneId)) return "ok";
    if (scene.verification.confidence === "low") return "low";
    if (scene.verification.needsCheck) return "check";
    return "ok";
  }

  async function verifyAll() {
    const ids = pendingScenes.map(({ scene }) => scene.id);
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ confirmed: boolean; confirmedAt: string; confirmedBy: string }>(
        "/api/knowledge/confirm",
        { storyboardId: storyboard.scenes[0] ? review.storyboardId : "", confirmedSceneIds: ids }
      );
      setConfirmedIds(ids);
      setReview((r) => ({
        ...r,
        confirmed: res.confirmed,
        confirmedAt: res.confirmedAt,
        confirmedBy: res.confirmedBy,
        confirmedSceneIds: ids,
        gate: { allowed: true, pendingScenes: [], reason: "已人工确认" },
      }));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  function proceed() {
    if (!allCleared) return;
    onConfirmed(review);
  }

  return (
    <>
      {mock && (
        <div className="verify-note warn" role="status">
          <span className="vn-ico" aria-hidden="true">i</span>
          <span>演示模式：AI 未配置密钥，脚本/分镜由确定性 mock 生成（契约与真实生成一致）</span>
        </div>
      )}

      <div
        className={`verify-note ${allCleared ? "good" : "warn"}`}
        role="status"
        id="verify-note"
      >
        <span className="vn-ico" aria-hidden="true">{allCleared ? "✓" : "!"}</span>
        <span>
          {allCleared
            ? `全部内容已核验 · 确认留痕（核验人 + 时间 ${review.confirmedAt ?? "—"}）`
            : `检测到 ${pendingScenes.length} 处需核验内容，请逐条确认后继续`}
        </span>
      </div>

      {error && <div className="error-banner" role="alert" style={{ marginBottom: 16 }}>{error}</div>}

      <div className="create-grid" style={{ gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)" }}>
        <div className="panel">
          <h3>AI 脚本（可编辑）</h3>
          {script?.sections?.map((sec) => (
            <div className="script-block" key={sec.key}>
              <div className="sb-head">
                <b>{sec.label}</b>
                <VerificationBadge state={stateOf(StoryboardSceneIdFromSection(sec, storyboard))} />
              </div>
              <p>{sec.text}</p>
            </div>
          ))}
        </div>

        <div className="panel">
          <h3>分镜 · 五场景 <span className="muted">（时长合计 {totalDuration}s）</span></h3>
          <div className="scene-list">
            {storyboard.scenes.map((scene, i) => {
              const state = stateOf(scene.id);
              const pending = scene.verification.needsCheck || scene.verification.confidence === "low";
              return (
                <div className={`scene-card ${state === "low" ? "flag" : ""}`} key={scene.id}>
                  <div className="sc-no" aria-hidden="true">{i + 1}</div>
                  <div>
                    <div className="sc-top">
                      <span className="sc-type">{SCENE_TYPE_LABELS[scene.type] ?? scene.type}</span>
                      <span className="sc-dur">{scene.durationSec}s</span>
                      <VerificationBadge state={state} compact />
                    </div>
                    <div className="sc-text">{scene.text}</div>
                    <div className="sc-meta">
                      <span className="sc-anim">{scene.animation}</span>
                      {pending && !confirmedIds.includes(scene.id) && (
                        <button
                          type="button"
                          className="sc-fix"
                          onClick={() => setConfirmedIds((ids) => [...ids, scene.id])}
                        >核验此句</button>
                      )}
                      {confirmedIds.includes(scene.id) && <span className="muted">已核验</span>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="wizard-actions">
        <Button variant="ghost" onClick={onBack}>返回修改主题</Button>
        <Button variant="ghost" onClick={verifyAll} disabled={busy || allCleared}>
          {busy ? "确认中…" : "逐条核验"}
        </Button>
        <Button onClick={proceed} disabled={!allCleared} aria-describedby="gate-hint">
          确认并继续配音 →
        </Button>
        <span className="muted" id="gate-hint">
          核验未全部完成前禁止进入渲染（服务端强制校验，前端不可绕过）
        </span>
      </div>
    </>
  );
}

/** 脚本分段与场景的粗略映射：标题→场景1、钩子→1、解释→2、结论→4、结尾→5。 */
function StoryboardSceneIdFromSection(sec: Script["sections"][number], storyboard: Storyboard): string {
  const map: Record<string, number> = {
    title: 0, hook: 0, explanation: 1, conclusion: 3, ending: 4,
  };
  return storyboard.scenes[map[sec.key] ?? 0]?.id ?? "";
}
