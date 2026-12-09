import express from 'express';
import { protect } from '../middleware/authMiddleware';
import {
  getVapidKeyHandler,
  getPushStatusHandler,
  subscribePushHandler,
  unsubscribePushHandler,
  sendTestPushHandler,
  getDemoRemindersHandler,
} from '../controllers/notificationController';

const router = express.Router();

router.use(protect);

router.get('/push/vapid-public-key', getVapidKeyHandler);
router.get('/push/status', getPushStatusHandler);
router.post('/push/subscribe', subscribePushHandler);
router.post('/push/unsubscribe', unsubscribePushHandler);
router.post('/push/test', sendTestPushHandler);
router.get('/demo-reminders', getDemoRemindersHandler);

export default router;
