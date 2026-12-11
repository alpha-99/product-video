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

### 服务端
- `src/lib/knowledge/sensitive.ts` — 敏感领域词库（健康/金融/法律/科学争议）+ 绝对化用语，命中强制 `needsCheck`
- `src/lib/knowledge/provider.ts` — AI Provider 适配层（复用 OpenAI 兼容 client）
- `src/lib/knowledge/ai.ts` — 两阶段生成 + 有限重试（≤2）+ 确定性 mock 降级
- `src/lib/knowledge/tts.ts` — TTS 采购抽象层 + MockProvider + SRT 字幕生成
- `src/lib/knowledge/gate.ts` — 服务端强制核验闸口（不可绕过）
- `src/lib/knowledge/store.ts` — 内存 store（默认演示）/ Prisma（PV_KV_STORE=db）双实现

### API（8 个端点）
| 端点 | 方法 | 职责 |
|------|------|------|
| `/api/knowledge/generate` | POST | 两阶段生成脚本+分镜 |
| `/api/knowledge/storyboard` | GET/PATCH | 核验态读取 / 人工编辑分镜（编辑后确认态复位） |
| `/api/knowledge/confirm` | POST | 逐条确认闸口（服务端强制覆盖校验） |
| `/api/knowledge/voice` | POST | TTS 配音 + 字幕（服务端计费） |
| `/api/knowledge/render` | POST | 提交渲染（闸口强制校验 + 幂等） |
| `/api/knowledge/batch` | GET/POST | 批量任务（额度整批拒绝 + 失败隔离） |
| `/api/knowledge/batch/[id]/retry` | POST | 只重试失败项，不重复扣费 |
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
npm test                # 完整测试（242 pass / 0 fail / 3 skip）
npm run build           # 生产构建
npm run dev             # 开发服务（本地 X-Dev-User-Id 头可注入用户）

# 科普渲染（独立 Root）
npm run compositions:knowledge
npm run render:knowledge
npm run studio:knowledge

# 生产切数据库（需先导入迁移）
# psql $DATABASE_URL -f db/migrations/006_knowledge.sql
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
| 6 | TTS 配音 | 200，provider=mock-tts，billedChars=142，SRT 按场景时间轴 |
| 7 | 批量提交 3 主题 | 200，3 任务入队，扣 3 额度 |
| 8 | 批量 31 主题 | 400 整批拒绝（≤30 校验） |
| 9 | 看板指标 | 200，口径与 PRD 一致 |
| 10 | 4 个前端页面 | 全部 200，渲染出科普内容 |

## 6. 关键设计落点（对齐 PRD 红线）

- **内容可信三件套**：敏感词库强制 `needsCheck` + verification 元数据（100% 机制覆盖）+ **服务端强制闸口**。前端按钮 disabled 只是提示，绕过请求会被 confirm/render 双重拒绝（FR-KV-03/06，R-01/R-02/R-06）。
- **AI 六模块**：两阶段生成（脚本→分镜）+ 输入输出契约 + Zod 质量门禁 + 重试≤2 与人工编辑降级 + 行为约束（只产 JSON 不产代码）+ prompt/模型版本记录。
- **采购 TTS 抽象层**：`TtsProvider` 接口 + `billed_chars` 服务端计费 + `provider` 成本归因 + 音色白名单，供应商定了只需实现一个 provider，不动契约/API/UI。
- **双线隔离**：科普用独立 `knowledge_jobs` 表 + 独立 Remotion Root，不碰 `video_jobs` 非空约束，商品线 242 用例零回归。

## 7. 遗留事项（需联调前拍板）

1. **具体 TTS 供应商** + 音色商用授权范围（可否对外发布）+ 按量单价与月度预算上限 → 实现对应 `TtsProvider`。
2. **AI 事实准确率评测集** 与标注规范（内容运营共建）—— 与"核验标记覆盖率"是两个不同指标，不可混淆。
3. **数据库生产切换**：导入 `006_knowledge.sql`，设置 `PV_KV_STORE=db`；科普渲染 Worker 接入（当前内存 store 为模拟推进）。
4. **真实下载链路**：`outputPath` 目前为演示路径，生产需接鉴权下载接口与真实 Remotion 渲染产物。
5. **双内容线导航归属**：当前科普为主、商品为存量分组，可按运营策略微调。

> 合规声明：本交付为工程实现，示例主题与数据均为虚构；涉及科普事实核验、音色授权与内容合规细节请结合公司法务与内容规范确认。
