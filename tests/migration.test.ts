import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";

/**
 * 用嵌入式 PostgreSQL 真实执行迁移两遍，验证幂等性（验收标准：迁移可重复执行）。
 */
describe("001_init.sql 在真实 PostgreSQL 引擎上执行", () => {
  it("连续执行两次均成功，且 6 张表数据与索引不丢失", async () => {
    const sql = await readFile(
      path.resolve(__dirname, "../db/migrations/001_init.sql"),
      "utf8"
    );
    const db = new PGlite();
    try {
      await db.exec(sql);
      await db.exec(sql); // 第二遍：幂等验证

      const tables = await db.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename`
      );
      const names = tables.rows.map((r) => r.tablename);
      for (const t of [
        "users",
        "products",
        "video_templates",
        "video_jobs",
        "subscriptions",
        "usage_records",
      ]) {
        assert.ok(names.includes(t), `缺少表 ${t}`);
      }

      const indexes = await db.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() ORDER BY indexname`
      );
      const indexNames = indexes.rows.map((r) => r.indexname);
      for (const idx of [
        "idx_products_user",
        "idx_templates_enabled",
        "idx_jobs_claim",
        "idx_jobs_user",
        "uq_jobs_idem",
        "idx_usage_user",
      ]) {
        assert.ok(indexNames.includes(idx), `缺少索引 ${idx}`);
      }

      // 关键约束仍生效：非法 status 被 CHECK 拒绝
      await db.exec(
        `INSERT INTO users (id, email) VALUES ('00000000-0000-4000-8000-000000000001', 'a@example.com')`
      );
      await db.exec(
        `INSERT INTO products (id, user_id, name, image_path)
         VALUES ('00000000-0000-4000-8000-000000000002',
                 '00000000-0000-4000-8000-000000000001', 'demo', '/tmp/a.png')`
      );
      await db.exec(
        `INSERT INTO video_templates (id, name, category, composition_id)
         VALUES ('00000000-0000-4000-8000-000000000003', 't', 'launch', 'product-launch')`
      );
      await db.exec(
        `INSERT INTO video_jobs (user_id, product_id, template_id, input_json, idempotency_key)
         VALUES ('00000000-0000-4000-8000-000000000001',
                 '00000000-0000-4000-8000-000000000002',
                 '00000000-0000-4000-8000-000000000003', '{}', 'k1')`
      );
      await assert.rejects(
        db.exec(
          `UPDATE video_jobs SET status = 'bogus' WHERE idempotency_key = 'k1'`
        )
      );
    } finally {
      await db.close();
    }
  });

  /**
   * 007：批处理执行器需要 queued（批次已入队）与 reviewing（待人工核验）。
   * 放宽不等于放开 —— 非法状态必须仍被 CHECK 拒绝。
   */
  it("007 放宽批次/任务状态约束：queued 与 reviewing 可写入，非法值仍被拒", async () => {
    const sql001 = await readFile(path.resolve(__dirname, "../db/migrations/001_init.sql"), "utf8");
    const sql006 = await readFile(path.resolve(__dirname, "../db/migrations/006_knowledge.sql"), "utf8");
    const sql007 = await readFile(path.resolve(__dirname, "../db/migrations/007_kbatch_status.sql"), "utf8");

    const db = new PGlite();
    try {
      await db.exec(sql001);
      await db.exec(sql006);
      await db.exec(sql007);
      await db.exec(sql007); // 幂等：可重复执行

      await db.exec(
        `INSERT INTO users (id, email) VALUES ('11111111-1111-1111-1111-111111111111', 'kv@example.com')`
      );
      await db.exec(
        `INSERT INTO knowledge_batches (user_id, topics, total, status)
         VALUES ('11111111-1111-1111-1111-111111111111', '[]'::jsonb, 1, 'queued')`
      );
      await db.exec(
        `INSERT INTO knowledge_jobs (user_id, input_json, idempotency_key, status)
         VALUES ('11111111-1111-1111-1111-111111111111', '{}'::jsonb, 'kv1', 'reviewing')`
      );

      await assert.rejects(
        () =>
          db.exec(
            `INSERT INTO knowledge_jobs (user_id, input_json, idempotency_key, status)
             VALUES ('11111111-1111-1111-1111-111111111111', '{}'::jsonb, 'kv2', 'bogus')`
          ),
        /ck_kjobs_status/
      );
      await assert.rejects(
        () =>
          db.exec(
            `INSERT INTO knowledge_batches (user_id, topics, total, status)
             VALUES ('11111111-1111-1111-1111-111111111111', '[]'::jsonb, 1, 'bogus')`
          ),
        /ck_kbatch_status/
      );

      const queued = await db.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM knowledge_batches WHERE status = 'queued'`
      );
      assert.equal(queued.rows[0].count, 1);
    } finally {
      await db.close();
    }
  });
});
