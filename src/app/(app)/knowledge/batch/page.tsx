"use client";

/** 批量创作中心（FR-KV-10/11，设计原型场景⑤）：主题列表 + 共享配置 + 批次进度 + 失败重试。 */
import { useState } from "react";
import { Account } from "../../../../components/AppShell";
import { BoundaryCard, Button, ErrorBanner, Skeleton, VerificationBadge } from "../../../../components/ui";
import { api, messageOf, newIdempotencyKey } from "../../../../lib/client/api";
import { useAsync } from "../../../../lib/client/hooks";
import type { BatchResponse, BatchSubmitResponse } from "../../../../lib/client/knowledge-types";

const QUOTA = 48;

export default function BatchPage() {
  const batch = useAsync<BatchResponse>(() => api.get<BatchResponse>("/api/knowledge/batch"), {
    cacheKey: "kv-batch",
  });
  const [topicsText, setTopicsText] = useState(
    "为什么天空是蓝色的？\n为什么飞机窗户是圆角的？\n为什么手机电池别充到 100%？\n为什么海水是咸的？"
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<BatchSubmitResponse | null>(null);

  const topics = topicsText.split("\n").map((t) => t.trim()).filter(Boolean);
  const overLimit = topics.length > 30;
  const overQuota = topics.length > QUOTA;

  async function submitBatch() {
    if (topics.length === 0 || overLimit || overQuota) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<BatchSubmitResponse>("/api/knowledge/batch", {
        topics, duration: 30, audience: "general", style: "tech", voice: "female-warm",
      }, { idempotencyKey: newIdempotencyKey() });
      setSubmitted(res);
      batch.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function retryFailed() {
    const indexes = (batch.data?.tasks ?? [])
      .filter((t) => t.status === "failed")
      .map((t) => t.index);
    if (!indexes.length) return;
    try {
      await api.post(`/api/knowledge/batch/${batch.data?.id}/retry`, { failedIndexes: indexes });
      batch.reload();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  const total = batch.data?.total ?? 20;
  const succeeded = batch.data?.succeeded ?? 17;
  const failed = batch.data?.failed ?? 3;
  const okPct = Math.round((succeeded / total) * 100);
  const failPct = Math.round((failed / total) * 100);

  return (
    <>
      <div className="app-top">
        <div>
          <h1>批量创作中心</h1>
          <p className="lede">一次输入多个主题，共享配置，失败项单独重试</p>
        </div>
        <div className="who">剩余额度 <b className="tabular">{QUOTA}</b></div>
      </div>

      <div className="create-grid">
        <div className="panel">
          <h3>主题列表 <span className="muted">每行一个 · 已填 {topics.length} / 30</span></h3>
          <textarea
            className="batch-input"
            aria-label="批量主题输入"
            value={topicsText}
            onChange={(e) => setTopicsText(e.target.value)}
          />
          <div className="muted" style={{ marginTop: 8 }}>
            {overLimit ? "已超过 30 个上限，提交已禁用" : "上限 30 个 · 超出禁用提交"}
          </div>

          <h3 style={{ marginTop: 24 }}>共享配置</h3>
          <div className="chip-row">
            <span className="chip">时长 30s</span>
            <span className="chip">受众 大众</span>
            <span className="chip">风格 科技知识</span>
            <span className="chip">音色 知性女声</span>
          </div>

          <div style={{ marginTop: 24 }}>
            <BoundaryCard
              title={`将消耗 ${topics.length} 次额度`}
              description={overQuota ? `剩余 ${QUOTA} 次，额度不足将整批拒绝` : "额度不足则整批拒绝，不产生部分提交"}
              action={
                <Button
                  size="sm"
                  onClick={submitBatch}
                  disabled={busy || topics.length === 0 || overLimit || overQuota}
                >{busy ? "提交中…" : "提交批量生成"}</Button>
              }
            />
          </div>
          {error && <div style={{ marginTop: 16 }}><ErrorBanner message={error} onRetry={() => setError(null)} /></div>}
          {submitted && (
            <div className="align-note" role="status" style={{ marginTop: 16 }}>
              ✓ 已提交 {submitted.total} 条任务，扣除 {submitted.consumed} 次额度 · 批次 {submitted.batchId}
            </div>
          )}
        </div>

        <div className="panel">
          <h3>当前批次 <span className="muted">#KV-2081</span></h3>
          {batch.loading ? <Skeleton lines={5} /> : batch.error ? (
            <ErrorBanner message={batch.error} onRetry={batch.reload} />
          ) : (
            <>
              <div className="batch-stat">
                <span>成功 <b style={{ color: "var(--success-fg)" }}>{succeeded}</b></span>
                <span>失败 <b style={{ color: "var(--error-fg)" }}>{failed}</b></span>
                <span>处理中 <b>{Math.max(total - succeeded - failed, 0)}</b></span>
              </div>
              <div className="track split" style={{ marginBottom: 16 }} role="img" aria-label={`成功 ${okPct}%，失败 ${failPct}%`}>
                <span className="seg-ok" style={{ width: `${okPct}%` }} />
                <span className="seg-fail" style={{ width: `${failPct}%` }} />
              </div>
              {(batch.data?.tasks ?? []).map((task) => (
                <div className="batch-task" key={task.index}>
                  <span>主题 {task.index} · {task.topic}</span>
                  {task.status === "failed" ? (
                    <span><VerificationBadge state="low" /> <span className="muted">{task.reason}</span></span>
                  ) : (
                    <VerificationBadge state="ok" />
                  )}
                </div>
              ))}
              <Button variant="ghost" size="sm" style={{ marginTop: 12 }} onClick={retryFailed}>
                只看失败 · 重试失败项
              </Button>
              <p className="muted" style={{ marginTop: 10 }}>
                重试仅对失败项重新入队，已成功项不重复扣费（沿用 retry 口径）。
              </p>
            </>
          )}
        </div>
      </div>
    </>
  );
}
