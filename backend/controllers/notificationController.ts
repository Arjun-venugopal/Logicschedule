import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import {
  getVapidPublicKey,
  getUserPushStatus,
  saveUserPushSubscription,
  removeUserPushSubscription,
  sendTestPushToUser,
  getDemoRemindersForUser,
} from '../utils/pushService';

// @desc    Get VAPID public key for browser PushManager subscription
// @route   GET /notifications/push/vapid-public-key
// @access  Private
export const getVapidKeyHandler = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const publicKey = getVapidPublicKey();
    res.json({ publicKey });
  } catch (error: any) {
    console.error('[PushController] VAPID key error:', error?.message);
    res.status(500).json({ message: 'Failed to retrieve VAPID public key' });
  }
};

// @desc    Get current user's Web Push subscription status
// @route   GET /notifications/push/status
// @access  Private
export const getPushStatusHandler = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user?._id) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }
    const status = await getUserPushStatus(String(req.user._id));
    res.json(status);
  } catch (error: any) {
    console.error('[PushController] Status error:', error?.message);
    res.status(500).json({ message: 'Failed to retrieve push notification status' });
  }
};

// @desc    Save or update user's browser PushSubscription
// @route   POST /notifications/push/subscribe
// @access  Private
export const subscribePushHandler = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user?._id) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }
    const { subscription, deviceLabel } = req.body || {};
    const userAgent = req.headers['user-agent'] || '';

    const result = await saveUserPushSubscription(String(req.user._id), subscription, {
      userAgent: typeof userAgent === 'string' ? userAgent : '',
      deviceLabel: typeof deviceLabel === 'string' ? deviceLabel : '',
    });

    res.status(201).json({
      message: 'Push notification subscription saved successfully',
      ...result,
    });
  } catch (error: any) {
    const status = error?.message?.includes('Invalid push subscription') ? 400 : 500;
    console.error('[PushController] Subscribe error:', error?.message);
    res.status(status).json({ message: error?.message || 'Failed to subscribe to push notifications' });
  }
};

// @desc    Unsubscribe current browser endpoint (or all endpoints) from Web Push
// @route   POST /notifications/push/unsubscribe
// @access  Private
export const unsubscribePushHandler = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user?._id) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : undefined;
    const result = await removeUserPushSubscription(String(req.user._id), endpoint);

    res.json({
      message: 'Push notification subscription removed',
      ...result,
    });
  } catch (error: any) {
    console.error('[PushController] Unsubscribe error:', error?.message);
    res.status(500).json({ message: 'Failed to unsubscribe from push notifications' });
  }
};

// @desc    Send an immediate test push notification to current user's registered device(s)
// @route   POST /notifications/push/test
// @access  Private
export const sendTestPushHandler = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user?._id) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }
    const result = await sendTestPushToUser(req.user);
    if (result.delivered === 0) {
      res.status(400).json({
        message: result.error || 'No active push subscription found for your account on this device.',
        ...result,
      });
      return;
    }
    res.json({
      message: 'Test push notification sent successfully',
      ...result,
    });
  } catch (error: any) {
    console.error('[PushController] Test push error:', error?.message);
    res.status(500).json({ message: error?.message || 'Failed to send test push notification' });
  }
};

// @desc    Get scheduled/sent/failed/cancelled demo reminder notifications for the user
// @route   GET /notifications/demo-reminders
// @access  Private
export const getDemoRemindersHandler = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user?._id) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }
    const scope = typeof req.query?.scope === 'string' ? req.query.scope : undefined;
    const status = typeof req.query?.status === 'string' ? req.query.status : undefined;

    const reminders = await getDemoRemindersForUser(req.user, { scope, status });
    res.json({ reminders });
  } catch (error: any) {
    console.error('[PushController] Fetch reminders error:', error?.message);
    res.status(500).json({ message: 'Failed to load demo reminder notifications' });
  }
};
