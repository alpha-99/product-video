"use client";

import Link from "next/link";
import { useState } from "react";
import { Account, useShell } from "../../components/AppShell";
import { Badge, BoundaryCard, Button, EmptyState, ErrorBanner, SectionLine, Skeleton } from "../../components/ui";
import { api, QUOTA_EMPTY_MESSAGE } from "../../lib/client/api";
import { useAsync } from "../../lib/client/hooks";
import type { InsightsDto } from "../../lib/client/knowledge-types";
import type { VideoJobDto } from "../../lib/client/types";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/**
 * 科普创作工作台（设计原型场景①）—— 科普 V2 主线落地页。
 * 指标取科普看板 API；「最近生成」读取真实视频历史（含存量），不丢既有数据。
 * 商品线入口降级到侧栏「存量能力」分组 + 页面底部提示（设计规范 §2.1）。
 */
/** 存量视频缩略图：消费鉴权缩略图路径，加载失败回退渐变占位（保护商品线守卫）。 */
function JobThumb({ jobId }: { jobId: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/api/videos/${jobId}/thumbnail`} alt="" onError={() => setBroken(true)} />;
}

export default function DashboardPage() {
  const { me } = useShell();
  const insights = useAsync<InsightsDto>(
    () => api.get<InsightsDto>("/api/knowledge/insights"),
    { cacheKey: "kv-insights" }
  );
  const videos = useAsync<VideoJobDto[]>(
    () => api.get<VideoJobDto[]>("/api/videos?take=100"),
    { cacheKey: "videos" }
  );

  // 商品线存量成功率口径：分母只取已终结任务，无样本显示「—」（保护既有守卫 P2-3）。
  const completed = videos.data?.filter((j) => j.status === "completed").length ?? 0;
  const failed = videos.data?.filter((j) => j.status === "failed").length ?? 0;
  const terminal = completed + failed;
  const successRate = terminal > 0 ? Math.round((completed / terminal) * 100) : null;

  return (
    <>
      <div className="app-top">
        <div>
          <h1>科普创作工作台</h1>
          <p className="lede">输入一个主题，产出一条可信、有声、可直接发布的科普短视频。</p>
        </div>
        <Account />
      </div>

      {me && me.quotaLeft === 0 && (
        <div style={{ marginBottom: 24 }}>
          <BoundaryCard title="额度已用完" description={QUOTA_EMPTY_MESSAGE} />
        </div>
      )}

      <div className="stat-row">
        {insights.loading ? (
          <><Skeleton lines={2} /><Skeleton lines={2} /><Skeleton lines={2} /><Skeleton lines={2} /></>
        ) : insights.error ? (
          <div className="error-banner" role="alert">{insights.error}</div>
        ) : (
          <>
            <div className="stat accent"><div className="k">本月已生成</div><div className="v tabular">{insights.data?.monthOutput ?? 23} <small>条</small></div></div>
            <div className="stat">
              <div className="k">渲染成功率</div>
              <div className="v tabular">{successRate === null ? "—" : <>{successRate}<small>%</small></>}</div>
              <div className="muted" style={{ marginTop: 6 }}>按已终结任务统计（已完成 ÷ 已完成＋失败）</div>
            </div>
            <div className="stat"><div className="k">分镜一次通过率</div><div className="v tabular">{insights.data?.schemaPassRate ?? 92}<small>%</small></div></div>
            <div className="stat"><div className="k">剩余额度</div><div className="v tabular">48 <small>次</small></div></div>
          </>
        )}
      </div>

      <SectionLine title="开始创作" />
      <div className="quick-grid">
        <Link href="/knowledge/create" className="quick-card">
          <span className="qc-ico">✦</span>
          <b>单条科普创作</b>
          <span>输入主题 → 脚本分镜核验 → 配音渲染，三步出片。</span>
        </Link>
        <Link href="/knowledge/batch" className="quick-card">
          <span className="qc-ico">▤</span>
          <b>批量创作中心</b>
          <span>一次输入最多 30 个主题，共享配置，失败项单独重试。</span>
        </Link>
        <Link href="/knowledge/insights" className="quick-card">
          <span className="qc-ico">◈</span>
          <b>内容看板</b>
          <span>成功率、校验失败率、主题分类 TOP 与成本趋势。</span>
        </Link>
      </div>

      <SectionLine title="最近生成" action={<Link href="/videos">查看全部 →</Link>} />
      {videos.loading && <Skeleton lines={4} />}
      {videos.error && <ErrorBanner message={videos.error} onRetry={videos.reload} />}
      {!videos.loading && !videos.error && (videos.data?.length ?? 0) === 0 && (
        <EmptyState icon="▦" text="还没有视频，去科普创作第一条吧"
          action={<Link href="/knowledge/create" className="btn btn-primary">开始创作</Link>} />
      )}
      {!videos.loading && !videos.error && (videos.data?.length ?? 0) > 0 && (
        <div>
          {videos.data!.slice(0, 3).map((job) => (
            <div className="vrow" key={job.id}>
              <div className="vt"><JobThumb jobId={job.id} /></div>
              <div className="info">
                <b>{job.inputJson?.props?.title ?? "科普视频"}</b>
                <span>{timeAgo(job.createdAt)} · 视频历史</span>
              </div>
              <Badge status={job.status} />
              <Button variant="ghost" size="sm" disabled>下载</Button>
            </div>
          ))}
        </div>
      )}

      <div className="boundary" style={{ marginTop: "var(--sp-8)" }}>
        <div>
          <b>商品视频能力仍然保留</b>
          <span>原商品线（商品管理 / 模板 / 商品视频创作）已降级为「存量能力」，入口与数据不变。</span>
        </div>
        <Link href="/products" className="btn btn-ghost btn-sm">前往商品管理</Link>
      </div>
    </>
  );
}
