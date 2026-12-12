"use client";

/**
 * 批量创作中心（FR-KV-10/11，设计原型场景⑤）。
 *
 * 本页只呈现**服务端真实状态**：批次提交后执行器在后台逐条跑「生成→核验→配音→渲染」，
 * 前端按 3s 轮询 /api/knowledge/batch 取每条任务的 status/reason。
 * 之前版本用 submitted.tasks 把整批渲染成"排队中"，且重试按钮打的是一个只回显计数的假接口，
 * 现在改成读 server tasks + 真实重试/续跑，避免界面比真相乐观。
 */
import { useEffect, useRef, useState } from "react";
import { Account } from "../../../../components/AppShell";
import { BoundaryCard, Button, ErrorBanner, Skeleton } from "../../../../components/ui";
import { api, messageOf, newIdempotencyKey } from "../../../../lib/client/api";
import { useAsync } from "../../../../lib/client/hooks";
import type {
  BatchResponse, BatchRetryResponse, BatchSubmitResponse, BatchTask, QuotaResponse,
} from "../../../../lib/client/knowledge-types";

const STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  pending: "排队中",
  processing: "生成/渲染中",
  reviewing: "待核验",
  completed: "已出片",
  failed: "失败",
  cancelled: "已取消",
};

const STATUS_TONE: Record<string, string> = {
  completed: "var(--success-fg)",
  failed: "var(--error-fg)",
  reviewing: "var(--warning-fg)",
  processing: "var(--info-fg)",
  pending: "var(--muted)",
  queued: "var(--muted)",
  cancelled: "var(--muted)",
};

const ACTIVE = new Set(["queued", "processing"]);

