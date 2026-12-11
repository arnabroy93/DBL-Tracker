import { Router, type Response } from 'express';
import { type AuthRequest, requireAuth, requireRole } from '../utils/auth.ts';
import {
  getAeMemberPerformanceReport,
  getCentreAndStateAnalytics,
  getDashboardSummary,
  getFilterOptions,
  getObservationMatrix,
  getSessionMonitoringSummary,
  getTrainerAnalytics,
  parseFiltersFromQuery,
} from '../services/analyticsService.ts';

const router = Router();

router.get('/filters/options', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const options = await getFilterOptions();
    res.json(options);
  } catch (err) {
    console.error('Filter options error:', err);
    res.status(500).json({ error: 'Failed to load filter options.' });
  }
});

router.get('/dashboard/summary', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const summary = await getDashboardSummary(filters, req.user);
    res.json(summary);
  } catch (err) {
    console.error('Dashboard summary error:', err);
    res.status(500).json({ error: 'Failed to compute dashboard summary.' });
  }
});

router.get('/analytics/ae-members', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const result = await getAeMemberPerformanceReport(filters, req.user);
    res.json(result);
  } catch (err) {
    console.error('AE member analytics error:', err);
    res.status(500).json({ error: 'Failed to compute AE Member analytics.' });
  }
});

router.get('/analytics/trainers', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const trainers = await getTrainerAnalytics(filters, req.user);
    res.json({ trainers });
  } catch (err) {
    console.error('Trainer analytics error:', err);
    res.status(500).json({ error: 'Failed to compute trainer analytics.' });
  }
});

router.get('/analytics/centres', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const { centres } = await getCentreAndStateAnalytics(filters, req.user);
    res.json({ centres });
  } catch (err) {
    console.error('Centre analytics error:', err);
    res.status(500).json({ error: 'Failed to compute centre analytics.' });
  }
});

router.get('/analytics/states', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const { states, centres } = await getCentreAndStateAnalytics(filters, req.user);
    res.json({ states, centres });
  } catch (err) {
    console.error('State analytics error:', err);
    res.status(500).json({ error: 'Failed to compute state analytics.' });
  }
});

router.get('/analytics/monthly-trends', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const summary = await getDashboardSummary(filters, req.user);
    res.json({ monthlyTrend: summary.charts.monthlyTrend });
  } catch (err) {
    console.error('Monthly trends error:', err);
    res.status(500).json({ error: 'Failed to compute monthly trends.' });
  }
});

router.get('/analytics/observation-matrix', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const matrix = await getObservationMatrix(filters, req.user);
    res.json(matrix);
  } catch (err) {
    console.error('Observation matrix error:', err);
    res.status(500).json({ error: 'Failed to compute observation matrix.' });
  }
});

router.get('/sessions/monitoring', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 25)));
    const result = await getSessionMonitoringSummary(filters, page, pageSize);
    res.json(result);
  } catch (err) {
    console.error('Session monitoring error:', err);
    res.status(500).json({ error: 'Failed to compute session monitoring data.' });
  }
});

export default router;
