# 知识科普视频 V2 · 开发交付说明

| 项 | 内容 |
|----|------|
| 交付日期 | 2026-12-11 |
| 角色 | 鹏城信息AI专家（全栈开发） |
| 依据 | `docs/prd/KnowledgeVideo_V2产品设计方案_V1.0.md` + `docs/ui-design/KnowledgeVideo_V2_UI设计规范_V1.0.md` + UI 原型 |
| 范围 | 全栈核心闭环（6 页面 + 8 API + 数据层 + 五场景渲染），抽象层自动降级 |
| 验证 | typecheck ✓ / 生产 build ✓ / 完整测试 242 通过 0 失败 / 端点冒烟全通过 |

---

## 1. 一句话结论

在**不推翻现有商品视频工程**的前提下，新增一条完整的 AI 科普视频内容线：主题输入 → 两阶段 AI 生成 → **服务端强制核验闸口** → 采购 TTS 配音字幕 → 五场景渲染 → 批量 → 看板。商品线零改动（242 用例回归通过）。

## 2. 架构决策（Phase 1 已确认）

| 决策 | 结论 | 理由 |
|------|------|------|
| 项目结构 | 按功能组织，`knowledge/` 独立模块 + `content_kind` 语义隔离 | 与商品线物理隔离，零回归 |
| API 客户端 | 复用 `lib/client/api.ts` 类型化 fetch | 零新增依赖，401/错误/重试统一 |
| 认证 | 复用现有 session + `resolveUserId` | 一行不改鉴权 |
| 实时进度 | 沿用现有队列轮询 `usePolling` | 不引入 SSE/WebSocket |
| 错误处理 | 复用 `ok/fail` 包络 + 类型化错误 | 前端零成本映射 |
| AI / TTS | Provider 抽象层，有 key 走真实、无 key 确定性 mock | 供应商未定案也能跑通全链路 |

## 3. 已交付文件清单

### 数据层
- `src/shared/knowledge.schema.ts` — 脚本/分镜/核验 Zod 契约（五场景白名单、动画白名单、时长之和校验、verification 三态）
- `prisma/schema.prisma` — 新增 5 个模型（KnowledgeScript / KnowledgeStoryboard / KnowledgeJob / VoiceTrack / KnowledgeBatch）
- `db/migrations/006_knowledge.sql` — 幂等可回滚 DDL（含领取任务部分索引、CHECK 约束）
- `db/migrations/007_kbatch_status.sql` — 放宽批次/任务状态：`knowledge_batches` 补 `queued`、`knowledge_jobs` 补 `reviewing`（待人工核验，不计额度）

### 服务端
- `src/lib/knowledge/sensitive.ts` — 敏感领域词库（健康/金融/法律/科学争议）+ 绝对化用语，命中强制 `needsCheck`
- `src/lib/knowledge/provider.ts` — AI Provider 适配层（复用 OpenAI 兼容 client）
- `src/lib/knowledge/ai.ts` — 两阶段生成 + 有限重试（≤2）+ 确定性 mock 降级
- `src/lib/knowledge/tts.ts` — TTS 采购抽象层 + MockProvider + 供应商工厂（mock / tencent）
- `src/lib/knowledge/tencent-tts.ts` — 腾讯云语音合成实现：TC3 签名、逐场景合成、真实时间戳、错误分类与重试（2026-12-12 新增）
- `src/lib/knowledge/voice-catalog.ts` — 授权音色白名单（voiceId → 腾讯云 VoiceType 映射）
- `src/lib/knowledge/srt.ts` — SRT 生成（真实时间戳合并 / 均分兜底）、文本切分
- `src/lib/knowledge/gate.ts` — 服务端强制核验闸口（不可绕过）
- `src/lib/knowledge/store.ts` — 内存 store（默认演示）/ Prisma（PV_KV_STORE=db）双实现；含 `attempt`、`listJobsByBatch`、`resetJobForRetry` 等执行器原语
- `src/lib/knowledge/voice.ts` — 配音落库公共函数（合成 + 计费 + SRT 落盘），单条流程与批处理共用同一路径
- `src/lib/knowledge/batch-runner.ts` — **批处理执行器**：逐条 生成→闸口→配音→渲染，失败隔离、逐条回写、闸口不绕过、可重入

