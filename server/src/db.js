// طبقة قاعدة البيانات: PostgreSQL في الإنتاج (DATABASE_URL) و SQLite للتطوير والاختبار.
// الاستعلامات تستخدم ? كعلامات مواضع وتُحوَّل تلقائياً إلى $1.. لـ PostgreSQL.
import fs from 'node:fs';
import path from 'node:path';

const schema = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

const toPg = (sql) => {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + ++i);
};
// ترقية قواعد بيانات قديمة: إضافة الأعمدة الجديدة إن لم تكن موجودة (الخطأ عند وجودها يُتجاهل)
const MIGRATIONS = ['ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE users ADD COLUMN sub_auto INTEGER NOT NULL DEFAULT 1', 'ALTER TABLE orders ADD COLUMN credit INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE users ADD COLUMN bid_ban_until BIGINT', 'ALTER TABLE orders ADD COLUMN forfeit_to TEXT', 'ALTER TABLE verifications ADD COLUMN contract_id TEXT', "ALTER TABLE auctions ADD COLUMN scope TEXT NOT NULL DEFAULT 'city'", "ALTER TABLE auctions ADD COLUMN kind TEXT NOT NULL DEFAULT 'auction'", "ALTER TABLE auctions ADD COLUMN ship_mode TEXT NOT NULL DEFAULT 'legacy'", "ALTER TABLE auctions ADD COLUMN ship_fee INTEGER NOT NULL DEFAULT 0", "ALTER TABLE auctions ADD COLUMN carrier_name TEXT", "ALTER TABLE auctions ADD COLUMN carrier_phone TEXT", "ALTER TABLE auctions ADD COLUMN ship_days INTEGER", "ALTER TABLE auctions ADD COLUMN list_price INTEGER", "ALTER TABLE auctions ADD COLUMN disc_type TEXT", "ALTER TABLE auctions ADD COLUMN disc_value INTEGER", "ALTER TABLE orders ADD COLUMN ship_fee INTEGER NOT NULL DEFAULT 0", "ALTER TABLE auctions ADD COLUMN qty INTEGER NOT NULL DEFAULT 1", "ALTER TABLE auctions ADD COLUMN qty_left INTEGER NOT NULL DEFAULT 1", "ALTER TABLE orders ADD COLUMN qty INTEGER NOT NULL DEFAULT 1", "ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_auction_id_key"];
const clean = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));

export async function createDb({ databaseUrl, sqlitePath }) {
  if (databaseUrl) return createPg(databaseUrl);
  return createSqlite(sqlitePath || ':memory:');
}

async function createPg(url) {
  const pg = (await import('pg')).default;
  pg.types.setTypeParser(20, (v) => Number(v)); // BIGINT
  pg.types.setTypeParser(1700, (v) => Number(v)); // NUMERIC
  const local = /localhost|127\.0\.0\.1|@postgres[:/]|@db[:/]/.test(url);
  const ssl = process.env.PGSSL === 'require' ? { rejectUnauthorized: false } : local || process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false };
  const pool = new pg.Pool({ connectionString: url, ssl, max: 10 });
  const wrap = (q) => ({
    all: async (sql, p = []) => (await q.query(toPg(sql), clean(p))).rows,
    get: async (sql, p = []) => (await q.query(toPg(sql), clean(p))).rows[0],
    run: async (sql, p = []) => ({ changes: (await q.query(toPg(sql), clean(p))).rowCount }),
  });
  await pool.query(schema);
  for (const m of MIGRATIONS) await pool.query(m.replace('ADD COLUMN', 'ADD COLUMN IF NOT EXISTS')).catch(() => {});
  const base = wrap(pool);
  return {
    kind: 'postgres',
    ...base,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const r = await fn(wrap(client));
        await client.query('COMMIT');
        return r;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function createSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const sdb = new DatabaseSync(file);
  sdb.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  sdb.exec(schema);
  for (const m of MIGRATIONS) { try { sdb.exec(m); } catch { /* العمود موجود */ } }
  const base = {
    all: async (sql, p = []) => sdb.prepare(sql).all(...clean(p)).map((r) => ({ ...r })),
    get: async (sql, p = []) => {
      const r = sdb.prepare(sql).get(...clean(p));
      return r ? { ...r } : undefined;
    },
    run: async (sql, p = []) => ({ changes: Number(sdb.prepare(sql).run(...clean(p)).changes) }),
  };
  let chain = Promise.resolve();
  return {
    kind: 'sqlite',
    ...base,
    // SQLite: اتصال واحد، فنُسلسل المعاملات حتى لا تتداخل
    tx(fn) {
      const run = chain.then(async () => {
        sdb.exec('BEGIN');
        try {
          const r = await fn(base);
          sdb.exec('COMMIT');
          return r;
        } catch (e) {
          sdb.exec('ROLLBACK');
          throw e;
        }
      });
      chain = run.catch(() => {});
      return run;
    },
    close: () => sdb.close(),
  };
}
