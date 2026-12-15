import express, { type Express } from 'express';
import { isMysqlConfigured } from './config/env.ts';
import { ensureSchemaInitialized, testMysqlConnection } from './db/pool.ts';
import authRoutes from './routes/authRoutes.ts';
import uploadRoutes from './routes/uploadRoutes.ts';
import analyticsRoutes from './routes/analyticsRoutes.ts';
import recordsAndMatchingRoutes from './routes/recordsAndMatchingRoutes.ts';
import taskRoutes from './routes/taskRoutes.ts';

declare global {
  var _cachedApiApp: Express | undefined;
}

export function createApiApp(): Express {
  const app = express();
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  app.get('/api/health', async (_req, res) => {
    const configured = isMysqlConfigured();
    if (!configured) {
      res.json({
        status: 'degraded',
        mysqlConfigured: false,
        mysqlConnected: false,
        message: 'Set MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, and MYSQL_DATABASE in environment variables.',
      });
      return;
    }
    const conn = await testMysqlConnection();
    res.json({
      status: conn.connected ? 'ok' : 'degraded',
      mysqlConfigured: true,
      mysqlConnected: conn.connected,
      mysqlVersion: conn.version || null,
      mysqlError: conn.error || null,
    });
  });

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    if (req.path === '/health' || req.path === '/auth/status') {
      next();
      return;
    }
    if (isMysqlConfigured() && !global._schemaInitialized) {
      ensureSchemaInitialized()
        .catch((err) => {
          console.warn('Lazy MySQL schema check skipped:', err instanceof Error ? err.message : err);
        })
        .finally(() => next());
      return;
    }
    next();
  });

  app.use('/api', authRoutes);
  app.use('/api', uploadRoutes);
  app.use('/api', analyticsRoutes);
  app.use('/api', recordsAndMatchingRoutes);
  app.use('/api', taskRoutes);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Centralized API error handler (handles Multer limits, JSON parse errors, and unexpected errors cleanly)
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = err as { status?: number; statusCode?: number; message?: string } | null;
    const rawStatus = Number(errObj?.status ?? errObj?.statusCode);
    const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 400;
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    console.error('API Error:', err);
    res.status(status).json({ error: message });
  });

  return app;
}

export function getApiApp(): Express {
  if (!global._cachedApiApp) {
    global._cachedApiApp = createApiApp();
  }
  return global._cachedApiApp;
}
