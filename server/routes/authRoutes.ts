import { Router, type Request, type Response } from 'express';
import mysql from 'mysql2/promise';
import { env, isMysqlConfigured } from '../config/env.ts';
import { ensureSchemaInitialized, getPool, testMysqlConnection, withTransaction, withWriteLock } from '../db/pool.ts';
import {
  type AuthRequest,
  type UserRole,
  hashPassword,
  recordAuditLog,
  requireAuth,
  requireRole,
  signAuthToken,
  verifyPassword,
} from '../utils/auth.ts';
import { canonicalizeUserDisplayName, cleanString, isValidEmail, normalizeEmail } from '../utils/normalize.ts';

const router = Router();

router.get('/auth/status', async (_req: Request, res: Response) => {
  const configured = isMysqlConfigured();
  if (!configured) {
    res.json({
      mysqlConfigured: false,
      mysqlConnected: false,
      mysqlError: 'MySQL environment variables (MYSQL_HOST, MYSQL_USER, MYSQL_DATABASE) are not configured.',
      hasAdminUser: false,
      bootstrapPasscodeConfigured: Boolean(env.adminBootstrapPasscode),
    });
    return;
  }

  const connCheck = await testMysqlConnection();
  if (!connCheck.connected) {
    res.json({
      mysqlConfigured: true,
      mysqlConnected: false,
      mysqlError: connCheck.error || 'Unable to reach MySQL server.',
      hasAdminUser: false,
      bootstrapPasscodeConfigured: Boolean(env.adminBootstrapPasscode),
    });
    return;
  }

  const schemaRes = await ensureSchemaInitialized();
  if (!schemaRes.initialized) {
    res.json({
      mysqlConfigured: true,
      mysqlConnected: true,
      mysqlVersion: connCheck.version,
      mysqlError: schemaRes.error || 'Schema initialization failed.',
      hasAdminUser: false,
      bootstrapPasscodeConfigured: Boolean(env.adminBootstrapPasscode),
    });
    return;
  }

  try {
    const pool = getPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT COUNT(*) AS admin_count FROM users WHERE role = 'ADMIN' AND is_active = 1"
    );
    const hasAdminUser = Number(rows[0]?.admin_count || 0) > 0;

    res.json({
      mysqlConfigured: true,
      mysqlConnected: true,
      mysqlVersion: connCheck.version,
      hasAdminUser,
      bootstrapPasscodeConfigured: Boolean(env.adminBootstrapPasscode),
    });
  } catch (err: unknown) {
    res.json({
      mysqlConfigured: true,
      mysqlConnected: false,
      mysqlVersion: connCheck.version,
      mysqlError: err instanceof Error ? err.message : 'Database query failed.',
      hasAdminUser: false,
      bootstrapPasscodeConfigured: Boolean(env.adminBootstrapPasscode),
    });
  }
});

