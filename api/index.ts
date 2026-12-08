import type { Request, Response } from 'express';
import { getApiApp } from '../server/app.ts';

export default function handler(req: Request, res: Response) {
  const app = getApiApp();
  return app(req, res);
}
