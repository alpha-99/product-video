# 项目长期记忆 · product-video

## 产品方向（关键约定，2026-12-11 用户拍板）

- **产品主线 = AI 知识科普视频生成器（Knowledge Video）**，依据 `docs/prd/PRD-V2.md`（正文为知识科普短视频 V1.0 MVP：30s / 五场景 Hook·Explanation·Diagram·Highlight·Ending / 主题→脚本→分镜JSON→Remotion→MP4）。
- 注意：`docs/prd/PRD-V2.md` 文件名叫 V2，正文其实是科普视频 V1.0；当前代码库是「帧片 FrameReel」商品营销视频平台，二者不是同一产品，勿混淆。
- 用户先选过"延续商品视频平台做 V2"，随后明确推翻："切吧，按 AI 科普视频重新设计"。**以最新决定为准：科普视频为主线。**
- V2 设计策略：**切换产品线、复用工程底座**——现有队列/Worker/额度账本/账号/9:16渲染/存储/下载全复用，用 `content_kind=knowledge|product` 区分两条内容线；新建科普内容契约（分镜 JSON）与五场景组件。

## 交付文档索引

- 现行（科普方向）：`docs/prd/KnowledgeVideo_V2产品设计方案_V1.0.md` —— 15段PRD，三主线=内容可信/有声化/规模化，13 条 FR-KV，AI 六模块专项，内容合规三件套（事实核验+敏感领域+人工确认）。
- 已归档不再执行：`docs/prd/ProductVideo_AI_V2产品设计方案_V1.0.md`（商品营销视频方向，已被方向变更取代）。

## UI 设计资产

- 设计系统：完整沿用 `src/app/globals.css` V1.1 的 OKLCH 暖调编辑风（Fraunces 衬线标题 + Plus Jakarta Sans 正文 + 语义 `*-fg` token + 暗色只重定义语义层）。**禁止新建色板/自造色值**。
- 组件库真源：`src/components/ui.tsx`（Button/Field/Badge/四态/Modal/ConfirmDialog/SegmentedTabs），新页禁止各写一套。
- 科普 V2 交付：`docs/ui-design/KnowledgeVideo_V2_UI原型_V1.0.html`（6 场景可切换原型）+ `KnowledgeVideo_V2_UI设计规范_V1.0.md`（交接规范）。科普专属新组件仅 3 类：核验徽章 `.vb`（三重编码）、场景卡 `.scene-card`、音画对齐提示 `.align-note`。

## 科普 V2 工程实现（2026-12-11 已完成开发）

- 交付说明：`docs/KnowledgeVideo_V2_开发交付说明.md`（含文件清单/命令/冒烟记录/遗留事项）。
- 代码落点：`src/shared/knowledge.schema.ts`（契约）、`src/lib/knowledge/*`（ai/provider/sensitive/tts/gate/store）、`src/app/api/knowledge/*`（8 端点）、`src/app/(app)/knowledge/*`（3 页面）、`remotion/knowledge/*` + 独立 `remotion/knowledge.Root.tsx`/`knowledge.index.ts`、`prisma/schema.prisma` 5 模型 + `db/migrations/006_knowledge.sql`。
- 关键实现约定：
  - 双线隔离用独立 `knowledge_jobs` 表（不碰 `video_jobs` 非空约束）+ 独立 Remotion Root；商品线零回归（242 用例通过）。
  - 数据层双 store：默认内存（无 DB 也能演示）；`PV_KV_STORE=db` 时走 Prisma，**读写均已对称**（2026-12-12 补齐读分支）。走库额外要求 userId 是 UUID（科普表 user_id 为 UUID 且外键 users），演示身份 `demo-user` 固定走内存。验证命令 `PV_KV_STORE=db npm run kv:db-drill`（写入 + 新进程读回）。AI/TTS 皆 Provider 抽象层自动降级（无 key 走确定性 mock）。
  - 核验闸口服务端强制：confirm/render 双重校验，`needsCheck/low` 未确认一律 400（前端 disabled 只是提示）。
  - AppShell 已切科普主线导航；商品线降为「存量能力」分组，**首页的两个历史测试守卫必须保留**：`successRate === null ? "—"` / "按已终结任务统计"、`QUOTA_EMPTY_MESSAGE`、`/thumbnail` 消费。`remotion/Root.tsx` 必须保持恰好 1 个 `<Composition>`（phase3 守卫），故科普用独立 Root。
- 验证状态：typecheck ✓ / build ✓ / 完整测试 242 通过 0 失败 3 跳过 / 10 项端点冒烟全通过。

## 本地演示模式（2026-12-11，解决浏览器直连"服务暂时不可用"）

- 现象：命令行冒烟带 `X-Dev-User-Id` 头能 200，但浏览器直连被 401 跳 `/login`，登录页查库（无 `DATABASE_URL`）→ 500 "服务暂时不可用"。
- 解法：新增 **仅本地演示开关** `NEXT_PUBLIC_PV_DEMO=1`（写在 `.env.local`，默认关闭、生产恒 false）。
  - `src/lib/demo.ts` 定义 `DEMO_MODE` + `DEMO_ME`；`/api/me`、`/api/videos`、`/api/products`、`/api/templates`、`/api/auth/session`(GET/POST) 演示态**无条件**返回降级数据（必须无条件——浏览器会带任意 Cookie，按"无凭据"判断会漏判导致 500）；`client/api.ts` 的 `handleUnauthorized` 演示态不跳登录；`login/page.tsx` 演示态 useEffect 自动 `router.replace("/")`。
  - 核心鉴权 `resolveUserId` 未改，fail-closed 语义与全部测试不变（typecheck ✓，登录页"邮箱或密码错误"守卫文案保留）。
- 启动：先 PowerShell 清空 `.next`（否则 dev 清理触发 safe-delete 批量守卫而退出），再 `PORT=3100 npm run dev`；访问 `http://localhost:3100` 无需登录。
- 科普创作 API（`/api/knowledge/*`）本就内存降级，一直可用；本次只补齐商品线读取接口。

## 不可推翻的约束

- 科普内容红线：事实核验标记 + 敏感领域提示 + 发布前人工确认为底线三件套，不可砍。
- AI 只产出结构化内容与核验元数据，禁止输出 JSX/Remotion 代码（沿用 PRD 原则一、二）。
- **TTS 渠道已定：采购第三方服务（不自建）**（2026-12-11 用户拍板）。待联调前确认：具体供应商、音色商用授权范围（是否允许对外发布）、按量单价与月度预算上限。方案已落 §0.6/§2.3/§12.1/§13，并新增供应商锁定风险 R-07。
- 科普事实准确率评测集、双内容线导航入口归属待拍板。
