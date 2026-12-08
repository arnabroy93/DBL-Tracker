import mysql from 'mysql2/promise';
import fs from 'fs';
import path from 'path';
import { env, isMysqlConfigured } from '../config/env.ts';

async function runMigration() {
  if (!isMysqlConfigured()) {
    console.error('Error: MYSQL_HOST, MYSQL_USER, and MYSQL_DATABASE must be set in environment variables.');
    process.exit(1);
  }

  console.log(`Connecting to MySQL at ${env.mysql.host}:${env.mysql.port} as ${env.mysql.user}...`);

  const connection = await mysql.createConnection({
    host: env.mysql.host,
    port: env.mysql.port,
    user: env.mysql.user,
    password: env.mysql.password,
    multipleStatements: true,
    charset: 'utf8mb4',
    ...(env.mysql.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  try {
    const safeDb = env.mysql.database.replace(/[^a-zA-Z0-9_]/g, '');
    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${safeDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await connection.query(`USE \`${safeDb}\``);

    const schemaPath = path.resolve(process.cwd(), 'sql', 'schema.sql');
    const sqlText = fs.readFileSync(schemaPath, 'utf8');
    await connection.query(sqlText);

    console.log(`Migration completed successfully on database "${safeDb}".`);
  } finally {
    await connection.end();
  }
}

runMigration().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