### API（9 个端点）
| 端点 | 方法 | 职责 |
|------|------|------|
| `/api/knowledge/generate` | POST | 两阶段生成脚本+分镜 |
| `/api/knowledge/storyboard` | GET/PATCH | 核验态读取 / 人工编辑分镜（编辑后确认态复位） |
| `/api/knowledge/confirm` | POST | 逐条确认闸口（服务端强制覆盖校验） |
| `/api/knowledge/voice` | POST | TTS 配音 + 字幕（服务端计费） |
| `/api/knowledge/render` | POST | 提交渲染（闸口强制校验 + 幂等） |
| `/api/knowledge/batch` | GET/POST | 批量提交（额度整批拒绝）+ 逐条真实状态 |
| `/api/knowledge/batch/[id]/retry` | POST | 只重试失败/待核验项：重置 attempt+1、已成功项不动、不重复扣费 |
| `/api/knowledge/batch/[id]/run` | POST | 续跑中断批次（只补 pending/未建任务的条，不碰失败项） |
| `/api/knowledge/insights` | GET | 看板指标（口径与 PRD §1.3 一致） |
| `/api/knowledge/jobs/[id]` | GET | 任务进度轮询 |

### 前端
- `src/components/ui.tsx` — 新增 `VerificationBadge`（三重编码，统一管理）
- `src/app/globals.css` — 追加科普专属 class（全部沿用 OKLCH token，零新增色值）
- `src/components/AppShell.tsx` — 导航切换为科普主线，商品线降级「存量能力」分组
- `src/app/(app)/page.tsx` — 科普工作台（保留商品线成功率/缩略图守卫语义）
- `src/app/(app)/knowledge/create/` — 三步向导（StepTopic / StepReview 核心闸口 / StepVoice）
- `src/app/(app)/knowledge/batch/page.tsx` — 批量创作中心
- `src/app/(app)/knowledge/insights/page.tsx` — 内容看板
- `src/lib/client/knowledge-types.ts` — 前端 DTO

### 渲染
- `remotion/knowledge/KnowledgeVideo.tsx` — 五场景 Composition（Sequence 排布 + 动效白名单 + 字幕轨）
- `remotion/knowledge/defaults.ts` — 默认合法分镜
- `remotion/knowledge.Root.tsx` + `remotion/knowledge.index.ts` — 科普线独立渲染入口

## 4. 启动与验证命令

```bash
npm install
npm run typecheck       # 类型检查
npm test                # 完整测试（325 pass，队列类集成测试需独占库连接）
npm run build           # 生产构建
npm run dev             # 开发服务（本地 X-Dev-User-Id 头可注入用户）

# 科普全链路冒烟（真实 TTS + 真实渲染，需先起 dev / start）
npm run kv:smoke                       # 默认 demo-user（内存 store）
USER_ID=<uuid> npm run kv:smoke        # 真实用户（配 PV_KV_STORE=db 时落库）

# 数据层切库演练（写入 + 新进程读回，自动清理）
PV_KV_STORE=db npm run kv:db-drill

# 科普渲染（独立 Root）
npm run compositions:knowledge
npm run render:knowledge
npm run studio:knowledge

# 生产切数据库（需先导入迁移）
# psql $DATABASE_URL -f db/migrations/006_knowledge.sql
# psql $DATABASE_URL -f db/migrations/007_kbatch_status.sql
# 或：npm run migrate（按文件名顺序应用全部迁移，幂等）
# PV_KV_STORE=db
```

## 5. 冒烟验证记录（DEVELOPMENT 模式，X-Dev-User-Id 注入）

| # | 场景 | 结果 |
|---|------|------|
| 1 | 正常主题生成脚本+分镜 | 200，5 场景 + verification 元数据 |
| 2 | 敏感主题"治愈率"生成 | 命中 4 处 needsCheck |
| 3 | **未确认直接渲染** | **400 拦截**，精确定位场景 1/2/3/5（闸口不可绕过） |
| 4 | 部分确认（只确认 1 处） | 400 拒绝，返回 missingScenes |
| 5 | 全部确认后渲染 | 200，确认留痕（人+时间），任务入队 |
| 6 | TTS 配音 | 200，`provider=tencent-tts`，billedChars=134，SRT 用真实时间戳 |
| 7 | 批量提交 3 主题 | 200，批次入队（queued），按当月剩余额度整批校验 |
| 8 | 批量 31 主题 | 400 整批拒绝（≤30 校验） |
| 9 | 看板指标 | 200，口径与 PRD 一致 |
| 10 | 4 个前端页面 | 全部 200，渲染出科普内容 |

### 5.1 真实出片冒烟（2026-12-12，真实 TTS + 真实渲染）

`npm run kv:smoke`（`scripts/kv-smoke.sh`）验证「生成 → 闸口 → 配音 → 渲染 → 下载」全链路：

