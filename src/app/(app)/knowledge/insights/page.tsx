"use client";

/** 内容看板（FR-KV-12，设计原型场景⑥）：指标口径与 PRD §1.3 一致，不新造指标。 */
import { Account } from "../../../../components/AppShell";
import { ErrorBanner, Skeleton } from "../../../../components/ui";
import { api } from "../../../../lib/client/api";
import { useAsync } from "../../../../lib/client/hooks";
import type { InsightsDto } from "../../../../lib/client/knowledge-types";

/** 未采集/无样本的比率显示「—」，不用 0% 或假数字冒充。 */
function fmtPct(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value}%` : "—";
}

export default function InsightsPage() {
  const insights = useAsync<InsightsDto>(
    () => api.get<InsightsDto>("/api/knowledge/insights"),
    { cacheKey: "kv-insights" }
  );

  return (
    <>
      <div className="app-top">
        <div>
          <h1>内容看板</h1>
          <p className="lede">口径与 PRD §1.3 / 方案 §9.3 一致 · 本期最小数据能力</p>
        </div>
        <Account />
      </div>

      {insights.loading ? (
        <div className="stat-row"><Skeleton lines={2} /><Skeleton lines={2} /><Skeleton lines={2} /><Skeleton lines={2} /></div>
      ) : insights.error ? (
        <ErrorBanner message={insights.error} onRetry={insights.reload} />
      ) : (
        <>
          <div className="stat-row">
            <div className="stat"><div className="k">分镜一次通过率</div><div className="v tabular">{fmtPct(insights.data?.schemaPassRate)}</div></div>
            <div className="stat"><div className="k">Schema 校验失败率</div><div className="v tabular">{fmtPct(insights.data?.validationFailRate)}</div></div>
            <div className="stat"><div className="k">渲染成功率</div><div className="v tabular">{fmtPct(insights.data?.renderSuccessRate)}</div></div>
            <div className="stat accent"><div className="k">本月产出</div><div className="v tabular">{insights.data?.monthOutput ?? 0} <small>条</small></div></div>
          </div>

          <div className="create-grid" style={{ gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)" }}>
            <div className="panel">
              <h3>主题分类 TOP</h3>
              {(insights.data?.categoryTop ?? []).map((row) => (
                <div className="bar-row" key={row.label}>
                  <span>{row.label}</span>
                  <span className="bar"><i style={{ width: `${row.percent}%` }} /></span>
                  <span className="tabular">{row.percent}%</span>
                </div>
              ))}
              <p className="muted" style={{ marginTop: 12 }}>
                健康 / 金融 / 法律类主题命中敏感词库，强制人工核验。
              </p>
            </div>
            <div className="panel">
              <h3>单条综合成本 <span className="muted">（含采购 TTS 按量费）</span></h3>
              {(insights.data?.costBreakdown ?? []).map((row) => (
                <div className="bar-row" key={row.label}>
                  <span>{row.label}</span>
                  <span className="bar"><i style={{ width: `${row.value * 200}%`, background: row.tone }} /></span>
                  <span className="tabular">{row.value.toFixed(2)}</span>
                </div>
              ))}
              {!(insights.data?.costBreakdown ?? []).length && (
                <p className="muted">暂无计费数据：配置 TTS_PRICE_PER_1K_CHARS 且已有配音任务后显示。</p>
              )}
              <p className="muted" style={{ marginTop: 12 }}>
                单位：元/条 · 成本归因字段 provider / billed_chars 已落库。
              </p>
            </div>
          </div>
        </>
      )}
    </>
  );
}