function StatusTag({ status }: { status: string }) {
  const tone = STATUS_TONE[status] ?? "var(--muted)";
  const label = STATUS_LABEL[status] ?? status;
  return (
    <span style={{ color: tone, display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span
        aria-hidden="true"
        style={{ width: 7, height: 7, borderRadius: "50%", background: tone, display: "inline-block" }}
      />
      {label}
    </span>
  );
}

export default function BatchPage() {
  const batch = useAsync<BatchResponse>(() => api.get<BatchResponse>("/api/knowledge/batch"), {
    cacheKey: "kv-batch",
  });
  // 额度与提交校验同源（/api/knowledge/quota），不在前端写死数字。
  const quota = useAsync<QuotaResponse>(() => api.get<QuotaResponse>("/api/knowledge/quota"), {
    cacheKey: "kv-quota",
  });
  const [topicsText, setTopicsText] = useState(
    "为什么天空是蓝色的？\n为什么飞机窗户是圆角的？\n为什么手机电池别充到 100%？\n为什么海水是咸的？"
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<BatchSubmitResponse | null>(null);
  const [onlyFailed, setOnlyFailed] = useState(false);

  const topics = topicsText.split("\n").map((t) => t.trim()).filter(Boolean);
  const overLimit = topics.length > 30;
  const remaining = quota.data?.remaining ?? 0;
  const overQuota = quota.data ? topics.length > remaining : false;

  const latest = batch.data?.latest ?? null;
  const isActive = Boolean(latest && ACTIVE.has(latest.status));

  // 轮询：批次在跑就每 3s 拉一次真实进度；批次结束自动停（不会一直打接口）。
  const reloadRef = useRef(batch.reload);
  reloadRef.current = batch.reload;
  const reloadQuotaRef = useRef(quota.reload);
  reloadQuotaRef.current = quota.reload;
  useEffect(() => {
    if (!isActive) return;
    const timer = setInterval(() => {
      reloadRef.current();
      reloadQuotaRef.current();
    }, 3000);
    return () => clearInterval(timer);
  }, [isActive]);

  // 任务明细以服务端为准；提交瞬间 latest 还没刷新时才回落到 just-submitted 的占位。
  const tasks: BatchTask[] =
    latest?.tasks ??
    submitted?.tasks ??
    (latest
      ? latest.topics.map((topic, i) => ({ index: i + 1, topic, status: latest.status, reason: "" }))
      : []);

  const total = latest?.total ?? submitted?.total ?? topics.length;
  const failedTasks = tasks.filter((t) => t.status === "failed");
  const reviewing = tasks.filter((t) => t.status === "reviewing").length;
  const succeededCount = latest?.succeeded ?? tasks.filter((t) => t.status === "completed").length;
  const failedCount = latest?.failed ?? failedTasks.length;
  const processing = Math.max(total - succeededCount - failedCount - reviewing, 0);
  const okPct = total > 0 ? Math.round((succeededCount / total) * 100) : 0;
  const failPct = total > 0 ? Math.round((failedCount / total) * 100) : 0;
  const reviewPct = total > 0 ? Math.round((reviewing / total) * 100) : 0;
  const visibleTasks = onlyFailed
    ? tasks.filter((t) => t.status === "failed" || t.status === "reviewing")
    : tasks;

  async function submitBatch() {
    if (topics.length === 0 || overLimit || overQuota) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.post<BatchSubmitResponse>("/api/knowledge/batch", {
        topics, duration: 30, audience: "general", style: "tech", voice: "female-warm",
      }, { idempotencyKey: newIdempotencyKey() });
      setSubmitted(res);
      setNotice(`批次已提交（${res.total} 条），执行器已启动，下方按条更新进度`);
      batch.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function retryFailed() {
    if (!latest || failedTasks.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.post<BatchRetryResponse>(
        `/api/knowledge/batch/${latest.id}/retry`,
        { indexes: failedTasks.map((t) => t.index) }
      );
      const skippedText = res.skipped.length
        ? `（${res.skipped.length} 条已达重试上限或已成功，未重复扣费）`
        : "";
      setNotice(`${res.message}${skippedText}`);
      batch.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function resumeBatch() {
    if (!latest) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.post<{ started: boolean; message?: string }>(
        `/api/knowledge/batch/${latest.id}/run`,
        {}
      );
      setNotice(res.message ?? "已请求续跑");
      batch.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="app-top">
        <div>
          <h1>批量创作中心</h1>
          <p className="lede">一次输入多个主题，共享配置，逐条生成与渲染，失败项单独重试</p>
        </div>
        <div className="who">剩余额度 <b className="tabular">{quota.data ? remaining : "—"}</b></div>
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
              description={overQuota ? `剩余 ${remaining} 次，额度不足将整批拒绝` : "额度不足则整批拒绝，不产生部分提交"}
              action={
                <Button
                  size="sm"
                  onClick={submitBatch}
                  disabled={busy || topics.length === 0 || overLimit || overQuota}
                >{busy ? "提交中…" : "提交批量生成"}</Button>
              }
            />
          </div>
          {notice && (
            <div className="align-note" role="status" style={{ marginTop: 16 }}>
              {notice}
            </div>
          )}
          {error && <div style={{ marginTop: 16 }}><ErrorBanner message={error} onRetry={() => setError(null)} /></div>}
        </div>

        <div className="panel">
          <h3>
            当前批次{" "}
            <span className="muted">{latest ? `#${latest.id.slice(0, 8)}` : "暂无批次"}</span>
            {isActive && <span className="muted"> · 执行中，自动刷新</span>}
          </h3>
          {batch.loading ? <Skeleton lines={5} /> : batch.error ? (
            <ErrorBanner message={batch.error} onRetry={batch.reload} />
          ) : !latest ? (
            <p className="muted">还没有批次。左侧填主题后提交，执行器会逐条生成与渲染。</p>
          ) : (
            <>
              <div className="batch-stat">
                <span>成功 <b style={{ color: "var(--success-fg)" }}>{succeededCount}</b></span>
                <span>失败 <b style={{ color: "var(--error-fg)" }}>{failedCount}</b></span>
                <span>待核验 <b style={{ color: "var(--warning-fg)" }}>{reviewing}</b></span>
                <span>处理中 <b>{processing}</b></span>
              </div>
              <div
                className="track split"
                style={{ marginBottom: 16 }}
                role="img"
                aria-label={`成功 ${okPct}%，失败 ${failPct}%，待核验 ${reviewPct}%`}
              >
                <span className="seg-ok" style={{ width: `${okPct}%` }} />
                <span
                  className="seg-fail"
                  style={{ width: `${failPct}%`, background: "var(--error-fg)" }}
                />
                <span
                  style={{
                    width: `${reviewPct}%`,
                    background: "var(--warning-fg)",
                    display: "block",
                    height: "100%",
                  }}
                />
              </div>

              <label className="muted" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={onlyFailed}
                  onChange={(e) => setOnlyFailed(e.target.checked)}
                />
                只看失败 / 待核验（{failedCount + reviewing} 条）
              </label>

              <div style={{ marginTop: 12 }}>
                {visibleTasks.length === 0 ? (
                  <p className="muted">没有符合条件的条目。</p>
                ) : (
                  visibleTasks.map((task) => (
                    <div className="batch-task" key={task.index}>
                      <span>主题 {task.index} · {task.topic}</span>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 10,
                          flexWrap: "wrap",
                          justifyContent: "flex-end",
                        }}
                      >
                        <StatusTag status={task.status} />
                        {(task.status === "failed" || task.status === "reviewing") && task.reason && (
                          <span className="muted" style={{ maxWidth: 320, textAlign: "right" }}>
                            {task.reason}
                          </span>
                        )}
                        {task.needsReview && task.storyboardId && (
                          <a href={`/knowledge/create?storyboardId=${task.storyboardId}`}>去核验 →</a>
                        )}
                        {task.status === "completed" && task.jobId && (
                          <a href={`/api/knowledge/jobs/${task.jobId}/download?kind=video`}>下载</a>
                        )}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={retryFailed}
                  disabled={busy || failedTasks.length === 0}
                >
                  重试失败项{failedTasks.length > 0 ? `（${failedTasks.length}）` : ""}
                </Button>
                {isActive && (
                  <Button variant="ghost" size="sm" onClick={resumeBatch} disabled={busy}>
                    继续执行
                  </Button>
                )}
              </div>
              <p className="muted" style={{ marginTop: 10 }}>
                重试只重置失败项（attempt +1，达到上限后不再重试），已成功项不重复扣费；
                待核验项需先在核验页逐条确认，否则重跑仍会被闸口挡回。
              </p>
            </>
          )}
        </div>
      </div>
    </>
  );
}
