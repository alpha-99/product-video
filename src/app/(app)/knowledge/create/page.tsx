"use client";

/**
 * 科普创作三步向导（设计原型场景②③④，PRD FR-KV-01~08）。
 * 主题输入 → 脚本分镜核验（核心闸口）→ 配音渲染。
 * 状态在页面内以 useState 承接：step 0/1/2；生成结果跨步骤传递。
 *
 * 深链：`/knowledge/create?storyboardId=xxx` 直接进入第 2 步核验。
 * 批量执行器遇到 needsCheck/low 会把该条停在「待核验」，批量页给的就是这条链接 ——
 * 否则那些条目在界面上没有入口，用户只能看到"待核验"却确认不了，等于闸口死锁。
 */
import { useEffect, useState } from "react";
import { Account } from "../../../../components/AppShell";
import { ErrorBanner, Skeleton } from "../../../../components/ui";
import { api, messageOf } from "../../../../lib/client/api";
import type {
  GenerateResponse, ReviewResponse, Script, Storyboard, VoiceResponse,
} from "../../../../lib/client/knowledge-types";
import StepTopic from "./StepTopic";
import StepReview from "./StepReview";
import StepVoice from "./StepVoice";

const STEPS = ["主题输入", "脚本与分镜", "配音与渲染"];

/** GET /api/knowledge/storyboard 的响应（含闸口状态；script 可能为 null）。 */
type StoryboardDeepLink = Omit<ReviewResponse, "script"> & { script: Script | null };

export default function KnowledgeCreatePage() {
  const [step, setStep] = useState(0);
  // 只需要 mock 标记与"已生成"这个事实；具体内容由 review 承载。
  const [gen, setGen] = useState<{ mock: boolean } | null>(null);
  const [review, setReview] = useState<ReviewResponse | null>(null);
  const [voice, setVoice] = useState<VoiceResponse | null>(null);
  const [topic, setTopic] = useState("");
  const [loadingStoryboard, setLoadingStoryboard] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const goTo = (s: number) => setStep(s);

  // 深链：批量页的「去核验」带 storyboardId 进来，直接落到核验步骤。
  useEffect(() => {
    const storyboardId = new URLSearchParams(window.location.search).get("storyboardId");
    if (!storyboardId) return;
    let cancelled = false;
    setLoadingStoryboard(true);
    (async () => {
      try {
        const data = await api.get<StoryboardDeepLink>(
          `/api/knowledge/storyboard?id=${encodeURIComponent(storyboardId)}`
        );
        if (cancelled) return;
        setGen({ mock: false });
        setTopic(data.storyboard.title);
        setReview({
          storyboardId: data.storyboardId,
          storyboard: data.storyboard,
          // 脚本理论上一定存在（分镜由脚本生成）；极端情况下给空壳，核验仍可进行。
          script: data.script ?? { title: data.storyboard.title, sections: [] },
          confirmed: data.confirmed,
          confirmedSceneIds: data.confirmedSceneIds,
          needsCheckSceneIds: data.needsCheckSceneIds,
          lowConfidenceSceneIds: data.lowConfidenceSceneIds,
          confirmedBy: data.confirmedBy,
          confirmedAt: data.confirmedAt,
          gate: data.gate,
        });
        // 已确认过的分镜直接进配音；未确认的停在核验，让用户逐条看。
        setStep(data.confirmed ? 2 : 1);
      } catch (error) {
        if (!cancelled) setLoadError(messageOf(error));
      } finally {
        if (!cancelled) setLoadingStoryboard(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <div className="app-top">
        <div>
          <h1>科普创作</h1>
          <p className="lede">Step {step + 1} / 3 · {["定义主题与输出偏好", "AI 两阶段产出，事实核验是发布前必经闸口", "采购 TTS · 音画同步校验"][step]}</p>
        </div>
        <Account />
      </div>

      <div className="wizard-steps" aria-label="创作步骤">
        {STEPS.map((label, i) => (
          <span
            key={label}
            className={`wstep ${i < step ? "done" : ""} ${i === step ? "cur" : ""}`}
            aria-current={i === step ? "step" : undefined}
          >
            <i aria-hidden="true">{i < step ? "✓" : i + 1}</i>{label}
          </span>
        ))}
      </div>

      {loadingStoryboard && <Skeleton lines={6} />}
      {loadError && (
        <ErrorBanner message={`无法加载待核验分镜：${loadError}`} onRetry={() => window.location.reload()} />
      )}

      {!loadingStoryboard && step === 0 && (
        <StepTopic
          initialTopic={topic}
          onGenerated={(result: GenerateResponse) => {
            setGen({ mock: result.mock });
            setTopic(result.storyboard.title);
            setReview({
              storyboardId: result.storyboardId,
              storyboard: result.storyboard,
              script: result.script,
              confirmed: false,
              confirmedSceneIds: [],
              needsCheckSceneIds: result.storyboard.scenes
                .filter((s) => s.verification.needsCheck).map((s) => s.id),
              lowConfidenceSceneIds: result.storyboard.scenes
                .filter((s) => s.verification.confidence === "low").map((s) => s.id),
              confirmedBy: null,
              confirmedAt: null,
              gate: {
                allowed: false,
                pendingScenes: result.storyboard.scenes
                  .map((s, i) => (s.verification.needsCheck || s.verification.confidence === "low") ? i + 1 : 0)
                  .filter(Boolean),
                reason: "请先核验待确认的场景",
              },
            });
            goTo(1);
          }}
        />
      )}

      {!loadingStoryboard && step === 1 && gen && review && (
        <StepReview
          initial={review}
          mock={gen.mock}
          onBack={() => goTo(0)}
          onConfirmed={(r) => { setReview(r); goTo(2); }}
        />
      )}

      {!loadingStoryboard && step === 2 && gen && review && (
        <StepVoice
          storyboardId={review.storyboardId}
          storyboard={review.storyboard}
          onVoice={(v) => setVoice(v)}
          voice={voice}
          onBack={() => goTo(1)}
        />
      )}
    </>
  );
}

// 供子组件复用的类型导出（避免循环依赖）。
export type { Script, Storyboard };
