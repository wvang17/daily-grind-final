import pg from 'pg';
import {readFileSync} from 'node:fs';
export function createPool() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  return new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.DB_POOL_SIZE || 5),
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
    ...(process.env.DB_CA_FILE ? {ssl: {ca: readFileSync(process.env.DB_CA_FILE, 'utf8'), rejectUnauthorized: true}} : {})
  });
}
