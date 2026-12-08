import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { env, isMysqlConfigured } from './server/config/env.ts';
import { ensureSchemaInitialized, testMysqlConnection } from './server/db/pool.ts';
import authRoutes from './server/routes/authRoutes.ts';
import uploadRoutes from './server/routes/uploadRoutes.ts';
import analyticsRoutes from './server/routes/analyticsRoutes.ts';
import recordsAndMatchingRoutes from './server/routes/recordsAndMatchingRoutes.ts';
import { repairStoredDatesAndRematchIfNeeded } from './server/services/matchingService.ts';

async function startServer() {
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

  app.use('/api', authRoutes);
  app.use('/api', uploadRoutes);
  app.use('/api', analyticsRoutes);
  app.use('/api', recordsAndMatchingRoutes);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Centralized API error handler (handles Multer limits and unexpected errors cleanly)
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    console.error('API Error:', err);
    res.status(400).json({ error: message });
  });

  if (env.nodeEnv !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(env.port, '0.0.0.0', () => {
    console.log(`DBL TRACKER server running on http://0.0.0.0:${env.port}`);
    if (isMysqlConfigured()) {
      ensureSchemaInitialized()
        .then((r) => {
          if (r.initialized) {
            console.log(`MySQL schema verified (tables created: ${r.tablesCreated}).`);
            setTimeout(() => {
              repairStoredDatesAndRematchIfNeeded().catch((err) => {
                console.warn('Background date normalization check skipped:', err instanceof Error ? err.message : err);
              });
            }, 1500);
          } else {
            console.warn('MySQL schema check notice:', r.error);
          }
        })
        .catch((err) => {
          console.warn('MySQL lazy schema initialization skipped:', err.message);
        });
    } else {
      console.warn('MYSQL_HOST/MYSQL_USER not configured. Waiting for MySQL environment configuration.');
    }
  });

  // Keep-alive longer than standard 60s reverse-proxy idle pools to prevent ECONNRESET / Failed to fetch
  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;
  httpServer.requestTimeout = 10 * 60 * 1000;
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
