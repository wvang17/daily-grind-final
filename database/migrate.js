import {readFile} from 'node:fs/promises';
import {createPool} from '../services/db.js';
const pool=createPool();
const client=await pool.connect();
try {
  await client.query('BEGIN');
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('daily-grind-migrations',0))");
  await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const name of ['001-schema.sql','002-seed.sql']) {
    const exists=await client.query('SELECT 1 FROM schema_migrations WHERE name=$1',[name]);
    if (!exists.rowCount) {
      await client.query(await readFile(new URL(name,import.meta.url),'utf8'));
      await client.query('INSERT INTO schema_migrations(name) VALUES($1)',[name]);
      console.log('Applied',name);
    }
  }
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Migration failed',{code:error.code}); process.exitCode=1;
} finally {client.release();await pool.end();}
