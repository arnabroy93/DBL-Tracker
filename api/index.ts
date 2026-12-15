import type { Request, Response } from 'express';
import { getApiApp } from '../server/app.ts';

export default async function handler(req: Request, res: Response): Promise<void> {
  try {
    const app = getApiApp();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        res.off('finish', onDone);
        res.off('close', onDone);
      };
      const onDone = () => {
        cleanup();
        resolve();
      };

      res.on('finish', onDone);
      res.on('close', onDone);

      app(req, res, (err?: unknown) => {
        if (err) {
          cleanup();
          reject(err);
          return;
        }
        if (!res.headersSent && !res.writableEnded) {
          res.status(404).json({ error: 'API endpoint not found.' });
        }
        cleanup();
        resolve();
      });
    });
  } catch (err: unknown) {
    console.error('Vercel API handler error:', err);
    if (!res.headersSent) {
      const message = err instanceof Error ? err.message : 'Internal server error.';
      res.status(500).json({ error: message });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
