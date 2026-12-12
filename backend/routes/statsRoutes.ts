import express from 'express';
import {
  getDashboardStats,
  getDemoConversionAnalytics,
  getMemoryMetrics,
  clearCache,
  pruneCache,
  updateCacheConfig,
  runMemoryOptimization,
  runSystemAudit,
  executeSystemCleanup,
  getCleanupHistoryHandler,
  clearCleanupHistoryHandler,
} from '../controllers/statsController';
import { protect, admin } from '../middleware/authMiddleware';

const router = express.Router();

router.get('/', protect, getDashboardStats);
router.get('/demo-conversion', protect, getDemoConversionAnalytics);
router.get('/memory', protect, admin, getMemoryMetrics);
router.get('/audit', protect, admin, runSystemAudit);
router.post('/audit/execute', protect, admin, executeSystemCleanup);
router.get('/audit/history', protect, admin, getCleanupHistoryHandler);
router.delete('/audit/history', protect, admin, clearCleanupHistoryHandler);
router.post('/memory/gc', protect, admin, runMemoryOptimization);
router.post('/cache/clear', protect, admin, clearCache);
router.post('/cache/prune', protect, admin, pruneCache);
router.put('/cache/config', protect, admin, updateCacheConfig);

export default router;