router.post('/auth/bootstrap-admin', async (req: Request, res: Response) => {
  try {
    if (!isMysqlConfigured()) {
      res.status(503).json({ error: 'MySQL is not configured. Configure MYSQL_* environment variables first.' });
      return;
    }

    await ensureSchemaInitialized();

    const email = normalizeEmail(req.body?.email);
    const name = canonicalizeUserDisplayName(email, cleanString(req.body?.name) || 'arnab.roy', 'ADMIN') || 'arnab.roy';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const bootstrapPasscode = typeof req.body?.bootstrapPasscode === 'string' ? req.body.bootstrapPasscode : '';

    if (!email || !isValidEmail(email)) {
      res.status(400).json({ error: 'Please provide a valid administrator email address.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      return;
    }
    if (env.adminBootstrapPasscode && bootstrapPasscode !== env.adminBootstrapPasscode) {
      res.status(403).json({ error: 'Invalid bootstrap passcode.' });
      return;
    }

    const passwordHash = await hashPassword(password);

    const createdUser = await withWriteLock('dbl_tracker_auth_bootstrap', () =>
      withTransaction(async (conn) => {
        const [existing] = await conn.query<mysql.RowDataPacket[]>(
          "SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1"
        );
        if (existing.length > 0) {
          throw new Error('ADMIN_ALREADY_EXISTS');
        }

        const [result] = await conn.query<mysql.ResultSetHeader>(
          `INSERT INTO users (name, email, password_hash, role, is_active, last_login_at)
           VALUES (?, ?, ?, 'ADMIN', 1, NOW())`,
          [name, email, passwordHash]
        );

        await recordAuditLog(
          {
            userId: result.insertId,
            userEmail: email,
            userRole: 'ADMIN',
            action: 'ADMIN_BOOTSTRAPPED',
            entityType: 'users',
            entityId: result.insertId,
            ipAddress: req.ip,
          },
          conn
        );

        return {
          id: result.insertId,
          name,
          email,
          role: 'ADMIN' as UserRole,
          state: null,
          centre_code: null,
        };
      })
    );

    const token = signAuthToken(createdUser);
    res.status(201).json({ token, user: createdUser });
  } catch (err: unknown) {
    if (
      (err instanceof Error && err.message === 'ADMIN_ALREADY_EXISTS') ||
      (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ER_DUP_ENTRY')
    ) {
      res.status(409).json({ error: 'An administrator account has already been claimed. Please sign in.' });
      return;
    }
    console.error('Bootstrap admin error:', err);
    res.status(500).json({ error: 'Unable to initialize administrator account.' });
  }
});

router.post('/auth/login', async (req: Request, res: Response) => {
  try {
    if (!isMysqlConfigured()) {
      res.status(503).json({ error: 'MySQL database is not configured.' });
      return;
    }

    await ensureSchemaInitialized();

    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const pool = getPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT id, name, email, password_hash, role, state, centre_code, is_active FROM users WHERE email = ? LIMIT 1',
      [email]
    );

    const userRow = rows[0];
    if (!userRow) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (Number(userRow.is_active) !== 1) {
      res.status(403).json({ error: 'Your account has been deactivated. Contact an administrator.' });
      return;
    }

    const valid = await verifyPassword(password, String(userRow.password_hash));
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const resolvedName =
      canonicalizeUserDisplayName(
        String(userRow.email),
        userRow.name ? String(userRow.name) : '',
        String(userRow.role)
      ) || String(userRow.name || '');
    const needsNameUpdate = resolvedName !== String(userRow.name || '');

    try {
      const loginConn = await pool.getConnection();
      try {
        await loginConn.query('SET SESSION innodb_lock_wait_timeout = 2');
        if (needsNameUpdate) {
          await loginConn.query('UPDATE users SET name = ?, last_login_at = NOW() WHERE id = ?', [
            resolvedName,
            userRow.id,
          ]);
        } else {
          await loginConn.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [userRow.id]);
        }
      } finally {
        await loginConn.query('SET SESSION innodb_lock_wait_timeout = DEFAULT').catch(() => {});
        loginConn.release();
      }
    } catch (updateErr) {
      console.warn(
        'Skipped non-critical last_login_at update due to lock contention:',
        updateErr instanceof Error ? updateErr.message : updateErr
      );
    }

    const user = {
      id: Number(userRow.id),
      name: resolvedName,
      email: String(userRow.email),
      role: userRow.role as UserRole,
      state: userRow.state ? String(userRow.state) : null,
      centre_code: userRow.centre_code ? String(userRow.centre_code) : null,
    };

    await recordAuditLog({
      userId: user.id,
      userEmail: user.email,
      userRole: user.role,
      action: 'USER_LOGIN',
      entityType: 'users',
      entityId: user.id,
      ipAddress: req.ip,
    });

    const token = signAuthToken(user);
    res.json({ token, user });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed due to server error.' });
  }
});

router.post('/auth/logout', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await recordAuditLog({
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: 'USER_LOGOUT',
      entityType: 'users',
      entityId: req.user?.id,
      ipAddress: req.ip,
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Logout error:', err);
    res.json({ success: true });
  }
});

router.get('/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ user: req.user });
});

