import dotenv from 'dotenv';
import crypto from 'crypto';

dotenv.config();

function parseMysqlUrl(): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: boolean;
} | null {
  const rawUrl = (process.env.MYSQL_URL || process.env.DATABASE_URL || '').trim();
  if (!rawUrl || !/^mysql2?:\/\//i.test(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl);
    const sslMode = (parsed.searchParams.get('ssl-mode') || parsed.searchParams.get('sslmode') || parsed.searchParams.get('ssl') || '').toLowerCase();
    const ssl = sslMode === 'true' || sslMode === 'required' || sslMode === 'require' || sslMode === 'verify_ca' || sslMode === 'verify_identity';
    return {
      host: parsed.hostname || '',
      port: Number(parsed.port || 3306),
      user: decodeURIComponent(parsed.username || ''),
      password: decodeURIComponent(parsed.password || ''),
      database: parsed.pathname.replace(/^\//, '') || 'dbl_tracker',
      ssl,
    };
  } catch {
    return null;
  }
}

const urlCfg = parseMysqlUrl();
const mysqlHost = (process.env.MYSQL_HOST || urlCfg?.host || '').trim();
const mysqlPort = Number(process.env.MYSQL_PORT || urlCfg?.port || 3306);
const mysqlUser = (process.env.MYSQL_USER || urlCfg?.user || '').trim();
const mysqlPassword = process.env.MYSQL_PASSWORD ?? urlCfg?.password ?? '';
const mysqlDatabase = (process.env.MYSQL_DATABASE || urlCfg?.database || 'dbl_tracker').trim();
const mysqlSsl = process.env.MYSQL_SSL ? process.env.MYSQL_SSL === 'true' : Boolean(urlCfg?.ssl);

function deriveSessionSecret(): string {
  const explicit = (process.env.SESSION_SECRET || '').trim();
  if (explicit) return explicit;
  // Deterministic fallback across Vercel serverless instances when MySQL creds are configured
  if (mysqlHost && mysqlUser && mysqlDatabase) {
    return crypto
      .createHash('sha256')
      .update(`dbl-tracker::${mysqlHost}:${mysqlPort}:${mysqlUser}:${mysqlPassword}:${mysqlDatabase}`)
      .digest('hex');
  }
  return crypto.randomBytes(32).toString('hex');
}

export const env = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isVercel: process.env.VERCEL === '1',
  mysql: {
    host: mysqlHost,
    port: mysqlPort,
    user: mysqlUser,
    password: mysqlPassword,
    database: mysqlDatabase,
    ssl: mysqlSsl,
  },
  sessionSecret: deriveSessionSecret(),
  adminBootstrapPasscode: (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim(),
};

export function isMysqlConfigured(): boolean {
  return Boolean(env.mysql.host && env.mysql.user && env.mysql.database);
}
