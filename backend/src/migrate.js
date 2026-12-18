
const fs = require('fs');
const path = require('path');

require('dotenv').config({
  path: path.join(__dirname, '..', '.env')
});

const { Pool } = require('pg');

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required.');
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true'
      ? { rejectUnauthorized: false }
      : undefined,
    connectionTimeoutMillis: 15000
  });

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const dir = path.join(__dirname, '..', 'migrations');
    let applied = 0;

    const files = fs.readdirSync(dir)
      .filter(file => file.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const done = await pool.query(
        'SELECT 1 FROM schema_migrations WHERE version = $1',
        [file]
      );

      if (done.rowCount) continue;

      const client = await pool.connect();

      try {
        await client.query('BEGIN');
        await client.query(
          fs.readFileSync(path.join(dir, file), 'utf8')
        );
        await client.query(
          'INSERT INTO schema_migrations(version) VALUES($1)',
          [file]
        );
        await client.query('COMMIT');

        console.log(`Applied ${file}`);
        applied++;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    if (!applied) {
      console.log('Database is already up to date.');
    }
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(`Migration failed: ${error.message}`);
  process.exitCode = 1;
});