router.get('/users', requireAuth, requireRole(['ADMIN']), async (_req: AuthRequest, res: Response) => {
  try {
    const pool = getPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, name, email, role, state, centre_code, is_active,
              DATE_FORMAT(last_login_at, '%Y-%m-%d %H:%i:%s') AS last_login_at,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM users ORDER BY id ASC`
    );
    const staleIdsToFix: Array<{ id: number; name: string }> = [];
    const normalizedUsers = rows.map((r) => {
      const id = Number(r.id);
      const emailStr = String(r.email || '');
      const roleStr = String(r.role || '');
      const rawName = r.name ? String(r.name) : '';
      const resolvedName = canonicalizeUserDisplayName(emailStr, rawName, roleStr) || rawName;
      if (resolvedName !== rawName) {
        staleIdsToFix.push({ id, name: resolvedName });
      }
      return {
        ...r,
        id,
        name: resolvedName,
        is_active: Number(r.is_active) === 1,
      };
    });

    if (staleIdsToFix.length > 0) {
      Promise.all(
        staleIdsToFix.map((item) =>
          pool.query('UPDATE users SET name = ? WHERE id = ?', [item.name, item.id]).catch(() => {})
        )
      ).catch(() => {});
    }

    res.json({
      users: normalizedUsers,
    });
  } catch (err) {
    console.error('List users error:', err);
    res.status(500).json({ error: 'Failed to load users.' });
  }
});

router.post('/users', requireAuth, requireRole(['ADMIN']), async (req: AuthRequest, res: Response) => {
  try {
    const name = cleanString(req.body?.name);
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role = (req.body?.role || 'AE_MEMBER') as UserRole;
    const state = cleanString(req.body?.state);
    const centreCode = cleanString(req.body?.centre_code);

    if (!name || !email || !isValidEmail(email)) {
      res.status(400).json({ error: 'Valid name and email are required.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }
    if (!['ADMIN', 'AE_MANAGER', 'AE_MEMBER'].includes(role)) {
      res.status(400).json({ error: 'Invalid role.' });
      return;
    }

    const passwordHash = await hashPassword(password);
    const pool = getPool();
    const [result] = await pool.query<mysql.ResultSetHeader>(
      `INSERT INTO users (name, email, password_hash, role, state, centre_code, is_active)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
      [name, email, passwordHash, role, state, centreCode]
    );

    await recordAuditLog({
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: 'USER_CREATED',
      entityType: 'users',
      entityId: result.insertId,
      details: { email, role, state, centreCode },
      ipAddress: req.ip,
    });

    res.status(201).json({ id: result.insertId, name, email, role, state, centre_code: centreCode, is_active: true });
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ER_DUP_ENTRY') {
      res.status(409).json({ error: 'A user with this email already exists.' });
      return;
    }
    console.error('Create user error:', err);
    res.status(500).json({ error: 'Failed to create user.' });
  }
});

router.patch('/users/:id', requireAuth, requireRole(['ADMIN']), async (req: AuthRequest, res: Response) => {
  try {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'Invalid user ID.' });
      return;
    }

    const name = req.body?.name !== undefined ? cleanString(req.body.name) : undefined;
    const role = req.body?.role as UserRole | undefined;
    const isActive = typeof req.body?.is_active === 'boolean' ? (req.body.is_active ? 1 : 0) : undefined;
    const state = req.body?.state !== undefined ? cleanString(req.body.state) : undefined;
    const centreCode = req.body?.centre_code !== undefined ? cleanString(req.body.centre_code) : undefined;

    if (role && !['ADMIN', 'AE_MANAGER', 'AE_MEMBER'].includes(role)) {
      res.status(400).json({ error: 'Invalid role specified.' });
      return;
    }

    if (targetId === req.user?.id && isActive === 0) {
      res.status(400).json({ error: 'You cannot deactivate your own active administrator account.' });
      return;
    }

    const pool = getPool();
    await pool.query(
      `UPDATE users
       SET name = COALESCE(?, name),
           role = COALESCE(?, role),
           is_active = COALESCE(?, is_active),
           state = COALESCE(?, state),
           centre_code = COALESCE(?, centre_code)
       WHERE id = ?`,
      [name ?? null, role ?? null, isActive ?? null, state ?? null, centreCode ?? null, targetId]
    );

    await recordAuditLog({
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: 'USER_UPDATED',
      entityType: 'users',
      entityId: targetId,
      details: { name, role, isActive, state, centreCode },
      ipAddress: req.ip,
    });

    res.json({ success: true });
  } catch (err) {
    console.error('Update user error:', err);
    res.status(500).json({ error: 'Failed to update user.' });
  }
});

export default router;
