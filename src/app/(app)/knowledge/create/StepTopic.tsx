"use client";

/** Step 1 主题输入（FR-KV-01，设计原型场景②）：空主题字段级错误、不调 AI。 */
import { useState } from "react";
import { Button, Field, Skeleton } from "../../../../components/ui";
import { api, messageOf, newIdempotencyKey } from "../../../../lib/client/api";
import type { GenerateResponse } from "../../../../lib/client/knowledge-types";

const DURATIONS = [15, 30] as const;
const AUDIENCES = [
  { value: "general", label: "普通大众" },
  { value: "student", label: "中小学生" },
  { value: "enthusiast", label: "发烧友" },
];
const STYLES = [
  { value: "tech", label: "科技知识" },
  { value: "minimal", label: "极简知识" },
];

export default function StepTopic({
  initialTopic,
  onGenerated,
}: {
  initialTopic: string;
  onGenerated: (result: GenerateResponse) => void;
}) {
  const [topic, setTopic] = useState(initialTopic || "为什么天空是蓝色的？");
  const [duration, setDuration] = useState<15 | 30>(30);
  const [audience, setAudience] = useState("general");
  const [style, setStyle] = useState("tech");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const len = Array.from(topic).length;

  async function submit() {
    if (!topic.trim()) {
      setError("请输入科普主题");
      return;
    }
    if (len > 120) {
      setError("主题不能超过 120 字");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const result = await api.post<GenerateResponse>("/api/knowledge/generate", {
        topic: topic.trim(), duration, audience, style,
      }, { idempotencyKey: newIdempotencyKey() });
      onGenerated(result);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="create-grid">
      <div className="panel">
        <h3 style={{ marginBottom: "var(--sp-4)" }}>视频主题</h3>
        <div className="field">
          <label htmlFor="kv-topic">输入一个知识问题或知识点</label>
          <textarea
            id="kv-topic"
            className="batch-input"
            style={{ minHeight: 92 }}
            placeholder="例如：为什么天空是蓝色的？"
            value={topic}
            maxLength={120}
            onChange={(e) => { setTopic(e.target.value); if (error) setError(null); }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "kv-topic-err" : "kv-topic-hint"}
          />
          {error ? (
            <span className="hint err" id="kv-topic-err" role="alert">{error}</span>
          ) : (
            <span className="hint" id="kv-topic-hint">
              必填 · ≤120 字（当前 {len}）。空主题不会调用 AI。科普主题将强制事实核验。
            </span>
          )}
        </div>

        <div className="field" style={{ marginTop: 20 }}>
          <label>视频时长</label>
          <div className="chip-row" role="group" aria-label="视频时长">
            {DURATIONS.map((d) => (
              <button
                key={d}
                type="button"
                className="chip"
                aria-pressed={duration === d}
                onClick={() => setDuration(d)}
              >{d} 秒</button>
            ))}
          </div>
        </div>

        <div className="field" style={{ marginTop: 20 }}>
          <label htmlFor="kv-aud">目标受众</label>
          <select id="kv-aud" value={audience} onChange={(e) => setAudience(e.target.value)}>
            {AUDIENCES.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </select>
        </div>

        <div className="field" style={{ marginTop: 20 }}>
          <label htmlFor="kv-sty">视觉风格</label>
          <select id="kv-sty" value={style} onChange={(e) => setStyle(e.target.value)}>
            {STYLES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </div>

        <div className="wizard-actions">
          <Button onClick={submit} disabled={busy}>
            {busy ? "生成中…" : "生成脚本与分镜 →"}
          </Button>
          <span className="muted">将消耗 1 次额度 · AI 两阶段生成（脚本 → 分镜）</span>
        </div>
        {busy && <div style={{ marginTop: 16 }}><Skeleton lines={5} /></div>}
      </div>

      <div className="preview-wrap">
        <div className="phone" aria-label="9:16 视频预览示意">
          <span className="ph-tag">KNOWLEDGE · {duration}S</span>
          <span className="ph-title">主题预览<br />将在此呈现</span>
          <span className="ph-sub">五场景结构：Hook → Explanation → Diagram → Highlight → Ending</span>
          <span className="ph-cta">关注我 · 每天学一点</span>
        </div>
        <div className="preview-cap">9:16 示意 · 深色科普风（沿用工程预览组件）</div>
      </div>
    </div>
  );
}