| 环节 | 实测 |
|---|---|
| 配音 | `provider=tencent-tts`，billedChars=134，逐场景 `voice/scene-N.mp3` + `voice/timing.json` |
| 渲染 | 后台真实渲染，`pending → processing → completed` 约 40s |
| 产物 | `knowledge/{uid}/{jobId}/out.mp4`，**1080×1920 / 30fps / 27.819s**，含 AAC 音轨 |
| 下载 | `?kind=video|audio|subtitle` 三个通道均 200，Content-Type 正确（mp4/mpeg/srt） |
| 越权 | 非 UUID → 400；非法 kind → 400；他人任务 → 404 |
| 额度 | `/api/knowledge/quota` 返回当月 limit/used/remaining，与提交校验同源 |

### 5.2 数据层切库验证（2026-12-12，`PV_KV_STORE=db`）

数据库（`006_knowledge.sql` 已导入）连通后，用真实 UUID 用户做了两层验证：

| 层级 | 做法 | 结果 |
|---|---|---|
| 存储层 | `npm run kv:db-drill`：write 阶段写库并断言 23 项，**read 阶段另起 Node 进程**读回并断言 12 项 | 35/35 通过 |
| 接口层 | `USER_ID=<uuid> bash scripts/kv-smoke.sh` 跑通生成→闸口→配音→渲染→下载 | billed=134，mp4 2,024,425B，三通道 200 |
| 持久性 | 杀掉 dev server 后重启，再查同一任务 | `completed` + `billedChars=134` + `provider=tencent-tts`，mp4 字节数一致 |
| 落库核对 | 直连库查 `knowledge_jobs / knowledge_storyboards / voice_tracks` | 任务终态、确认留痕（`confirmed_at`）、`input_json` 合并出 `topic/title/scenes/voice/speed/subtitle`、音轨计费均在 |
| 看板口径 | 同一用户 `/api/knowledge/insights` | `renderSuccessRate=100`、`monthOutput=1`；未采集指标返回 `null`（不再返回 92%/96%/23 的假值） |

> 说明：演示身份 `demo-user` 不是 UUID，`PV_KV_STORE=db` 对它不生效（仍走内存），因此本地演示与真实落库互不干扰。

### 5.3 批处理执行器冒烟（2026-12-12，`PV_KV_STORE=db` + 真实 TTS + 真实渲染）

2 主题批次（1 条正常 + 1 条命中健康类敏感词），验证「提交 → 执行 → 待核验 → 确认 → 重试 → 出片」全闭环：

| 环节 | 实测 |
|---|---|
| 提交 | `POST /api/knowledge/batch` → `status=queued`、`executor=running`，立即返回不等执行 |
| 逐条执行 | 第 1 条 `processing` 时第 2 条仍 `queued`（严格串行）；第 1 条完成后批次 `succeeded` 立刻变 1（**逐条回写**，不是整批结束才写） |
| 第 1 条出片 | `completed`，1080×1920，27.904s，mp4 2,024,425B，下载 200 |
| 闸口不绕过 | 第 2 条命中 4 处 → `reviewing`，原因「存在 4 处待核验内容（场景 1、2、3、5）」，**未配音未渲染**，批次 `partial_failed` |
| 确认 | 逐条确认 4 个场景 → `confirmed_by_user=true` + `confirmed_at` 留痕 |
| 重试 | 传 `indexes=[1,2]`：`retried=[2]`（reviewing→pending，attempt+1），`skipped=[1]`（completed，未重复扣费） |
| 重试出片 | 第 2 条 `completed`，1080×1920，30.315s，mp4 2,303,418B；`voice_tracks` 仍为 **1 条**（未重复配音），`attempt=1` |
| 额度 | `used=2`（reviewing 期间不占额度；重试不重复扣） |
| 落库核对 | `batch(status=completed, succeeded=2/failed=0/total=2)`，job1 `attempt=0`、job2 `attempt=1` 且 `error_message=null` |

> 说明：执行器是**进程内**后台任务，一次 30 条批次约十几分钟。进程重启会中断，批次停在 `processing`，用 `POST /api/knowledge/batch/[id]/run` 续跑（只补未完成项，已成功条不重跑、不重复计费）。

## 6. 关键设计落点（对齐 PRD 红线）

- **内容可信三件套**：敏感词库强制 `needsCheck` + verification 元数据（100% 机制覆盖）+ **服务端强制闸口**。前端按钮 disabled 只是提示，绕过请求会被 confirm/render 双重拒绝（FR-KV-03/06，R-01/R-02/R-06）。
- **AI 六模块**：两阶段生成（脚本→分镜）+ 输入输出契约 + Zod 质量门禁 + 重试≤2 与人工编辑降级 + 行为约束（只产 JSON 不产代码）+ prompt/模型版本记录。
- **采购 TTS 抽象层**：`TtsProvider` 接口 + `billed_chars` 服务端计费 + `provider` 成本归因 + 音色白名单，供应商定了只需实现一个 provider，不动契约/API/UI。
- **音画对齐（FR-KV-07）**：场景时长由 `voice/timing.json` 的**真实语音时长**决定，Remotion 里每个 `<Sequence>` 内挂 `<Audio>`，总时长由 `calculateMetadata` 动态计算，不再固定 30s。
- **额度（FR-KV-10）**：口径 = 当月进入渲染的任务数（processing/completed/failed），pending 不计（配音占位任务不重复扣），派生于任务表而非独立账本，不会漂移。
- **双线隔离**：科普用独立 `knowledge_jobs` 表 + 独立 Remotion Root，不碰 `video_jobs` 非空约束，商品线用例零回归。

