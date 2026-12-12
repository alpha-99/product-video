"use client";

/**
 * Step 3 配音字幕与渲染（FR-KV-07/08，设计原型场景④）。
 * 音色三选一（授权音色）→ 语速 → 字幕开关 → 音画对齐提示 → 渲染进度 → 下载。
 */
import { useRef, useState } from "react";
import { Button, VerificationBadge } from "../../../../components/ui";
import { api, messageOf, newIdempotencyKey } from "../../../../lib/client/api";
import { usePolling } from "../../../../lib/client/hooks";
import type {
  JobResponse, RenderResponse, Storyboard, VoiceResponse,
} from "../../../../lib/client/knowledge-types";

const VOICES = [
  { id: "female-warm", name: "知性女声", desc: "普通话 · 授权音色", tone: "var(--gold)" },
  { id: "male-calm", name: "沉稳男声", desc: "普通话 · 授权音色", tone: "var(--brand)" },
  { id: "female-bright", name: "亲和女声", desc: "普通话 · 授权音色", tone: "var(--info)" },
];

export default function StepVoice({
  storyboardId,
  storyboard,
  voice,
  onVoice,
  onBack,
}: {
  storyboardId: string;
  storyboard: Storyboard;
  voice: VoiceResponse | null;
  onVoice: (v: VoiceResponse) => void;
  onBack: () => void;
}) {
  const [voiceId, setVoiceId] = useState("female-warm");
  const [speed, setSpeed] = useState(1);
  const [subtitle, setSubtitle] = useState(true);
  const [progress, setProgress] = useState(0);
  const [jobId, setJobId] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "voicing" | "rendering" | "completed" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const idemRef = useRef(newIdempotencyKey());

  const totalDuration = storyboard.scenes.reduce((sum, s) => sum + s.durationSec, 0);

  async function startRender() {
    setError(null);
    setBusy(true);
    setStatus("voicing");
    try {
      // TTS 合成（服务端按量计费、记录 provider/billed_chars）。
      const v = await api.post<VoiceResponse>("/api/knowledge/voice", {
        storyboardId, voice: voiceId, speed, subtitle, idempotencyKey: idemRef.current,
      });
      onVoice(v);
      setStatus("rendering");
      setProgress(20);
      // 提交渲染：服务端强制核验闸口（此处 review 已确认）。
      const r = await api.post<RenderResponse>("/api/knowledge/render", {
        storyboardId, voice: voiceId, speed, subtitle, idempotencyKey: idemRef.current,
      });
      setJobId(r.jobId);
    } catch (e) {
      setError(messageOf(e));
      setStatus("failed");
    } finally {
      setBusy(false);
    }
  }

  // 轮询真实任务状态（服务端渲染器写入，不再由前端推进）。
  // 进度只按阶段给粗粒度值：没有逐帧进度就绝不伪造百分比。
  usePolling(() => {
    if (!jobId) return;
    api.get<JobResponse>(`/api/knowledge/jobs/${jobId}`)
      .then((j) => {
        if (j.status === "pending") setProgress(20);
        if (j.status === "processing") { setProgress(60); setStatus("rendering"); }
        if (j.status === "completed") { setProgress(100); setStatus("completed"); }
        if (j.status === "failed") { setError(j.errorMessage ?? "渲染失败"); setStatus("failed"); }
      })
      .catch(() => undefined);
  }, Boolean(jobId) && (status === "rendering" || status === "voicing"), 1200);

  const download = (kind: "video" | "audio" | "subtitle") => {
    if (!jobId) return;
    window.location.href = `/api/knowledge/jobs/${jobId}/download?kind=${kind}`;
  };

  return (
    <div className="create-grid">
      <div className="panel">
        <h3 style={{ marginBottom: 12 }}>旁白音色</h3>
        <div className="voice-grid" role="group" aria-label="旁白音色">
          {VOICES.map((v) => (
            <button
              key={v.id}
              type="button"
              className={`voice-card ${voiceId === v.id ? "selected" : ""}`}
              aria-pressed={voiceId === v.id}
              onClick={() => setVoiceId(v.id)}
            >
              <b><span className="vc-tone" style={{ background: v.tone }} />{v.name}</b>
              <span>{v.desc}</span>
            </button>
          ))}
        </div>

        <div className="speed-row">
          <span className="muted" style={{ minWidth: 34 }}>语速</span>
          <input
            type="range" min={0.6} max={1.4} step={0.1} value={speed}
            aria-label="语速" onChange={(e) => setSpeed(Number(e.target.value))}
          />
          <span className="sp-val tabular">{speed.toFixed(1)}×</span>
        </div>

        <div className="switch-row">
          <span>显示字幕</span>
          <button
            type="button" className="sw" role="switch"
            aria-checked={subtitle} aria-label="显示字幕"
            onClick={() => setSubtitle((s) => !s)}
          />
        </div>

        <div className={`align-note ${voice && voice.alignmentErrorSec > 0.5 ? "warn" : ""}`} role="status">
          {voice ? (
            voice.alignmentErrorSec > 0.5 ? (
              <>⚠ 音画时长偏差 {voice.alignmentErrorSec.toFixed(2)}s 超过 0.5s，建议回上一步调整分镜时长</>
            ) : (
              <>✓ 音画对齐校验通过 · {storyboard.scenes.length} 场景最大误差 {voice.alignmentErrorSec.toFixed(2)}s（阈值 ≤0.5s）</>
            )
          ) : (
            <>提交后服务端校验音画对齐 · 阈值 ≤0.5s/场景 · 字幕按真实时间戳生成</>
          )}
        </div>

        {voice?.warnings?.map((w) => (
          <div key={w} className="align-note warn" role="status" style={{ marginTop: 8 }}>⚠ {w}</div>
        ))}

        {voice && (
          <div className="muted" style={{ marginTop: 10 }}>
            TTS 供应商：{voice.mock ? "演示音轨（未配置真实 TTS）" : voice.provider} · 计费字符 {voice.billedChars} · 计量由服务端记录（客户端不可篡改）
          </div>
        )}

        <div className="render-prog">
          <div className="rp-head">
            <span>渲染进度</span>
            <span className="tabular">
              {status === "idle" ? "待开始" : status === "failed" ? "失败" : status === "completed" ? "已完成 100%" : `渲染中 ${progress}%`}
            </span>
          </div>
          <div className="track" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
            <i style={{ width: `${progress}%` }} />
          </div>
        </div>

        {error && <div className="error-banner" role="alert" style={{ marginTop: 16 }}>{error}</div>}

        <div className="wizard-actions">
          <Button variant="ghost" onClick={onBack} disabled={busy}>返回修改分镜</Button>
          <Button onClick={startRender} disabled={busy || status === "completed"}>
            {status === "idle" ? "开始渲染" : busy ? "处理中…" : status === "completed" ? "已完成" : "重新渲染"}
          </Button>
          <Button
            variant="ghost"
            disabled={status !== "completed" || !jobId}
            onClick={() => download("video")}
          >
            下载 MP4
          </Button>
        </div>

        {voice && jobId && (
          <div className="muted" style={{ marginTop: 10, display: "flex", gap: 14, flexWrap: "wrap" }}>
            <a href={`/api/knowledge/jobs/${jobId}/download?kind=audio`}>试听旁白 mp3</a>
            <a href={`/api/knowledge/jobs/${jobId}/download?kind=subtitle`}>下载字幕 srt</a>
          </div>
        )}
      </div>

      <div className="preview-wrap">
        <div className="phone" aria-label="9:16 成片预览">
          <span className="ph-tag">KNOWLEDGE · {totalDuration}S</span>
          <span className="ph-title">{storyboard.title.split("？")[0]}<br />是蓝色的？</span>
          <span className="ph-sub">{storyboard.scenes[1]?.text ?? ""}</span>
          <span className="ph-cta">关注我 · 每天学一点</span>
        </div>
        <div className="preview-cap">9:16 成片预览 · 字幕随旁白同步出现</div>
        <div style={{ marginTop: 12, textAlign: "center" }}>
          <VerificationBadge state="ok" />
        </div>
      </div>
    </div>
  );
}
