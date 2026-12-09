import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import webpush from 'web-push';
import DemoSession from '../models/DemoSession';
import Teacher from '../models/Teacher';
import User, { IUser } from '../models/User';
import { serverCache } from './cache';
import { formatDateToYYYYMMDD } from './scheduleHelper';

export type ReminderStatus = 'Pending' | 'Sent' | 'Failed' | 'Cancelled';

export interface StoredPushSubscription {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  vapidPublicKey?: string;
  userAgent?: string;
  deviceLabel?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DemoReminderRecord {
  id: string;
  dedupeKey: string;
  demoSessionId: string;
  recipientUserId: string;
  recipientName: string;
  recipientRole: 'Teacher' | 'Sales Person';
  teacherId: string;
  teacherName: string;
  salesExecutive: string;
  studentName: string;
  subject: string;
  demoDate: string;
  demoStartTime: string;
  demoEndTime: string;
  demoStartUtc: string;
  scheduledFor: string;
  status: ReminderStatus;
  attempts: number;
  lastError?: string;
  sentAt?: string;
  cancelledAt?: string;
  cancelReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebPushNotificationPayload {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  tag?: string;
  requireInteraction?: boolean;
  data?: Record<string, any>;
}

interface ParsedDemoSchedule {
  dateStr: string;
  startTime24: string;
  endTime24: string;
  demoStartUtc: Date;
  scheduledFor: Date;
  formattedDateTime: string;
}

interface ResolvedRecipient {
  userId: string;
  name: string;
  role: 'Teacher' | 'Sales Person';
}

const REMINDER_OFFSET_MS = 60 * 60 * 1000; // Exactly 1 hour before demo start
const MAX_SUBSCRIPTIONS_PER_USER = 10;
const TIMER_WINDOW_MS = 24 * 60 * 60 * 1000; // Arm exact timeouts within 24h; DB sweep covers long horizons
const SWEEP_INTERVAL_MS = 30 * 1000;
const INACTIVE_DEMO_STATUSES = new Set(['cancelled', 'canceled', 'completed']);
const REQUIRED_REMINDER_MESSAGE = 'You have an upcoming demo session in one hour. Please be ready.';

let vapidConfiguredKeyPair = '';
let schedulerSweepInterval: NodeJS.Timeout | null = null;
let socketBroadcaster: ((userId: string, event: string, payload: any) => void) | null = null;
let pushSenderOverride:
  | ((sub: webpush.PushSubscription, payload: string, opts?: webpush.RequestOptions) => Promise<any>)
  | null = null;
let sweepInFlight = false;

const activeTimers = new Map<string, NodeJS.Timeout>();
const inFlightDeliveries = new Set<string>();
const demoUpdateLocks = new Map<string, Promise<any>>();

/**
 * Serializes read-modify-write operations per demo session to prevent concurrent lost updates
 * when teacher and salesperson reminders fire simultaneously.
 */
async function withDemoLock<T>(demoId: string, task: () => Promise<T>): Promise<T> {
  const previous = demoUpdateLocks.get(demoId) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => gate);
  demoUpdateLocks.set(demoId, chained);

  await previous;
  try {
    return await task();
  } finally {
    release();
    if (demoUpdateLocks.get(demoId) === chained) {
      demoUpdateLocks.delete(demoId);
    }
  }
}

/**
 * Overrides the Web Push transport function (used by automated tests to assert delivery without network calls).
 */
export function setPushSender(
  sender:
    | ((sub: webpush.PushSubscription, payload: string, opts?: webpush.RequestOptions) => Promise<any>)
    | null
): void {
  pushSenderOverride = sender;
}

/**
 * Registers an optional Socket.IO notification emitter so open tabs update live alongside Web Push.
 */
export function setPushSocketEmitter(
  emitter: ((userId: string, event: string, payload: any) => void) | null
): void {
  socketBroadcaster = emitter;
}

/**
 * Resolves the backend project root regardless of running from ts-node or compiled dist/.
 */
function resolveBackendRoot(): string {
  let current = __dirname;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(current, 'package.json'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(__dirname, '..');
}

function readEnvValue(filePath: string, key: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const content = fs.readFileSync(filePath, 'utf8');
  const match = content.match(new RegExp(`^${key}\\s*=\\s*(.+)$`, 'm'));
  if (!match) return undefined;
  return match[1].trim().replace(/^['"]|['"]$/g, '');
}

function persistVapidKeysIfMissing(publicKey: string, privateKey: string, subject: string): void {
  const root = resolveBackendRoot();
  const envPath = path.join(root, '.env');
  const fallbackEnvPath = path.join(root, '.vapid.env');
  const targetPath = fs.existsSync(envPath) ? envPath : fallbackEnvPath;

  try {
    const existingContent = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
    const linesToAppend: string[] = [];
    if (!/^VAPID_PUBLIC_KEY\s*=/m.test(existingContent)) {
      linesToAppend.push(`VAPID_PUBLIC_KEY=${publicKey}`);
    }
    if (!/^VAPID_PRIVATE_KEY\s*=/m.test(existingContent)) {
      linesToAppend.push(`VAPID_PRIVATE_KEY=${privateKey}`);
    }
    if (!/^VAPID_SUBJECT\s*=/m.test(existingContent)) {
      linesToAppend.push(`VAPID_SUBJECT=${subject}`);
    }
    if (linesToAppend.length > 0) {
      const prefix = existingContent && !existingContent.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(targetPath, `${prefix}${linesToAppend.join('\n')}\n`, 'utf8');
    }
  } catch (err: any) {
    console.warn('[WebPush] Could not persist VAPID keys to env file:', err?.message);
  }
}

const P256_ORDER_BYTES = Buffer.from(
  'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551',
  'hex'
);

/**
 * Derives a deterministic, high-entropy P-256 VAPID keypair from SUPABASE_SERVICE_ROLE_KEY.
 * Guarantees all server instances, PM2 workers, and ephemeral Render redeploys share one stable keypair.
 */
function deriveDeterministicVapidKeysFromSecret(secret: string): { publicKey: string; privateKey: string } {
  let privBuf: Buffer | null = null;
  for (let counter = 0; counter < 32; counter++) {
    const candidate = crypto
      .createHmac('sha256', secret)
      .update(`logicbox-vapid-p256-v1:${counter}`)
      .digest();
    const isZero = candidate.every((b) => b === 0);
    if (!isZero && Buffer.compare(candidate, P256_ORDER_BYTES) < 0) {
      privBuf = candidate;
      break;
    }
  }
  if (!privBuf) {
    throw new Error('Failed to derive valid P-256 scalar for VAPID keypair');
  }

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(privBuf);
  return {
    publicKey: ecdh.getPublicKey('base64url'),
    privateKey: privBuf.toString('base64url'),
  };
}

/**
 * Ensures VAPID keys stay identical across deploys/workers (explicit env > file > deterministic secret > generated).
 */
export function ensureVapidConfigured(): { publicKey: string; privateKey: string; subject: string } {
  const root = resolveBackendRoot();
  const envPath = path.join(root, '.env');
  const fallbackEnvPath = path.join(root, '.vapid.env');

  let publicKey =
    process.env.VAPID_PUBLIC_KEY?.trim() ||
    readEnvValue(envPath, 'VAPID_PUBLIC_KEY') ||
    readEnvValue(fallbackEnvPath, 'VAPID_PUBLIC_KEY') ||
    '';
  let privateKey =
    process.env.VAPID_PRIVATE_KEY?.trim() ||
    readEnvValue(envPath, 'VAPID_PRIVATE_KEY') ||
    readEnvValue(fallbackEnvPath, 'VAPID_PRIVATE_KEY') ||
    '';
  const subject =
    process.env.VAPID_SUBJECT?.trim() ||
    readEnvValue(envPath, 'VAPID_SUBJECT') ||
    readEnvValue(fallbackEnvPath, 'VAPID_SUBJECT') ||
    'mailto:support@logicbox.edu';

  if (!publicKey || !privateKey) {
    const sharedSecret = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (sharedSecret && sharedSecret.length >= 20) {
      const derived = deriveDeterministicVapidKeysFromSecret(sharedSecret);
      publicKey = derived.publicKey;
      privateKey = derived.privateKey;
    } else {
      const generated = webpush.generateVAPIDKeys();
      publicKey = generated.publicKey;
      privateKey = generated.privateKey;
      persistVapidKeysIfMissing(publicKey, privateKey, subject);
    }
  }

  process.env.VAPID_PUBLIC_KEY = publicKey;
  process.env.VAPID_PRIVATE_KEY = privateKey;
  process.env.VAPID_SUBJECT = subject;

  const pairSignature = `${publicKey}:${privateKey}:${subject}`;
  if (vapidConfiguredKeyPair !== pairSignature) {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    vapidConfiguredKeyPair = pairSignature;
  }

  return { publicKey, privateKey, subject };
}

export function getVapidPublicKey(): string {
  return ensureVapidConfigured().publicKey;
}

/**
 * Normalizes "HH:mm", "H:mm", or "h:mm AM/PM" to 24-hour "HH:mm".
 */
export function normalizeTimeTo24Hour(timeStr: string | undefined | null): string | null {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const trimmed = timeStr.trim();
  const match12h = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
  if (match12h) {
    let h = parseInt(match12h[1], 10);
    const m = parseInt(match12h[2], 10);
    const meridiem = match12h[3].toUpperCase();
    if (h < 1 || h > 12 || m < 0 || m > 59) return null;
    if (meridiem === 'AM') {
      if (h === 12) h = 0;
    } else if (h !== 12) {
      h += 12;
    }
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  const match24h = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match24h) return null;
  const h = parseInt(match24h[1], 10);
  const m = parseInt(match24h[2], 10);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatKolkataDemoDateTime(demoDateUtc: Date): string {
  const datePart = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(demoDateUtc);
  const timePart = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(demoDateUtc);
  return `${datePart} at ${timePart} IST`;
}

/**
 * Parses demo date + start time explicitly in Asia/Kolkata (+05:30) and computes 1h reminder trigger.
 */
export function parseDemoDateTimeKolkata(
  demoDate: Date | string | undefined | null,
  startTime: string | undefined | null,
  endTime?: string | undefined | null
): ParsedDemoSchedule | null {
  if (!demoDate || !startTime) return null;
  const dateStr = formatDateToYYYYMMDD(demoDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;

  const startTime24 = normalizeTimeTo24Hour(startTime);
  if (!startTime24) return null;
  const endTime24 = normalizeTimeTo24Hour(endTime) || '';

  const demoStartUtc = new Date(`${dateStr}T${startTime24}:00+05:30`);
  if (isNaN(demoStartUtc.getTime())) return null;

  const scheduledFor = new Date(demoStartUtc.getTime() - REMINDER_OFFSET_MS);
  const formattedDateTime = formatKolkataDemoDateTime(demoStartUtc);

  return {
    dateStr,
    startTime24,
    endTime24,
    demoStartUtc,
    scheduledFor,
    formattedDateTime,
  };
}

function buildReminderPayload(reminder: DemoReminderRecord): WebPushNotificationPayload {
  const dateTimeDate = new Date(reminder.demoStartUtc);
  const formattedDateTime = !isNaN(dateTimeDate.getTime())
    ? formatKolkataDemoDateTime(dateTimeDate)
    : `${reminder.demoDate} ${reminder.demoStartTime} IST`;

  return {
    title: `Upcoming Demo: ${reminder.studentName} (${reminder.subject})`,
    body: `${REQUIRED_REMINDER_MESSAGE}\nStudent: ${reminder.studentName} | Teacher: ${reminder.teacherName} | Topic: ${reminder.subject} | ${formattedDateTime}`,
    icon: '/icons/icon-192x192.png',
    badge: '/icons/icon-72x72.png',
    tag: `demo-reminder-${reminder.dedupeKey}`,
    requireInteraction: true,
    data: {
      type: 'DEMO_REMINDER',
      demoId: reminder.demoSessionId,
      reminderId: reminder.id,
      studentName: reminder.studentName,
      teacherName: reminder.teacherName,
      subject: reminder.subject,
      demoDate: reminder.demoDate,
      demoStartTime: reminder.demoStartTime,
      demoEndTime: reminder.demoEndTime,
      formattedDateTime,
      message: REQUIRED_REMINDER_MESSAGE,
      url: `/dashboard/demo-sessions?demoId=${encodeURIComponent(reminder.demoSessionId)}`,
    },
  };
}

function isValidPushSubscription(sub: any): sub is {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
} {
  if (!sub || typeof sub !== 'object') return false;
  if (typeof sub.endpoint !== 'string' || !/^https?:\/\//i.test(sub.endpoint.trim())) return false;
  if (!sub.keys || typeof sub.keys !== 'object') return false;
  if (typeof sub.keys.p256dh !== 'string' || sub.keys.p256dh.trim().length < 10) return false;
  if (typeof sub.keys.auth !== 'string' || sub.keys.auth.trim().length < 10) return false;
  return true;
}

/**
 * Saves or updates a user's Web Push subscription and removes that endpoint from other users on the same device.
 * Also automatically delivers any active-window reminders that previously failed due to missing subscription.
 */
export async function saveUserPushSubscription(
  userId: string,
  subscription: any,
  meta?: { userAgent?: string; deviceLabel?: string }
): Promise<{ totalSubscriptions: number; deliveredOverdueCount: number }> {
  if (!isValidPushSubscription(subscription)) {
    throw new Error('Invalid push subscription payload (missing endpoint or encryption keys)');
  }

  const { publicKey: currentVapidPublicKey } = ensureVapidConfigured();
  const endpoint = subscription.endpoint.trim();
  const nowIso = new Date().toISOString();

  const allUsers = await User.find({});
  const targetUser = allUsers.find((u) => String(u._id) === String(userId));
  if (!targetUser) {
    throw new Error('User account not found');
  }

  // Ensure an endpoint registered to another account on the same shared browser is reassigned cleanly
  for (const other of allUsers) {
    if (String(other._id) === String(userId)) continue;
    const otherSubs: StoredPushSubscription[] = Array.isArray(other.pushSubscriptions)
      ? other.pushSubscriptions
      : [];
    const filteredOther = otherSubs.filter((s) => s && s.endpoint !== endpoint);
    if (filteredOther.length !== otherSubs.length && other._id) {
      await User.update(String(other._id), { pushSubscriptions: filteredOther });
    }
  }

  // Drop obsolete subscriptions signed with an older/unmatched VAPID key
  const existingSubs: StoredPushSubscription[] = Array.isArray(targetUser.pushSubscriptions)
    ? targetUser.pushSubscriptions.filter(
        (s) =>
          s &&
          typeof s.endpoint === 'string' &&
          (!s.vapidPublicKey || s.vapidPublicKey === currentVapidPublicKey) &&
          (s.endpoint === endpoint || s.vapidPublicKey === currentVapidPublicKey)
      )
    : [];
  const existingIdx = existingSubs.findIndex((s) => s.endpoint === endpoint);

  const nextEntry: StoredPushSubscription = {
    endpoint,
    expirationTime: subscription.expirationTime ?? null,
    keys: {
      p256dh: subscription.keys.p256dh.trim(),
      auth: subscription.keys.auth.trim(),
    },
    vapidPublicKey: currentVapidPublicKey,
    userAgent: meta?.userAgent || existingSubs[existingIdx]?.userAgent || '',
    deviceLabel: meta?.deviceLabel || existingSubs[existingIdx]?.deviceLabel || '',
    createdAt: existingSubs[existingIdx]?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const merged = existingIdx >= 0
    ? existingSubs.map((s, idx) => (idx === existingIdx ? nextEntry : s))
    : [...existingSubs, nextEntry];

  const capped = merged
    .sort((a, b) => new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime())
    .slice(-MAX_SUBSCRIPTIONS_PER_USER);

  await User.update(String(userId), { pushSubscriptions: capped });

  let deliveredOverdueCount = 0;
  try {
    deliveredOverdueCount = await deliverOverdueRemindersForUser(String(userId));
  } catch (err: any) {
    console.warn('[WebPush] Could not retry overdue reminders after subscribe:', err?.message);
  }

  return { totalSubscriptions: capped.length, deliveredOverdueCount };
}

/**
 * Unregisters one device endpoint (or all endpoints when endpoint is omitted) for a user.
 */
export async function removeUserPushSubscription(
  userId: string,
  endpoint?: string
): Promise<{ totalSubscriptions: number }> {
  const user = await User.findById(userId);
  if (!user) {
    return { totalSubscriptions: 0 };
  }

  const existingSubs: StoredPushSubscription[] = Array.isArray(user.pushSubscriptions)
    ? user.pushSubscriptions
    : [];
  const nextSubs = endpoint
    ? existingSubs.filter((s) => s && s.endpoint !== endpoint.trim())
    : [];

  if (nextSubs.length !== existingSubs.length) {
    await User.update(userId, { pushSubscriptions: nextSubs });
  }
  return { totalSubscriptions: nextSubs.length };
}

export async function getUserPushStatus(userId: string): Promise<{
  vapidPublicKey: string;
  subscriptionCount: number;
  endpoints: string[];
}> {
  const { publicKey } = ensureVapidConfigured();
  const user = await User.findById(userId);
  const rawSubs: StoredPushSubscription[] = Array.isArray(user?.pushSubscriptions)
    ? user.pushSubscriptions.filter((s) => s && typeof s.endpoint === 'string')
    : [];

  // Prune any legacy or rotated-VAPID-key subscriptions so browsers auto-refresh cleanly
  const validSubs = rawSubs.filter((s) => s.vapidPublicKey === publicKey);
  if (validSubs.length !== rawSubs.length && user) {
    await User.update(userId, { pushSubscriptions: validSubs });
  }

  return {
    vapidPublicKey: publicKey,
    subscriptionCount: validSubs.length,
    endpoints: validSubs.map((s) => s.endpoint),
  };
}

/**
 * Dispatches a Web Push message to all active subscriptions of a user and prunes 404/410 expired endpoints.
 */
export async function sendWebPushToUser(
  userId: string,
  payload: WebPushNotificationPayload
): Promise<{ delivered: number; attempted: number; removedExpired: number; error?: string }> {
  const user = await User.findById(userId);
  if (!user) {
    return { delivered: 0, attempted: 0, removedExpired: 0, error: 'Recipient user account not found' };
  }

  const subs = (Array.isArray(user.pushSubscriptions)
    ? user.pushSubscriptions.filter(isValidPushSubscription)
    : []) as StoredPushSubscription[];

  if (subs.length === 0) {
    return {
      delivered: 0,
      attempted: 0,
      removedExpired: 0,
      error: `No active browser push subscription for ${user.name || user.email}. Ask them to open LogicBox and enable Demo Reminders.`,
    };
  }

  const { publicKey: currentVapidPublicKey } = ensureVapidConfigured();
  const serialized = JSON.stringify(payload);
  const expiredEndpoints = new Set<string>();
  const errors: string[] = [];
  let hadVapidMismatch = false;
  let delivered = 0;

  await Promise.all(
    subs.map(async (sub) => {
      if (sub.vapidPublicKey && sub.vapidPublicKey !== currentVapidPublicKey) {
        expiredEndpoints.add(sub.endpoint);
        hadVapidMismatch = true;
        return;
      }

      try {
        const sendFn = pushSenderOverride || ((s: webpush.PushSubscription, p: string, o?: webpush.RequestOptions) => webpush.sendNotification(s, p, o));
        await sendFn(
          {
            endpoint: sub.endpoint,
            expirationTime: sub.expirationTime ?? undefined,
            keys: sub.keys,
          },
          serialized,
          { TTL: 3600 }
        );
        delivered += 1;
      } catch (err: any) {
        const statusCode = Number(err?.statusCode || err?.code || 0);
        const msg = String(err?.body || err?.message || `Push HTTP ${statusCode || 'error'}`).trim();
        const lowerMsg = msg.toLowerCase();
        const isVapidOrStaleError =
          statusCode === 404 ||
          statusCode === 410 ||
          ((statusCode === 400 || statusCode === 401 || statusCode === 403) &&
            (lowerMsg.includes('vapid') ||
              lowerMsg.includes('applicationserverkey') ||
              lowerMsg.includes('unsubscribed') ||
              lowerMsg.includes('not registered') ||
              lowerMsg.includes('invalidregistration')));

        if (isVapidOrStaleError) {
          expiredEndpoints.add(sub.endpoint);
          if (lowerMsg.includes('vapid') || lowerMsg.includes('applicationserverkey')) {
            hadVapidMismatch = true;
          }
        }
        errors.push(msg);
      }
    })
  );

  if (expiredEndpoints.size > 0) {
    const remaining = subs.filter((s) => !expiredEndpoints.has(s.endpoint));
    await User.update(userId, { pushSubscriptions: remaining });
  }

  if (socketBroadcaster && delivered > 0) {
    try {
      socketBroadcaster(String(userId), 'demo-reminder-notification', payload);
    } catch {
      // Non-critical socket update
    }
  }

  let errorSummary: string | undefined;
  if (delivered === 0) {
    if (hadVapidMismatch) {
      errorSummary = `No active browser push subscription for ${user.name || user.email} (VAPID key mismatch cleared; reopen LogicBox to re-sync device).`;
    } else {
      errorSummary = errors.join('; ') || 'Push delivery failed';
    }
  }

  return {
    delivered,
    attempted: subs.length,
    removedExpired: expiredEndpoints.size,
    error: errorSummary,
  };
}

export async function sendTestPushToUser(user: IUser): Promise<{
  delivered: number;
  attempted: number;
  removedExpired: number;
  error?: string;
}> {
  if (!user?._id) {
    return { delivered: 0, attempted: 0, removedExpired: 0, error: 'Authenticated user missing' };
  }
  const nowFormatted = formatKolkataDemoDateTime(new Date(Date.now() + REMINDER_OFFSET_MS));
  return sendWebPushToUser(String(user._id), {
    title: 'LogicBox Push Notifications Active',
    body: `${REQUIRED_REMINDER_MESSAGE}\nTest alert for ${user.name || 'Teacher'} • ${nowFormatted}`,
    icon: '/icons/icon-192x192.png',
    badge: '/icons/icon-72x72.png',
    tag: `demo-reminder-test-${user._id}`,
    requireInteraction: false,
    data: {
      type: 'DEMO_REMINDER_TEST',
      url: '/dashboard/demo-sessions',
    },
  });
}

/**
 * Resolves the assigned teacher's User account and the assigned salesperson's User account (deduplicated).
 */
async function resolveDemoRecipients(demoSession: any): Promise<{
  teacherId: string;
  teacherName: string;
  salesExecutive: string;
  recipients: ResolvedRecipient[];
}> {
  const rawTeacher = demoSession?.teacher;
  const teacherId =
    rawTeacher && typeof rawTeacher === 'object' && rawTeacher._id
      ? String(rawTeacher._id)
      : rawTeacher && rawTeacher !== 'unassigned'
      ? String(rawTeacher)
      : '';

  if (!teacherId) {
    return {
      teacherId: '',
      teacherName: '',
      salesExecutive: String(demoSession?.salesExecutive || '').trim(),
      recipients: [],
    };
  }

  const recipientsMap = new Map<string, ResolvedRecipient>();
  let teacherName =
    rawTeacher && typeof rawTeacher === 'object' && rawTeacher.name ? String(rawTeacher.name) : '';

  const teacherDoc = await Teacher.findById(teacherId);
  if (teacherDoc?.name && !teacherName) {
    teacherName = String(teacherDoc.name);
  }

  let teacherUser: IUser | null = null;
  if (teacherDoc?.user) {
    const teacherUserId =
      typeof teacherDoc.user === 'object' && teacherDoc.user._id
        ? String(teacherDoc.user._id)
        : String(teacherDoc.user);
    teacherUser = await User.findById(teacherUserId);
  }
  if (!teacherUser && teacherDoc?.email) {
    teacherUser = await User.findOne({ email: String(teacherDoc.email).toLowerCase().trim() });
  }

  if (teacherUser?._id && teacherUser.role !== 'Inactive Teacher') {
    const uid = String(teacherUser._id);
    recipientsMap.set(uid, {
      userId: uid,
      name: teacherUser.name || teacherName || 'Assigned Teacher',
      role: 'Teacher',
    });
    if (!teacherName) teacherName = teacherUser.name;
  }

  const salesExecutiveName = String(demoSession?.salesExecutive || '').trim();
  const explicitSalesPersonId =
    demoSession?.salesPerson && typeof demoSession.salesPerson === 'object' && demoSession.salesPerson._id
      ? String(demoSession.salesPerson._id)
      : demoSession?.salesPerson
      ? String(demoSession.salesPerson)
      : '';

  let salesUser: IUser | null = null;
  if (explicitSalesPersonId) {
    salesUser = await User.findById(explicitSalesPersonId);
  } else if (salesExecutiveName) {
    const normalizedExec = salesExecutiveName.toLowerCase();
    const allUsers = await User.find({});
    salesUser =
      allUsers.find(
        (u) =>
          u.role === 'Sales Person' &&
          String(u.name || '').trim().toLowerCase() === normalizedExec
      ) ||
      allUsers.find(
        (u) =>
          (u.role === 'Admin' || u.role === 'Sub Admin') &&
          String(u.name || '').trim().toLowerCase() === normalizedExec
      ) ||
      null;
  }

  if (salesUser?._id) {
    const uid = String(salesUser._id);
    if (!recipientsMap.has(uid)) {
      recipientsMap.set(uid, {
        userId: uid,
        name: salesUser.name || salesExecutiveName || 'Sales Executive',
        role: 'Sales Person',
      });
    }
  }

  return {
    teacherId,
    teacherName: teacherName || 'Assigned Teacher',
    salesExecutive: salesExecutiveName || salesUser?.name || '',
    recipients: Array.from(recipientsMap.values()),
  };
}

function timerKey(demoId: string, reminderId: string): string {
  return `${demoId}:${reminderId}`;
}

export function clearTimersForDemo(demoId: string): void {
  const prefix = `${demoId}:`;
  for (const [key, handle] of activeTimers.entries()) {
    if (key.startsWith(prefix)) {
      clearTimeout(handle);
      activeTimers.delete(key);
    }
  }
}

function scheduleReminderTimer(reminder: DemoReminderRecord): void {
  if (reminder.status !== 'Pending') return;
  const key = timerKey(reminder.demoSessionId, reminder.id);
  const existingTimer = activeTimers.get(key);
  if (existingTimer) {
    clearTimeout(existingTimer);
    activeTimers.delete(key);
  }

  const scheduledMs = new Date(reminder.scheduledFor).getTime();
  const demoStartMs = new Date(reminder.demoStartUtc).getTime();
  const nowMs = Date.now();

  if (isNaN(scheduledMs) || isNaN(demoStartMs) || demoStartMs <= nowMs) {
    return;
  }

  const delayMs = scheduledMs - nowMs;
  if (delayMs > TIMER_WINDOW_MS) {
    // Long-horizon reminders are armed cleanly once within 24 hours by the DB sweeper
    return;
  }

  if (delayMs <= 0) {
    // Demo is within the 1-hour window right now -> deliver immediately without blocking caller
    setImmediate(() => {
      deliverDemoReminder(reminder.demoSessionId, reminder.id).catch((err) => {
        console.error('[WebPush] Immediate reminder delivery failed:', err?.message || err);
      });
    });
    return;
  }

  const handle = setTimeout(() => {
    activeTimers.delete(key);
    deliverDemoReminder(reminder.demoSessionId, reminder.id).catch((err) => {
      console.error('[WebPush] Scheduled reminder delivery failed:', err?.message || err);
    });
  }, delayMs);

  if (typeof handle.unref === 'function') {
    handle.unref();
  }
  activeTimers.set(key, handle);
}

/**
 * Atomically verifies pending state in DB, prevents duplicates, dispatches Web Push, and updates status.
 */
export async function deliverDemoReminder(
  demoSessionId: string,
  reminderId: string,
  options?: { allowRetryOnMissingSubscription?: boolean }
): Promise<boolean> {
  const lockKey = timerKey(demoSessionId, reminderId);
  if (inFlightDeliveries.has(lockKey)) {
    return false;
  }

  inFlightDeliveries.add(lockKey);
  try {
    return await withDemoLock(demoSessionId, async () => {
      const demo = await DemoSession.findById(demoSessionId);
      if (!demo || !Array.isArray(demo.reminderNotifications)) {
        clearTimersForDemo(demoSessionId);
        return false;
      }

      const list: DemoReminderRecord[] = [...demo.reminderNotifications];
      const idx = list.findIndex((r) => r.id === reminderId);
      if (idx === -1) return false;

      const current = { ...list[idx] };
      const canRetryMissingSub =
        Boolean(options?.allowRetryOnMissingSubscription) &&
        current.status === 'Failed' &&
        String(current.lastError || '').includes('No active browser push subscription');

      if (current.status !== 'Pending' && !canRetryMissingSub) {
        return false;
      }

      const nowIso = new Date().toISOString();
      const demoStatus = String(demo.status || '').trim().toLowerCase();
      const demoStartMs = new Date(current.demoStartUtc).getTime();

      if (INACTIVE_DEMO_STATUSES.has(demoStatus)) {
        list[idx] = {
          ...current,
          status: 'Cancelled',
          cancelledAt: nowIso,
          cancelReason: `Demo marked as ${demo.status}`,
          updatedAt: nowIso,
        };
        await DemoSession.findByIdAndUpdate(demoSessionId, { reminderNotifications: list });
        return false;
      }

      if (!isNaN(demoStartMs) && demoStartMs <= Date.now()) {
        list[idx] = {
          ...current,
          status: 'Cancelled',
          cancelledAt: nowIso,
          cancelReason: 'Demo start time already passed before delivery',
          updatedAt: nowIso,
        };
        await DemoSession.findByIdAndUpdate(demoSessionId, { reminderNotifications: list });
        return false;
      }

      // Duplicate prevention: verify no other Sent record shares this exact dedupeKey
      const alreadySent = list.some(
        (r, otherIdx) => otherIdx !== idx && r.dedupeKey === current.dedupeKey && r.status === 'Sent'
      );
      if (alreadySent) {
        list[idx] = {
          ...current,
          status: 'Cancelled',
          cancelledAt: nowIso,
          cancelReason: 'Duplicate notification prevented',
          updatedAt: nowIso,
        };
        await DemoSession.findByIdAndUpdate(demoSessionId, { reminderNotifications: list });
        return false;
      }

      const payload = buildReminderPayload(current);
      const result = await sendWebPushToUser(current.recipientUserId, payload);

      const latestDemo = await DemoSession.findById(demoSessionId);
      const latestList: DemoReminderRecord[] = Array.isArray(latestDemo?.reminderNotifications)
        ? [...latestDemo.reminderNotifications]
        : list;
      const latestIdx = latestList.findIndex((r) => r.id === reminderId);
      if (latestIdx === -1) return false;
      const latestCurrent = latestList[latestIdx];
      const latestStillRetriable =
        latestCurrent.status === 'Pending' ||
        (Boolean(options?.allowRetryOnMissingSubscription) &&
          latestCurrent.status === 'Failed' &&
          String(latestCurrent.lastError || '').includes('No active browser push subscription'));
      if (!latestStillRetriable) {
        return false;
      }

      const attempts = (latestCurrent.attempts || 0) + 1;
      if (result.delivered > 0) {
        latestList[latestIdx] = {
          ...latestCurrent,
          status: 'Sent',
          attempts,
          sentAt: nowIso,
          lastError: undefined,
          updatedAt: nowIso,
        };
        await DemoSession.findByIdAndUpdate(demoSessionId, { reminderNotifications: latestList });
        serverCache.clearPattern('demo_sessions_');
        return true;
      }

      latestList[latestIdx] = {
        ...latestCurrent,
        status: 'Failed',
        attempts,
        lastError: result.error || 'No push subscription or delivery failed',
        updatedAt: nowIso,
      };
      await DemoSession.findByIdAndUpdate(demoSessionId, { reminderNotifications: latestList });
      serverCache.clearPattern('demo_sessions_');
      return false;
    });
  } finally {
    inFlightDeliveries.delete(lockKey);
    const existingTimer = activeTimers.get(lockKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      activeTimers.delete(lockKey);
    }
  }
}

/**
 * Retries overdue active-window reminders for a user as soon as they subscribe on a device.
 */
export async function deliverOverdueRemindersForUser(userId: string): Promise<number> {
  const activeDemos = await DemoSession.find({
    status: { $nin: ['Cancelled', 'Completed'] },
  }).lean();

  const nowMs = Date.now();
  const candidateDeliveries: Array<{ demoId: string; reminderId: string }> = [];

  for (const demo of activeDemos) {
    const reminders: DemoReminderRecord[] = Array.isArray(demo.reminderNotifications)
      ? demo.reminderNotifications
      : [];
    for (const rec of reminders) {
      if (String(rec.recipientUserId) !== String(userId)) continue;
      const isRetriableFailed =
        rec.status === 'Failed' &&
        String(rec.lastError || '').includes('No active browser push subscription');
      if (rec.status !== 'Pending' && !isRetriableFailed) continue;

      const scheduledMs = new Date(rec.scheduledFor).getTime();
      const demoStartMs = new Date(rec.demoStartUtc).getTime();
      if (!isNaN(scheduledMs) && !isNaN(demoStartMs) && scheduledMs <= nowMs && demoStartMs > nowMs) {
        candidateDeliveries.push({ demoId: String(demo._id), reminderId: rec.id });
      }
    }
  }

  let deliveredCount = 0;
  for (const item of candidateDeliveries) {
    const ok = await deliverDemoReminder(item.demoId, item.reminderId, {
      allowRetryOnMissingSubscription: true,
    });
    if (ok) deliveredCount += 1;
  }
  return deliveredCount;
}

function isPrimarySchedulerWorker(): boolean {
  return !process.env.NODE_APP_INSTANCE || process.env.NODE_APP_INSTANCE === '0';
}

/**
 * Synchronizes scheduled reminder notifications for a demo on create, reschedule, reassignment, or cancellation.
 */
export async function syncDemoReminderNotifications(
  demoSession: any,
  options?: { cancelReason?: string; armTimers?: boolean }
): Promise<DemoReminderRecord[]> {
  if (!demoSession?._id) return [];
  const demoId = String(demoSession._id);
  return withDemoLock(demoId, async () => {
    const existingList: DemoReminderRecord[] = Array.isArray(demoSession.reminderNotifications)
      ? demoSession.reminderNotifications.map((r: DemoReminderRecord) => ({ ...r }))
      : [];

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const statusNormalized = String(demoSession.status || 'Scheduled').trim().toLowerCase();
    const parsed = parseDemoDateTimeKolkata(demoSession.date, demoSession.startTime, demoSession.endTime);

    const shouldCancelAll =
      Boolean(options?.cancelReason) ||
      INACTIVE_DEMO_STATUSES.has(statusNormalized) ||
      !parsed ||
      parsed.demoStartUtc.getTime() <= nowMs;

    let resolved: Awaited<ReturnType<typeof resolveDemoRecipients>> | null = null;
    if (!shouldCancelAll) {
      resolved = await resolveDemoRecipients(demoSession);
    }

    const activeRecipients = resolved?.recipients || [];
    if (shouldCancelAll || activeRecipients.length === 0) {
      let changed = false;
      const cancelReason =
        options?.cancelReason ||
        (INACTIVE_DEMO_STATUSES.has(statusNormalized)
          ? `Demo marked as ${demoSession.status}`
          : !parsed
          ? 'Demo date or start time missing'
          : parsed.demoStartUtc.getTime() <= nowMs
          ? 'Demo start time already passed'
          : 'No teacher assigned to demo session');

      const cancelledList = existingList.map((rec) => {
        if (rec.status === 'Pending') {
          changed = true;
          return {
            ...rec,
            status: 'Cancelled' as ReminderStatus,
            cancelledAt: nowIso,
            cancelReason,
            updatedAt: nowIso,
          };
        }
        return rec;
      });

      clearTimersForDemo(demoId);
      if (changed) {
        await DemoSession.findByIdAndUpdate(demoId, { reminderNotifications: cancelledList });
      }
      return cancelledList;
    }

    const demoStartUtcIso = parsed!.demoStartUtc.toISOString();
    const scheduledForIso = parsed!.scheduledFor.toISOString();
    const studentName = String(demoSession.studentName || 'Student').trim();
    const subject = String(demoSession.subject || 'Demo Session').trim();
    const teacherId = resolved!.teacherId;
    const teacherName = resolved!.teacherName;
    const salesExecutive = resolved!.salesExecutive;

    const desiredByDedupeKey = new Map<string, ResolvedRecipient>();
    for (const recipient of activeRecipients) {
      const key = `${demoId}:${recipient.userId}:${demoStartUtcIso}`;
      desiredByDedupeKey.set(key, recipient);
    }

    let changed = false;
    const updatedList: DemoReminderRecord[] = existingList.map((rec) => {
      if (rec.status === 'Pending' && !desiredByDedupeKey.has(rec.dedupeKey)) {
        changed = true;
        const oldTimerKey = timerKey(demoId, rec.id);
        const timer = activeTimers.get(oldTimerKey);
        if (timer) {
          clearTimeout(timer);
          activeTimers.delete(oldTimerKey);
        }
        return {
          ...rec,
          status: 'Cancelled' as ReminderStatus,
          cancelledAt: nowIso,
          cancelReason: 'Demo rescheduled or assignment updated',
          updatedAt: nowIso,
        };
      }

      if (rec.status === 'Pending' && desiredByDedupeKey.has(rec.dedupeKey)) {
        const needsMetadataUpdate =
          rec.studentName !== studentName ||
          rec.subject !== subject ||
          rec.teacherName !== teacherName ||
          rec.salesExecutive !== salesExecutive ||
          rec.demoEndTime !== parsed!.endTime24;
        if (needsMetadataUpdate) {
          changed = true;
          return {
            ...rec,
            studentName,
            subject,
            teacherName,
            salesExecutive,
            demoEndTime: parsed!.endTime24,
            updatedAt: nowIso,
          };
        }
      }

      return rec;
    });

    for (const [dedupeKey, recipient] of desiredByDedupeKey.entries()) {
      const alreadyActiveOrDelivered = updatedList.some(
        (rec) => rec.dedupeKey === dedupeKey && (rec.status === 'Pending' || rec.status === 'Sent')
      );
      if (alreadyActiveOrDelivered) continue;

      changed = true;
      updatedList.push({
        id: crypto.randomUUID(),
        dedupeKey,
        demoSessionId: demoId,
        recipientUserId: recipient.userId,
        recipientName: recipient.name,
        recipientRole: recipient.role,
        teacherId,
        teacherName,
        salesExecutive,
        studentName,
        subject,
        demoDate: parsed!.dateStr,
        demoStartTime: parsed!.startTime24,
        demoEndTime: parsed!.endTime24,
        demoStartUtc: demoStartUtcIso,
        scheduledFor: scheduledForIso,
        status: 'Pending',
        attempts: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    if (changed) {
      await DemoSession.findByIdAndUpdate(demoId, { reminderNotifications: updatedList });
    }

    if (options?.armTimers !== false && isPrimarySchedulerWorker()) {
      for (const rec of updatedList) {
        if (rec.status === 'Pending') {
          scheduleReminderTimer(rec);
        }
      }
    }

    return updatedList;
  });
}

/**
 * Cancels all pending reminders before a demo is moved to the recycle bin / deleted.
 */
export async function cancelDemoReminderNotificationsForDelete(demoSession: any): Promise<any> {
  if (!demoSession?._id) return demoSession;
  clearTimersForDemo(String(demoSession._id));
  const updatedList = await syncDemoReminderNotifications(demoSession, {
    cancelReason: 'Demo session deleted',
    armTimers: false,
  });
  if (typeof demoSession === 'object') {
    demoSession.reminderNotifications = updatedList;
  }
  return demoSession;
}

/**
 * Periodically reconciles pending reminders in DB to survive restarts and arm upcoming timers.
 */
export async function sweepPendingDemoReminders(): Promise<void> {
  if (sweepInFlight) return;
  sweepInFlight = true;
  try {
    const [activeDemos, allUsers] = await Promise.all([
      DemoSession.find({
        status: { $nin: ['Cancelled', 'Completed'] },
      }).lean(),
      User.find({}),
    ]);

    const usersWithSubs = new Set<string>(
      allUsers
        .filter((u) => Array.isArray(u.pushSubscriptions) && u.pushSubscriptions.some(isValidPushSubscription))
        .map((u) => String(u._id))
    );

    const nowMs = Date.now();
    const dueDeliveries: Array<{ demoId: string; reminderId: string; retryMissingSub: boolean }> = [];

    for (const demo of activeDemos) {
      const demoId = String(demo._id);
      const reminders: DemoReminderRecord[] = Array.isArray(demo.reminderNotifications)
        ? demo.reminderNotifications
        : [];
      if (reminders.length === 0) continue;

      const parsed = parseDemoDateTimeKolkata(demo.date, demo.startTime, demo.endTime);

      await withDemoLock(demoId, async () => {
        const latestDemo = await DemoSession.findById(demoId);
        const currentList: DemoReminderRecord[] = Array.isArray(latestDemo?.reminderNotifications)
          ? latestDemo.reminderNotifications
          : reminders;

        let needsCancelSave = false;
        const nextList = currentList.map((rec) => {
          const isMissingSubFailed =
            rec.status === 'Failed' &&
            String(rec.lastError || '').includes('No active browser push subscription');

          if (rec.status !== 'Pending' && !isMissingSubFailed) return rec;

          const demoStartMs = new Date(rec.demoStartUtc).getTime();
          if (!parsed || isNaN(demoStartMs) || demoStartMs <= nowMs) {
            if (rec.status === 'Pending') {
              needsCancelSave = true;
              return {
                ...rec,
                status: 'Cancelled' as ReminderStatus,
                cancelledAt: new Date(nowMs).toISOString(),
                cancelReason: 'Demo start time already passed',
                updatedAt: new Date(nowMs).toISOString(),
              };
            }
            return rec;
          }

          const scheduledMs = new Date(rec.scheduledFor).getTime();
          if (!isNaN(scheduledMs) && scheduledMs <= nowMs) {
            if (rec.status === 'Pending') {
              dueDeliveries.push({ demoId, reminderId: rec.id, retryMissingSub: false });
            } else if (isMissingSubFailed && usersWithSubs.has(String(rec.recipientUserId))) {
              // User has since subscribed on a browser; automatically retry delivery before demo start
              dueDeliveries.push({ demoId, reminderId: rec.id, retryMissingSub: true });
            }
          } else if (rec.status === 'Pending') {
            scheduleReminderTimer(rec);
          }
          return rec;
        });

        if (needsCancelSave) {
          await DemoSession.findByIdAndUpdate(demoId, { reminderNotifications: nextList });
        }
      });
    }

    for (const item of dueDeliveries) {
      await deliverDemoReminder(item.demoId, item.reminderId, {
        allowRetryOnMissingSubscription: item.retryMissingSub,
      }).catch((err) => {
        console.error('[WebPush] Sweep reminder delivery error:', err?.message || err);
      });
    }
  } catch (err: any) {
    console.error('[WebPush] Sweep error:', err?.message || err);
  } finally {
    sweepInFlight = false;
  }
}

export function initDemoReminderScheduler(): void {
  ensureVapidConfigured();
  if (!isPrimarySchedulerWorker()) {
    console.log(`[WebPush] Worker ${process.env.NODE_APP_INSTANCE} running in API-only mode; primary handles scheduler.`);
    return;
  }
  if (schedulerSweepInterval) return;

  // Run initial sweep shortly after DB connection initializes
  setTimeout(() => {
    sweepPendingDemoReminders().catch((err) => {
      console.error('[WebPush] Initial sweep error:', err?.message || err);
    });
  }, 2000).unref();

  schedulerSweepInterval = setInterval(() => {
    sweepPendingDemoReminders().catch((err) => {
      console.error('[WebPush] Interval sweep error:', err?.message || err);
    });
  }, SWEEP_INTERVAL_MS);

  if (typeof schedulerSweepInterval.unref === 'function') {
    schedulerSweepInterval.unref();
  }
  console.log('🔔 Web Push Demo Reminder scheduler initialized (Asia/Kolkata)');
}

export function stopDemoReminderScheduler(): void {
  if (schedulerSweepInterval) {
    clearInterval(schedulerSweepInterval);
    schedulerSweepInterval = null;
  }
  for (const handle of activeTimers.values()) {
    clearTimeout(handle);
  }
  activeTimers.clear();
}

/**
 * Returns demo reminder notification records visible to the requesting user.
 */
export async function getDemoRemindersForUser(
  user: IUser,
  options?: { scope?: string; status?: string }
): Promise<DemoReminderRecord[]> {
  const isAdminRole =
    user.role === 'Admin' || user.role === 'Super Admin' || user.role === 'Sub Admin';
  const includeAll = isAdminRole && options?.scope === 'all';
  const statusFilter = options?.status ? options.status.trim().toLowerCase() : '';

  const demos = await DemoSession.find({}).lean();
  const records: DemoReminderRecord[] = [];

  for (const demo of demos) {
    const reminders: DemoReminderRecord[] = Array.isArray(demo.reminderNotifications)
      ? demo.reminderNotifications
      : [];
    for (const rec of reminders) {
      if (!includeAll && String(rec.recipientUserId) !== String(user._id)) {
        continue;
      }
      if (statusFilter && rec.status.toLowerCase() !== statusFilter) {
        continue;
      }
      records.push(rec);
    }
  }

  records.sort((a, b) => {
    const tA = new Date(a.updatedAt || a.scheduledFor).getTime();
    const tB = new Date(b.updatedAt || b.scheduledFor).getTime();
    return tB - tA;
  });

  return records.slice(0, 100);
}