## 7. 遗留事项（需联调前拍板）

1. ~~具体 TTS 供应商~~ → **已接入腾讯云语音合成**（2026-12-12，`src/lib/knowledge/tencent-tts.ts`，说明见 `docs/Tencent_TTS_接入说明.md`）。剩余：确认音色商用授权范围（可否对外发布）+ 按量单价与月度预算上限。
2. **AI 事实准确率评测集** 与标注规范（内容运营共建）—— 与"核验标记覆盖率"是两个不同指标，不可混淆。
3. ~~数据层读写不对称~~ → **已补齐（2026-12-12）**：`getScript / getStoryboard / getJob / listJobs / getBatch / listBatches / getInsights` 全部有 Prisma 分支，写路径（`saveScript / saveStoryboard / confirmStoryboard / createJob / markJob* / attachVoice / createBatch / updateBatch`）改为「写库后从库读回」，不再回落内存。
   - 走库条件：`PV_KV_STORE=db` + `DATABASE_URL` + `user_id` 是 UUID。科普表 `user_id` 为 UUID 且外键到 `users`，演示身份 `demo-user` 不是 UUID，因此**演示身份固定走内存，真实登录用户走库**；同一用户的读写必在同一 store 上。降级时打一次 `kv_store_memory_fallback` warn，不静默。
   - 演练：`PV_KV_STORE=db npm run kv:db-drill`（写入 23 项断言 + **新进程**读回 12 项断言，覆盖脚本/分镜/确认留痕/任务终态/音轨计费/批次/看板/越权，结束时按 id 精确清理）。
   - 接口级验证：以真实 UUID 用户跑通 `generate → confirm → voice → render → download`，服务重启后任务与 mp4 仍可读（证明读的是库不是内存）。
   - 已知约束：`knowledge_batches.status` 已由 007 迁移补 `queued`；`knowledge_jobs.status` 补 `reviewing`（待人工核验，不计额度）。教材级字段 `confirmed_by` 库里无列，确认人以 `confirmedAt` 为准。
4. ~~**批处理执行器**~~ → **已交付（2026-12-12，P1-7）**：`src/lib/knowledge/batch-runner.ts`。
   - 管线：逐条 生成 → 闸口 → 配音 → 渲染，串行执行（渲染本身有全局锁，TTS 没必要并发）。
   - 失败隔离：单条异常只失败该条，后续照跑，原因写回 `error_message`；attempt 上限 2 次，坏主题不会无限烧钱。
   - 闸口不绕过：命中 `needsCheck/low` 的条停在 `reviewing`，**不配音、不渲染、不占额度**，等用户确认后再重试；绝不为了批量出片率自动确认。
   - 逐条回写：每完成一条就从任务表重算 `succeeded/failed` 并落库，中途崩溃不丢已完成进度。
   - 可重入：幂等键 `batch:{batchId}:{index}` 固定，重复执行不新建任务、不重复计费；已成功条跳过，已成功配音不重配。
   - 重试：`POST /batch/[id]/retry` 真实重置（attempt+1），已成功项返回 `skipped/completed`，不再"点了没反应"。
   - 崩溃恢复：`POST /batch/[id]/run` 只续跑 pending/未建任务的条，不碰 failed 与 reviewing。
   - 额度口径同步细化：`failed` 只有在**已产生配音计费**（`billedChars>0`）时才计额度 —— 生成阶段失败不出片也不扣；`reviewing` 不计。
   - 已知限制：执行器为进程内后台任务（非独立 Worker），单进程串行；30 条批次约十几分钟，重启需手动 `run` 续跑。
5. **看板未采集指标**：分镜一次通过率 / Schema 校验失败率需要"首次生成即过门禁"的逐次埋点，当前返回 `null`（前端显示「—」），不编造百分比；成本面板仅在配置 `TTS_PRICE_PER_1K_CHARS` 后显示 TTS 单条均值。
6. **双内容线导航归属**：当前科普为主、商品为存量分组，可按运营策略微调。

> 合规声明：本交付为工程实现，示例主题与数据均为虚构；涉及科普事实核验、音色授权与内容合规细节请结合公司法务与内容规范确认。
