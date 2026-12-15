import crypto from 'crypto';
import { type Request, type Response, type NextFunction } from 'express';
import mysql, { type PoolConnection } from 'mysql2/promise';
import { env } from '../config/env.ts';
import { getPool, isTransientMysqlConnectionError, resetPoolCache } from '../db/pool.ts';
import { canonicalizeUserDisplayName } from './normalize.ts';

export type UserRole = 'ADMIN' | 'AE_MANAGER' | 'AE_MEMBER';

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  state: string | null;
  centre_code: string | null;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

interface TokenPayload {
  uid: number;
  email: string;
  role: UserRole;
  exp: number;
}

const TOKEN_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, buf) => {
      if (err) reject(err);
      else resolve(buf);
    });
  });
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;

  const expected = Buffer.from(keyHex, 'hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, buf) => {
      if (err) reject(err);
      else resolve(buf);
    });
  });

  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(expected, derived);
}

export function signAuthToken(user: { id: number; email: string; role: UserRole }): string {
  const payload: TokenPayload = {
    uid: user.id,
    email: user.email,
    role: user.role,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', env.sessionSecret)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyAuthToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', env.sessionSecret)
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.uid || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const token = header.slice(7).trim();
  const payload = verifyAuthToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired session token. Please sign in again.' });
    return;
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const pool = getPool();
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT id, name, email, role, state, centre_code, is_active FROM users WHERE id = ? LIMIT 1',
        [payload.uid]
      );

      const userRow = rows[0];
      if (!userRow || Number(userRow.is_active) !== 1) {
        res.status(401).json({ error: 'Account is inactive or no longer exists.' });
        return;
      }

      const resolvedName = canonicalizeUserDisplayName(
        String(userRow.email),
        userRow.name ? String(userRow.name) : '',
        String(userRow.role)
      );
      if (resolvedName && resolvedName !== String(userRow.name || '')) {
        pool.query('UPDATE users SET name = ? WHERE id = ?', [resolvedName, userRow.id]).catch(() => {});
      }

      req.user = {
        id: Number(userRow.id),
        name: resolvedName || String(userRow.name || ''),
        email: String(userRow.email),
        role: userRow.role as UserRole,
        state: userRow.state ? String(userRow.state) : null,
        centre_code: userRow.centre_code ? String(userRow.centre_code) : null,
      };
      next();
      return;
    } catch (err) {
      if (attempt === 1 && isTransientMysqlConnectionError(err)) {
        resetPoolCache();
        continue;
      }
      console.error('Auth verification failed:', err);
      res.status(503).json({ error: 'Database unavailable while verifying session.' });
      return;
    }
  }
}

export function requireRole(allowedRoles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: `Access denied. Required role: ${allowedRoles.join(' or ')}.` });
      return;
    }
    next();
  };
}

export async function recordAuditLog(
  params: {
    userId?: number | null;
    userEmail?: string | null;
    userRole?: string | null;
    action: string;
    entityType?: string | null;
    entityId?: string | number | null;
    details?: Record<string, unknown> | null;
    ipAddress?: string | null;
  },
  conn?: PoolConnection
): Promise<void> {
  try {
    const paramsList = [
      params.userId ?? null,
      params.userEmail ?? null,
      params.userRole ?? null,
      params.action,
      params.entityType ?? null,
      params.entityId != null ? String(params.entityId) : null,
      params.details ? JSON.stringify(params.details) : null,
      params.ipAddress ?? null,
    ];
    const insertSql = `INSERT INTO audit_logs
       (user_id, user_email, user_role, action, entity_type, entity_id, details_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

    if (conn) {
      await conn.query(insertSql, paramsList);
      return;
    }

    const auditConn = await getPool().getConnection();
    try {
      await auditConn.query('SET SESSION innodb_lock_wait_timeout = 2');
      await auditConn.query(insertSql, paramsList);
    } finally {
      await auditConn.query('SET SESSION innodb_lock_wait_timeout = DEFAULT').catch(() => {});
      auditConn.release();
    }
  } catch (err) {
    console.error('Audit log error:', err);
  }
}
