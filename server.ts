import express from 'express';
import path from 'path';
import { env, isMysqlConfigured } from './server/config/env.ts';
import { createApiApp } from './server/app.ts';
import { ensureSchemaInitialized } from './server/db/pool.ts';
import { repairStoredDatesAndRematchIfNeeded } from './server/services/matchingService.ts';

async function startServer() {
  const app = createApiApp();
  const isProdRuntime =
    process.env.npm_lifecycle_event !== 'dev' &&
    (env.nodeEnv === 'production' || process.env.npm_lifecycle_event === 'start');

  if (!isProdRuntime) {
    const { createServer: createViteServer } = await import('vite');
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

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
