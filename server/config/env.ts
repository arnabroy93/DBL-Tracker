import dotenv from 'dotenv';
import crypto from 'crypto';

dotenv.config();

const runtimeSessionSecret = crypto.randomBytes(32).toString('hex');

export const env = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  mysql: {
    host: (process.env.MYSQL_HOST || '').trim(),
    port: Number(process.env.MYSQL_PORT || 3306),
    user: (process.env.MYSQL_USER || '').trim(),
    password: process.env.MYSQL_PASSWORD || '',
    database: (process.env.MYSQL_DATABASE || 'dbl_tracker').trim(),
    ssl: process.env.MYSQL_SSL === 'true',
  },
  sessionSecret: (process.env.SESSION_SECRET || '').trim() || runtimeSessionSecret,
  adminBootstrapPasscode: (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim(),
};

export function isMysqlConfigured(): boolean {
  return Boolean(env.mysql.host && env.mysql.user && env.mysql.database);
}
