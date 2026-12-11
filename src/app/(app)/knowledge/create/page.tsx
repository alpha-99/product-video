"use client";

/**
 * 科普创作三步向导（设计原型场景②③④，PRD FR-KV-01~08）。
 * 主题输入 → 脚本分镜核验（核心闸口）→ 配音渲染。
 * 状态在页面内以 useState 承接：step 0/1/2；生成结果跨步骤传递。
 */
import { useState } from "react";
import { Account } from "../../../../components/AppShell";
import type {
  GenerateResponse, ReviewResponse, Script, Storyboard, VoiceResponse,
} from "../../../../lib/client/knowledge-types";
import StepTopic from "./StepTopic";
import StepReview from "./StepReview";
import StepVoice from "./StepVoice";

const STEPS = ["主题输入", "脚本与分镜", "配音与渲染"];

export default function KnowledgeCreatePage() {
  const [step, setStep] = useState(0);
  const [gen, setGen] = useState<GenerateResponse | null>(null);
  const [review, setReview] = useState<ReviewResponse | null>(null);
  const [voice, setVoice] = useState<VoiceResponse | null>(null);
  const [topic, setTopic] = useState("");

  const goTo = (s: number) => setStep(s);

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

      {step === 0 && (
        <StepTopic
          initialTopic={topic}
          onGenerated={(result) => {
            setGen(result);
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

      {step === 1 && gen && review && (
        <StepReview
          initial={review}
          mock={gen.mock}
          onBack={() => goTo(0)}
          onConfirmed={(r) => { setReview(r); goTo(2); }}
        />
      )}

      {step === 2 && gen && review && (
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
