import { Request, Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import Batch from '../models/Batch';
import Schedule from '../models/Schedule';
import Teacher from '../models/Teacher';
import Student from '../models/Student';
import DemoSession from '../models/DemoSession';
import RecycleBin from '../models/RecycleBin';
import { escapeRegex, extractLevelNumber } from './studentController';
import { checkIntervalConflict, getKolkataNow } from '../utils/scheduleHelper';
import { serverCache, deleteDiskCache } from '../utils/cache';

// Day name → JS getUTCDay() index
export const DAY_INDEX: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
  thursday: 4, friday: 5, saturday: 6,
  Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3,
  Thursday: 4, Friday: 5, Saturday: 6,
};

export function normalizeDateOnlyToUtc(val: any): Date | undefined {
  if (!val) return undefined;
  const str = typeof val === 'string'
    ? val.split('T')[0]
    : (val instanceof Date ? val.toISOString().split('T')[0] : String(val).split('T')[0]);
  const parts = str.split('-').map(Number);
  if (parts.length < 3 || isNaN(parts[0]) || isNaN(parts[1]) || isNaN(parts[2])) return undefined;
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0));
}

export function computeEndTime(startTime: string, durationMinutes: number = 60): string {
  if (!startTime) return '10:00';
  const parts = startTime.split(':').map(Number);
  if (isNaN(parts[0])) return '10:00';
  const mins = (parts[0] * 60 + (parts[1] || 0) + durationMinutes) % (24 * 60);
  const endH = Math.floor(mins / 60);
  const endM = mins % 60;
  return `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
}

export function getSlotTimingForDay(batch: any, date: Date | number): { startTime: string; endTime: string } {
  const d = new Date(date);
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayName = dayNames[d.getUTCDay()];
  const dayNameLower = dayName ? dayName.toLowerCase() : '';
  const fallbackDur = (Number(batch.durationMinutes) >= 15 && Number(batch.durationMinutes) <= 360)
    ? Math.round(Number(batch.durationMinutes))
    : 60;

  const dayTimings = batch.dayTimings;
  if (dayTimings && typeof dayTimings === 'object') {
    const entry = dayTimings[dayName] || dayTimings[dayNameLower];
    if (entry && entry.startTime) {
      const sTime = entry.startTime;
      const eTime = entry.endTime || computeEndTime(sTime, fallbackDur);
      return { startTime: sTime, endTime: eTime };
    }
  }

  const sTime = batch.timing?.startTime || '09:00';
  const eTime = batch.timing?.endTime || computeEndTime(sTime, fallbackDur);
  return { startTime: sTime, endTime: eTime };
}

/**
 * Generate schedule entries for every matching class day starting from startDate.
 * If numberOfSessions is set, generates that exact number of classes.
 * Otherwise, generates schedules for 6 months (180 days) so classes are never cut off.
 * Detects conflicts with teacher's other batches and demo sessions in O(1) per date.
 */
export async function generateSchedulesForBatch(
  batch: any,
  rawPreCompletedClasses: number = 0,
  studentId?: string,
  customTargetSessions?: number
): Promise<number> {
  const { _id, assignedTeacher, timing, days, meetingLink, startDate, numberOfSessions } = batch;

  if (['Paused', 'Dropped', 'Cancelled', 'Archived'].includes(batch.status)) {
    return 0;
  }

  const hasTiming =
    (timing?.startTime && timing?.endTime) ||
    (batch.dayTimings && typeof batch.dayTimings === 'object' && Object.keys(batch.dayTimings).length > 0) ||
    timing?.startTime;

  if (!startDate || !days?.length || !hasTiming) {
    return 0; // Not enough info to auto-generate
  }

  const cursor = normalizeDateOnlyToUtc(startDate);
  if (!cursor) return 0;

  const teacherId = assignedTeacher?._id
    ? assignedTeacher._id.toString()
    : (assignedTeacher ? assignedTeacher.toString() : undefined);
  let batchTeacherName = assignedTeacher?.name || '';
  if (teacherId && !batchTeacherName) {
    try {
      const tDoc = await Teacher.findById(teacherId).populate('user', 'name');
      batchTeacherName = tDoc?.name || (tDoc as any)?.user?.name || '';
    } catch { }
  }

  const preCompletedClasses = Math.max(0, Number(rawPreCompletedClasses) || Number(batch.preCompletedClasses) || 0);
  const batchSessions = numberOfSessions && Number(numberOfSessions) > 0 ? Number(numberOfSessions) : 0;
  const targetSessions = (customTargetSessions && Number(customTargetSessions) > 0)
    ? Number(customTargetSessions)
    : batchSessions;
  const selectedDayIndexes = new Set((days as string[]).map((d) => DAY_INDEX[d]).filter(d => d !== undefined));

  const kolkata = getKolkataNow();
  const todayUtc = normalizeDateOnlyToUtc(kolkata.todayStr)!;

  // Pre-fetch all schedules for this batch (ignore archived/paused slots when creating active slots)
  const existingSchedules = await Schedule.find({ batch: _id });
  const activeExisting = existingSchedules.filter((s: any) => !s.isArchived && s.status !== 'Archived' && s.status !== 'Paused');
  const existingTimes = new Set(activeExisting.map((s: any) => new Date(s.date).getTime()));
  const existingCompletedCount = existingSchedules.filter((s: any) => s.status === 'Completed').length;

  // Pre-fetch teacher's other schedules and demo sessions to detect conflicts
  const teacherSlotsByDate = new Map<string, any[]>();
  if (teacherId) {
    const [tSchedsRaw, tDemos] = await Promise.all([
      Schedule.find({ teacher: teacherId, status: { $nin: ['Cancelled', 'Archived', 'Paused'] } }).select('date startTime endTime batch isArchived status'),
      DemoSession.find({ teacher: teacherId, status: { $ne: 'Cancelled' } }).select('date startTime endTime')
    ]);
    const tScheds = tSchedsRaw.filter((s: any) => !s.isArchived);

    const addToMap = (items: any[]) => {
      for (const item of items) {
        if (!item.date || !item.startTime || !item.endTime) continue;
        const dStr = normalizeDateOnlyToUtc(item.date)?.toISOString().split('T')[0];
        if (!dStr) continue;
        let list = teacherSlotsByDate.get(dStr);
        if (!list) {
          list = [];
          teacherSlotsByDate.set(dStr, list);
        }
        list.push(item);
      }
    };
    addToMap(tScheds);
    addToMap(tDemos);
  }

  // Pre-fetch students of this batch so attendance can be marked for pre-completed classes
  let batchStudentIds: string[] = [];
  try {
    const studentsInBatch = await Student.find({ batch: _id }).select('_id');
    batchStudentIds = studentsInBatch.map((s: any) => s._id.toString());
  } catch {
    // ignore
  }
  if (studentId && !batchStudentIds.includes(studentId)) {
    batchStudentIds.push(studentId);
  }

  const schedulesToCreate: any[] = [];
  const neededCompleted = Math.max(0, preCompletedClasses - existingCompletedCount);

  // Remove any stale unconducted Scheduled classes from the past that have no attendance
  // so they do not block upcoming target sessions from being scheduled!
  const stalePastScheduled = existingSchedules.filter((s: any) => {
    if (s.status !== 'Scheduled') return false;
    const dStr = normalizeDateOnlyToUtc(s.date)?.toISOString().split('T')[0];
    if (!dStr || dStr >= kolkata.todayStr) return false;
    const hasAttendance = Array.isArray(s.attendance) && s.attendance.some((a: any) => a.isPresent);
    return !hasAttendance;
  });
  if (stalePastScheduled.length > 0) {
    const staleIds = stalePastScheduled.map((s: any) => s._id);
    await Schedule.deleteMany({ _id: { $in: staleIds } });
  }

  const orderedCompletedSlots: Array<{ dateTime: number; dateKey: string; slotTiming: { startTime: string; endTime: string } }> = [];
  let completedCreated = 0;
  let scheduledCount = existingSchedules.filter((s: any) => {
    if (s.status !== 'Scheduled') return false;
    const sDateStr = normalizeDateOnlyToUtc(s.date)?.toISOString().split('T')[0];
    return Boolean(sDateStr && sDateStr >= kolkata.todayStr);
  }).length;
  const maxScanDays = 400;

  // Step 1: Gather needed Completed sessions (forward from past Start Date up to Today,
  // then backfilling backward along assigned weekdays if fewer slots fit before Today)
  if (neededCompleted > 0) {
    const forwardCompleted: Array<{ dateTime: number; dateKey: string; slotTiming: { startTime: string; endTime: string } }> = [];
    if (cursor.getTime() <= todayUtc.getTime()) {
      const pastCursor = new Date(cursor.getTime());
      let pastScanned = 0;
      while (pastScanned < maxScanDays && forwardCompleted.length < neededCompleted) {
        const dateKey = pastCursor.toISOString().split('T')[0];
        if (dateKey > kolkata.todayStr) break;

        if (selectedDayIndexes.has(pastCursor.getUTCDay())) {
          const pTime = pastCursor.getTime();
          if (!existingTimes.has(pTime)) {
            const slotTiming = getSlotTimingForDay(batch, pTime);
            const [sh, sm] = (slotTiming.startTime || '09:00').split(':').map(Number);
            const slotMins = (sh || 0) * 60 + (sm || 0);
            const isSlotPastOrNow =
              dateKey < kolkata.todayStr ||
              (dateKey === kolkata.todayStr && kolkata.currentTotalMinutes >= slotMins);

            if (isSlotPastOrNow) {
              forwardCompleted.push({ dateTime: pTime, dateKey, slotTiming });
              existingTimes.add(pTime);
            }
          }
        }
        pastCursor.setUTCDate(pastCursor.getUTCDate() + 1);
        pastScanned++;
      }
    }

    const backfilledCompleted: Array<{ dateTime: number; dateKey: string; slotTiming: { startTime: string; endTime: string } }> = [];
    const remainingToBackfill = neededCompleted - forwardCompleted.length;
    if (remainingToBackfill > 0) {
      const backAnchorMs = Math.min(cursor.getTime(), todayUtc.getTime());
      const backCursor = new Date(backAnchorMs);
      backCursor.setUTCDate(backCursor.getUTCDate() - 1);
      let backScanned = 0;

      while (backScanned < maxScanDays && backfilledCompleted.length < remainingToBackfill) {
        if (selectedDayIndexes.has(backCursor.getUTCDay())) {
          const bTime = backCursor.getTime();
          if (!existingTimes.has(bTime)) {
            const dateKey = backCursor.toISOString().split('T')[0];
            const slotTiming = getSlotTimingForDay(batch, bTime);
            backfilledCompleted.push({ dateTime: bTime, dateKey, slotTiming });
            existingTimes.add(bTime);
          }
        }
        backCursor.setUTCDate(backCursor.getUTCDate() - 1);
        backScanned++;
      }
    }

    orderedCompletedSlots.push(...backfilledCompleted.reverse(), ...forwardCompleted);

    for (let idx = 0; idx < orderedCompletedSlots.length; idx++) {
      const item = orderedCompletedSlots[idx];
      const daySlots = teacherSlotsByDate.get(item.dateKey) || [];
      const isConflict = checkIntervalConflict(daySlots, {
        startTime: item.slotTiming.startTime,
        endTime: item.slotTiming.endTime,
      });

      const completedSlot = {
        _id: `sched_${_id}_${item.dateKey}_${(item.slotTiming.startTime || '09:00').replace(':', '')}`,
        teacher: teacherId || undefined,
        completedBy: teacherId || undefined,
        completedByName: batchTeacherName || undefined,
        batch: _id,
        date: new Date(item.dateTime),
        startTime: item.slotTiming.startTime,
        endTime: item.slotTiming.endTime,
        status: 'Completed',
        sessionNumber: existingCompletedCount + idx + 1,
        conflict: isConflict,
        meetingLink: meetingLink || '',
        notes: 'Auto-generated as Completed (Classes Already Completed)',
        attendance: batchStudentIds.map((sId) => ({
          studentId: sId,
          isPresent: true,
          date: new Date(item.dateTime),
        })),
      };

      schedulesToCreate.push(completedSlot);
      daySlots.push(completedSlot);
      teacherSlotsByDate.set(item.dateKey, daySlots);
      completedCreated++;
    }
  }

  // Step 2: Generate Upcoming (Scheduled) sessions from max(Start Date, Today) forward
  const forwardCursor = new Date(Math.max(cursor.getTime(), todayUtc.getTime()));
  let forwardDaysScanned = 0;
  const effectiveCompletedBase = Math.max(preCompletedClasses, existingCompletedCount + completedCreated);

  while (forwardDaysScanned < maxScanDays) {
    if (targetSessions > 0 && (effectiveCompletedBase + scheduledCount) >= targetSessions) {
      break;
    }
    if (targetSessions === 0 && forwardDaysScanned >= 180) {
      break;
    }

    const dateKey = forwardCursor.toISOString().split('T')[0];

    if (selectedDayIndexes.has(forwardCursor.getUTCDay())) {
      const forwardTime = forwardCursor.getTime();

      if (!existingTimes.has(forwardTime)) {
        const daySlots = teacherSlotsByDate.get(dateKey) || [];
        const slotTiming = getSlotTimingForDay(batch, forwardTime);
        const isConflict = checkIntervalConflict(daySlots, {
          startTime: slotTiming.startTime,
          endTime: slotTiming.endTime,
        });

        const sessionNum = effectiveCompletedBase + scheduledCount + 1;
        const newSlot = {
          _id: `sched_${_id}_${dateKey}_${(slotTiming.startTime || '09:00').replace(':', '')}`,
          teacher: teacherId || undefined,
          batch: _id,
          date: new Date(forwardTime),
          startTime: slotTiming.startTime,
          endTime: slotTiming.endTime,
          status: 'Scheduled',
          sessionNumber: sessionNum,
          conflict: isConflict,
          meetingLink: meetingLink || '',
          notes: targetSessions > 0 ? `Class ${sessionNum} of ${targetSessions}` : 'Auto-generated for batch',
          attendance: batchStudentIds.map((sId) => ({
            studentId: sId,
            isPresent: false,
            date: new Date(forwardTime),
          })),
        };

        schedulesToCreate.push(newSlot);
        existingTimes.add(forwardTime);
        daySlots.push(newSlot);
        teacherSlotsByDate.set(dateKey, daySlots);
        scheduledCount++;
      }
    }

    forwardCursor.setUTCDate(forwardCursor.getUTCDate() + 1);
    forwardDaysScanned++;
  }

  if (schedulesToCreate.length > 0) {
    await Schedule.insertMany(schedulesToCreate);
  }

  return schedulesToCreate.length;
}

/**
 * Generates remaining future Scheduled sessions strictly from restartDateUtc forward,
 * preserving previously completed class counts without duplicating dates or backfilling past sessions.
 */
export async function generateRestartedSchedulesForBatch(params: {
  batch: any;
  restartDateUtc: Date;
  completedCount: number;
  totalSessions: number;
  studentId: string;
  restartTag?: string;
}): Promise<number> {
  const { batch, restartDateUtc, completedCount, totalSessions, studentId, restartTag } = params;
  const remaining = Math.max(0, totalSessions - completedCount);
  if (remaining === 0) return 0;

  const { _id, assignedTeacher, days, meetingLink } = batch;
  const selectedDayIndexes = new Set(
    (Array.isArray(days) && days.length > 0 ? days : ['Monday', 'Wednesday', 'Friday'])
      .map((d: string) => DAY_INDEX[d])
      .filter((d) => d !== undefined)
  );
  if (selectedDayIndexes.size === 0) return 0;

  const teacherId = assignedTeacher?._id
    ? assignedTeacher._id.toString()
    : (assignedTeacher ? assignedTeacher.toString() : undefined);

  const teacherSlotsByDate = new Map<string, any[]>();
  if (teacherId) {
    const [tSchedsRaw, tDemos] = await Promise.all([
      Schedule.find({ teacher: teacherId, status: { $nin: ['Cancelled', 'Archived', 'Paused'] } }).select('date startTime endTime batch isArchived status'),
      DemoSession.find({ teacher: teacherId, status: { $ne: 'Cancelled' } }).select('date startTime endTime')
    ]);
    const tScheds = tSchedsRaw.filter((s: any) => !s.isArchived);
    const addToMap = (items: any[]) => {
      for (const item of items) {
        if (!item.date || !item.startTime || !item.endTime) continue;
        const dStr = normalizeDateOnlyToUtc(item.date)?.toISOString().split('T')[0];
        if (!dStr) continue;
        const list = teacherSlotsByDate.get(dStr) || [];
        list.push(item);
        teacherSlotsByDate.set(dStr, list);
      }
    };
    addToMap(tScheds);
    addToMap(tDemos);
  }

  // Gather active batch students (excluding Dropped/Paused) & any active schedule dates already present
  const [studentsInBatch, existingBatchSchedules] = await Promise.all([
    Student.find({ batch: _id }).select('_id status'),
    Schedule.find({ batch: _id }),
  ]);

  const batchStudentIds: string[] = [];
  for (const st of studentsInBatch) {
    if (st?._id && st.status !== 'Dropped' && st.status !== 'Paused') {
      batchStudentIds.push(st._id.toString());
    }
  }
  if (studentId && !batchStudentIds.includes(studentId)) {
    batchStudentIds.push(studentId);
  }

  const activeExistingSchedules = existingBatchSchedules.filter(
    (s: any) => !s.isArchived && s.status !== 'Archived' && s.status !== 'Paused'
  );
  const existingActiveScheduledCount = activeExistingSchedules.filter(
    (s: any) => s.status === 'Scheduled' && !s.isExtraClass
  ).length;
  const activeExistingTimes = new Set(
    activeExistingSchedules
      .map((s: any) => normalizeDateOnlyToUtc(s.date)?.getTime())
      .filter(Boolean)
  );
  const existingIds = new Set(existingBatchSchedules.map((s: any) => s._id?.toString()));

  const schedulesToCreate: any[] = [];
  const forwardCursor = new Date(restartDateUtc.getTime());
  let created = 0;
  let scanned = 0;
  const suffix = restartTag || `r${Date.now()}`;

  while ((existingActiveScheduledCount + created) < remaining && scanned < 450) {
    if (selectedDayIndexes.has(forwardCursor.getUTCDay())) {
      const fTime = forwardCursor.getTime();
      if (!activeExistingTimes.has(fTime)) {
        const slotTiming = getSlotTimingForDay(batch, fTime);
        const dateKey = forwardCursor.toISOString().split('T')[0];
        const daySlots = teacherSlotsByDate.get(dateKey) || [];
        const isConflict = teacherId
          ? checkIntervalConflict(daySlots, { startTime: slotTiming.startTime, endTime: slotTiming.endTime })
          : false;

        const sessionNum = completedCount + existingActiveScheduledCount + created + 1;
        const baseId = `sched_${_id}_${dateKey}_${(slotTiming.startTime || '09:00').replace(':', '')}`;
        const slotId = existingIds.has(baseId) ? `${baseId}_${suffix}_${sessionNum}` : baseId;

        const newSlot = {
          _id: slotId,
          teacher: teacherId || undefined,
          batch: _id,
          date: new Date(fTime),
          startTime: slotTiming.startTime,
          endTime: slotTiming.endTime,
          status: 'Scheduled',
          isArchived: false,
          sessionNumber: sessionNum,
          conflict: isConflict,
          meetingLink: meetingLink || '',
          notes: `Class ${sessionNum} of ${totalSessions}`,
          attendance: batchStudentIds.map((sId) => ({
            studentId: sId,
            isPresent: false,
            date: new Date(fTime),
          })),
        };

        schedulesToCreate.push(newSlot);
        activeExistingTimes.add(fTime);
        existingIds.add(slotId);
        daySlots.push(newSlot);
        teacherSlotsByDate.set(dateKey, daySlots);
        created++;
      }
    }
    forwardCursor.setUTCDate(forwardCursor.getUTCDate() + 1);
    scanned++;
  }

  if (schedulesToCreate.length > 0) {
    await Schedule.insertMany(schedulesToCreate);

    // Ensure regular active Scheduled sessions have monotonic chronological session numbers after inserts
    const regularScheduled = (await Schedule.find({ batch: _id }))
      .filter((s: any) => !s.isArchived && s.status === 'Scheduled' && !s.isExtraClass)
      .sort((a: any, b: any) => new Date(a.date).getTime() - new Date(b.date).getTime());
    for (let i = 0; i < regularScheduled.length; i++) {
      const targetNum = completedCount + i + 1;
      const targetNotes = `Class ${targetNum} of ${totalSessions}`;
      if (regularScheduled[i].sessionNumber !== targetNum || (regularScheduled[i].notes || '').startsWith('Class ')) {
        if (regularScheduled[i].sessionNumber !== targetNum || regularScheduled[i].notes !== targetNotes) {
          regularScheduled[i].sessionNumber = targetNum;
          if (!regularScheduled[i].notes || regularScheduled[i].notes.startsWith('Class ')) {
            regularScheduled[i].notes = targetNotes;
          }
          await regularScheduled[i].save();
        }
      }
    }
  }

  return schedulesToCreate.length;
}

// @desc    Get all batches
// @route   GET /batches
// @access  Private
export const getBatches = async (req: any, res: Response) => {
  try {
    const isTeacher = req.user && req.user.role === 'Teacher';
    let teacherId = '';
    if (isTeacher) {
      const teacher = await Teacher.findOne({ user: req.user._id });
      if (teacher) teacherId = teacher._id.toString();
      else { res.json([]); return; }
    }

    const cacheKey = `batches_${isTeacher ? teacherId : 'all'}`;
    const cached = serverCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const query: any = isTeacher ? { assignedTeacher: teacherId } : {};
    const batches = await Batch.find(query).populate('assignedTeacher', 'name email');

    if (batches.length === 0) {
      serverCache.set(cacheKey, [], 30_000);
      res.json([]);
      return;
    }

    // Fetch schedules count and student retention info in parallel (no N+1)
    const batchIds = Array.from(new Set(batches.map((b: any) => b._id)));
    const batchMetaMap = new Map<string, any>();
    batches.forEach((b: any) => {
      batchMetaMap.set(b._id.toString(), b);
    });

    const [allSchedules, allStudentsForRetention] = await Promise.all([
      Schedule.find({ batch: { $in: batchIds } }),
      Student.find({}).select('batch currentLevel level status'),
    ]);

    const batchHasActiveStudent = new Set<string>();
    const level2PlusBatchIds = new Set<string>();
    allStudentsForRetention.forEach((st: any) => {
      if (!st.batch || st.status === 'Dropped') return;
      const bId = st.batch?._id ? st.batch._id.toString() : st.batch.toString();
      if (!bId) return;

      batchHasActiveStudent.add(bId);
      const batchMeta = batchMetaMap.get(bId);
      const batchLvl = extractLevelNumber(batchMeta?.retentionLevel || batchMeta?.name || batchMeta?.subject);
      const studentLvl = extractLevelNumber(st.currentLevel || st.level);

      // Only Level 2+ students qualify a batch as Retention (never Level 1 batch-switches)
      if (batchLvl !== 1 && ((studentLvl !== null && studentLvl >= 2) || (studentLvl === null && batchLvl !== null && batchLvl >= 2))) {
        level2PlusBatchIds.add(bId);
      }
    });

    const completedCountMap: Record<string, number> = {};
    const archivedCompletedCountMap: Record<string, number> = {};
    const activeCompletedCountMap: Record<string, number> = {};
    const batchHasArchivedMap = new Set<string>();
    const cancelledCountMap: Record<string, number> = {};
    const upcomingCountMap: Record<string, number> = {};
    const totalCountMap: Record<string, number> = {};
    const lastCompletedDateMap: Record<string, Date> = {};

    const kolkata = getKolkataNow();
    const todayStr = kolkata.todayStr;

    allSchedules.forEach((s: any) => {
      const bId = s.batch?._id ? s.batch._id.toString() : (s.batch ? s.batch.toString() : '');
      if (!bId) return;

      const isArchivedOrPaused = Boolean(s.isArchived) || s.status === 'Archived' || s.status === 'Paused';
      if (isArchivedOrPaused) {
        batchHasArchivedMap.add(bId);
      } else {
        totalCountMap[bId] = (totalCountMap[bId] || 0) + 1;
      }

      const sDateStr = s.date ? normalizeDateOnlyToUtc(s.date)?.toISOString().split('T')[0] : '';

      if (s.status === 'Completed') {
        completedCountMap[bId] = (completedCountMap[bId] || 0) + 1;
        if (s.isArchived) {
          archivedCompletedCountMap[bId] = (archivedCompletedCountMap[bId] || 0) + 1;
        } else {
          activeCompletedCountMap[bId] = (activeCompletedCountMap[bId] || 0) + 1;
        }
        if (s.date) {
          const sDate = new Date(s.date);
          if (!isNaN(sDate.getTime()) && (!lastCompletedDateMap[bId] || sDate > lastCompletedDateMap[bId])) {
            lastCompletedDateMap[bId] = sDate;
          }
        }
      } else if (isArchivedOrPaused) {
        // Archived / paused uncompleted schedules must NOT count as completed or upcoming active classes
        return;
      } else if (s.status === 'Cancelled') {
        cancelledCountMap[bId] = (cancelledCountMap[bId] || 0) + 1;
      } else {
        // Scheduled
        if (!sDateStr || sDateStr >= todayStr) {
          upcomingCountMap[bId] = (upcomingCountMap[bId] || 0) + 1;
        }
      }
    });

    const enrichedBatches = batches.map((b: any) => {
      const batchObj = b.toObject ? b.toObject() : b;
      const bId = batchObj._id.toString();
      const rawCompleted = completedCountMap[bId] || 0;
      const archivedCompleted = archivedCompletedCountMap[bId] || 0;
      const activeCompleted = activeCompletedCountMap[bId] || 0;
      const isGroupContinuation = Boolean(batchObj.restartedFromBatch);
      const isRestartedBatch = Boolean(
        batchObj.isRestarted ||
        batchObj.lastRestartDate ||
        isGroupContinuation ||
        batchHasArchivedMap.has(bId)
      );
      const preCompleted = Math.max(0, Number(batchObj.preCompletedClasses) || 0);
      const preRestartBase = isGroupContinuation
        ? Math.max(0, Number(batchObj.preRestartCompletedClasses ?? batchObj.preCompletedClasses) || 0)
        : Math.max(archivedCompleted, Math.max(0, Number(batchObj.preRestartCompletedClasses ?? batchObj.preCompletedClasses) || 0));
      const completedCount = isGroupContinuation
        ? (preRestartBase + rawCompleted)
        : Math.max(rawCompleted, preCompleted);
      const schedCount = totalCountMap[bId] || 0;
      const targetSessions = (batchObj.numberOfSessions && Number(batchObj.numberOfSessions) > 0)
        ? Number(batchObj.numberOfSessions)
        : Math.max(schedCount + (isGroupContinuation ? preRestartBase : 0), completedCount);

      const isClassCompleted = targetSessions > 0 && completedCount >= targetSessions;
      const effectiveStatus = (isClassCompleted && !['Dropped', 'Cancelled', 'Paused'].includes(batchObj.status))
        ? 'Completed'
        : batchObj.status;

      const batchLvl = extractLevelNumber(batchObj.retentionLevel || batchObj.name || batchObj.subject);
      const hasStudents = batchHasActiveStudent.has(bId);
      const computedIsRetention =
        batchLvl === 1
          ? false
          : hasStudents
            ? level2PlusBatchIds.has(bId)
            : Boolean(batchObj.isRetention || (batchLvl !== null && batchLvl >= 2));

      return {
        ...batchObj,
        status: effectiveStatus,
        isRetention: computedIsRetention,
        isRestarted: isRestartedBatch,
        archivedCompletedCount: archivedCompleted,
        activeCompletedCount: activeCompleted,
        preRestartCompletedClasses: preRestartBase,
        completedClassesCount: completedCount,
        cancelledClassesCount: cancelledCountMap[bId] || 0,
        upcomingClassesCount: upcomingCountMap[bId] || 0,
        totalClassesCount: targetSessions,
        scheduledClassesCount: schedCount,
        isCompleted: isClassCompleted || batchObj.status === 'Completed'
      };
    });

    serverCache.set(cacheKey, enrichedBatches, 30_000);
    res.json(enrichedBatches);
  } catch (error: any) {
    console.error('Get batches error:', error.message);
    res.status(500).json({ message: 'Server error', detail: error.message });
  }
};

// @desc    Create a batch + auto-generate schedule entries
// @route   POST /batches
// @access  Private/Admin
export const createBatch = async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      name, subject, assignedTeacher, studentsCount,
      timing, days, meetingLink,
      startDate, durationType, status, numberOfSessions, preCompletedClasses,
      dayTimings, timeMode, isRetention
    } = req.body;

    if (!name || !subject) {
      res.status(400).json({ message: 'Batch name and subject are required' });
      return;
    }

    const trimmedName = name.trim();
    // Check if batch with this name already exists (case-insensitive)
    const existingBatch = await Batch.findOne({
      name: { $regex: `^\\s*${escapeRegex(trimmedName)}\\s*$`, $options: 'i' }
    });
    if (existingBatch) {
      res.status(409).json({
        message: `A batch with the name "${trimmedName}" already exists. Please choose a different name.`,
        isDuplicate: true,
      });
      return;
    }

    const deterministicBatchId = `batch_${trimmedName.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;

    const kolkata = getKolkataNow();
    const cleanStartDate = startDate ? (normalizeDateOnlyToUtc(startDate)?.toISOString().split('T')[0] || '') : '';
    let validatedPreCompleted = 0;

    if (cleanStartDate) {
      if (cleanStartDate > kolkata.todayStr) {
        // Scenario B: Future Date -> 0 completed classes
        validatedPreCompleted = 0;
      } else if (cleanStartDate === kolkata.todayStr) {
        // Scenario A: Start Date is Today
        // Check if today is a configured class day and if time has passed
        const todayParts = cleanStartDate.split('-').map(Number);
        const todayUtc = new Date(Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2], 12, 0, 0));
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const todayDayName = dayNames[todayUtc.getUTCDay()];
        const isTodayClassDay = Array.isArray(days) && days.includes(todayDayName);

        if (isTodayClassDay) {
          const timingObj = (dayTimings && dayTimings[todayDayName]) || timing || {};
          const [th, tm] = (timingObj.startTime || '09:00').split(':').map(Number);
          const startMins = (th || 0) * 60 + (tm || 0);
          if (kolkata.currentTotalMinutes >= startMins) {
            validatedPreCompleted = 1;
          }
        }
      } else {
        // Scenario C: Start Date is in the past -> mandatory Total Completed Classes
        if (preCompletedClasses === undefined || preCompletedClasses === null || preCompletedClasses === '') {
          res.status(400).json({ message: 'Total Completed Classes is required when Start Date is in the past' });
          return;
        }
        const pre = Number(preCompletedClasses);
        if (isNaN(pre) || pre < 0 || !Number.isInteger(pre)) {
          res.status(400).json({ message: 'Total Completed Classes must be a whole number 0 or greater' });
          return;
        }
        if (numberOfSessions && pre > Number(numberOfSessions)) {
          res.status(400).json({ message: `Total Completed Classes cannot exceed total classes (${numberOfSessions})` });
          return;
        }
        validatedPreCompleted = pre;
      }
    }

    const createBatchLvl = extractLevelNumber(trimmedName) ?? extractLevelNumber(subject);
    const batch = await Batch.create({
      _id: deterministicBatchId,
      name: trimmedName,
      subject,
      assignedTeacher: assignedTeacher || undefined,
      studentsCount: studentsCount || 0,
      timing: timing || {},
      dayTimings: dayTimings || {},
      timeMode: timeMode || 'same',
      days: days || [],
      meetingLink: meetingLink || '',
      startDate: normalizeDateOnlyToUtc(startDate),
      durationType: durationType || 'Custom',
      status: status || 'Upcoming',
      isRetention: createBatchLvl === 1 ? false : Boolean(isRetention || (createBatchLvl !== null && createBatchLvl >= 2)),
      numberOfSessions: numberOfSessions || null,
      preCompletedClasses: validatedPreCompleted,
    });

    // Auto-generate calendar schedules for classes based on numberOfSessions or rolling window
    const generated = await generateSchedulesForBatch(batch, validatedPreCompleted);
    console.log(`✅ Auto-generated ${generated} schedule(s) for batch "${name}"`);

    // If teacher was assigned, automatically sync assignedTutor to any enrolled students
    if (batch.assignedTeacher) {
      const batchIdStr = batch._id.toString();
      const allStudents = await Student.find({});
      for (const st of allStudents) {
        const sBatchId = st.batch?._id ? st.batch._id.toString() : (st.batch ? st.batch.toString() : '');
        if (sBatchId === batchIdStr) {
          const currentTutor = st.assignedTutor?._id ? st.assignedTutor._id.toString() : (st.assignedTutor ? st.assignedTutor.toString() : '');
          const targetTeacherStr = (batch.assignedTeacher?._id || batch.assignedTeacher).toString();
          if (currentTutor !== targetTeacherStr) {
            st.assignedTutor = batch.assignedTeacher;
            await st.save();
          }
        }
      }
    }

    serverCache.clearPattern('batches_');
    serverCache.clearPattern('stats_');
    serverCache.clearPattern('schedules_');
    serverCache.clearPattern('students_');
    serverCache.clearPattern('timings_');
    serverCache.delete('teachers_all');
    deleteDiskCache('schedules_all');

    const populated = await batch.populate('assignedTeacher', 'name email');
    res.status(201).json({ ...(populated.toObject ? populated.toObject() : populated), schedulesGenerated: generated });
  } catch (error: any) {
    console.error('Create batch error:', error.message);
    if (error.code === '23505' || error.isDuplicate) {
      res.status(409).json({
        message: 'A batch with this name or identifier already exists.',
        isDuplicate: true,
      });
      return;
    }
    res.status(500).json({ message: 'Server error', detail: error.message });
  }
};

// @desc    Update a batch + regenerate schedules if dates/days/timing/teacher changed
// @route   PUT /batches/:id
// @access  Private/Admin
export const AUTO_COMPLETED_NOTE = 'Auto-generated as Completed (Classes Already Completed)';

/**
 * Synchronizes completed conductors, missing completed/upcoming calendar sessions,
 * and teacher conflict indicators whenever a batch or 1:1 student's teacher changes.
 */
export async function syncBatchTeacherAndCalendar(params: {
  batch: any;
  newTeacherId: string;
  oldTeacherId?: string;
  oldTeacherName?: string;
  ensureGenerated?: boolean;
}): Promise<void> {
  const { batch, newTeacherId, oldTeacherId = '', oldTeacherName = '', ensureGenerated = true } = params;
  if (!batch?._id) return;

  const existingAll = await Schedule.find({ batch: batch._id });
  const kolkata = getKolkataNow();

  // 1. Preserve completed classes with historical teacher attribution
  const dirtyCompleted: any[] = [];
  for (const cs of existingAll) {
    if (cs.status !== 'Completed') continue;
    let mod = false;
    if (!cs.completedBy) {
      cs.completedBy = cs.replacementTeacher || cs.teacher || oldTeacherId || newTeacherId || undefined;
      mod = true;
    }
    if (!cs.completedByName) {
      cs.completedByName = oldTeacherName || cs.teacher?.name || 'Teacher';
      mod = true;
    }
    if (mod) dirtyCompleted.push(cs);
  }
  const CHUNK_SIZE = 10;
  for (let i = 0; i < dirtyCompleted.length; i += CHUNK_SIZE) {
    await Promise.all(dirtyCompleted.slice(i, i + CHUNK_SIZE).map((s: any) => s.save()));
  }

  // 2. Ensure all completed & upcoming calendar slots are populated if batch schedule config is complete
  const hasTiming =
    (batch.timing?.startTime && batch.timing?.endTime) ||
    (batch.dayTimings && typeof batch.dayTimings === 'object' && Object.keys(batch.dayTimings).length > 0) ||
    batch.timing?.startTime;
  const canGenerateSchedules =
    ensureGenerated &&
    !['Paused', 'Dropped', 'Cancelled', 'Archived'].includes(batch.status) &&
    Boolean(batch.startDate && batch.days?.length && hasTiming);

  if (canGenerateSchedules) {
    const existingCompletedCount = existingAll.filter((s: any) => s.status === 'Completed').length;
    const existingUpcomingCount = existingAll.filter((s: any) => {
      if (s.isArchived || s.status !== 'Scheduled') return false;
      const dStr = normalizeDateOnlyToUtc(s.date)?.toISOString().split('T')[0];
      return Boolean(dStr && dStr >= kolkata.todayStr);
    }).length;

    const totalSessions = batch.numberOfSessions && Number(batch.numberOfSessions) > 0 ? Number(batch.numberOfSessions) : 0;
    const preCompleted = Math.max(0, Number(batch.preCompletedClasses) || 0);
    const isRestartedBatch = Boolean(batch.isRestarted || batch.restartedFromBatch || batch.lastRestartDate);

    const needsGeneration =
      existingUpcomingCount === 0 ||
      existingCompletedCount < preCompleted ||
      (totalSessions > 0 && Math.max(existingCompletedCount, preCompleted) + existingUpcomingCount < totalSessions);

    if (needsGeneration) {
      if (isRestartedBatch) {
        const isGroupContinuation = Boolean(batch.restartedFromBatch);
        const effectiveCompleted = isGroupContinuation
          ? Math.max(preCompleted, (Number(batch.preRestartCompletedClasses) || 0) + existingCompletedCount)
          : Math.max(preCompleted, existingCompletedCount);
        await generateRestartedSchedulesForBatch({
          batch,
          restartDateUtc: normalizeDateOnlyToUtc(batch.lastRestartDate || batch.startDate) || new Date(),
          completedCount: effectiveCompleted,
          totalSessions: totalSessions || 15,
          studentId: '',
        });
      } else {
        await generateSchedulesForBatch(batch, preCompleted);
      }
    }
  }

  // 3. Reassign all non-completed Scheduled slots to newTeacherId and recalculate conflicts in O(N)
  const refreshedScheds = await Schedule.find({ batch: batch._id });
  const targetTeacher = newTeacherId || undefined;
  const teacherSlotsByDate = new Map<string, any[]>();

  if (targetTeacher) {
    const [tSchedsRaw, tDemos] = await Promise.all([
      Schedule.find({ teacher: targetTeacher, status: { $nin: ['Cancelled', 'Archived', 'Paused'] } }).select('date startTime endTime batch _id isArchived'),
      DemoSession.find({ teacher: targetTeacher, status: { $ne: 'Cancelled' } }).select('date startTime endTime'),
    ]);
    const tScheds = tSchedsRaw.filter((s: any) => !s.isArchived);
    for (const item of [...tScheds, ...tDemos]) {
      if (!item.date || !item.startTime || !item.endTime) continue;
      const dStr = normalizeDateOnlyToUtc(item.date)?.toISOString().split('T')[0];
      if (!dStr) continue;
      const list = teacherSlotsByDate.get(dStr) || [];
      list.push(item);
      teacherSlotsByDate.set(dStr, list);
    }
  }

  const dirtyUpcoming: any[] = [];
  for (const fs of refreshedScheds) {
    if (fs.isArchived || fs.status !== 'Scheduled') continue;
    const currTeacherStr = fs.teacher?._id ? fs.teacher._id.toString() : (fs.teacher ? fs.teacher.toString() : '');
    const replStr = fs.replacementTeacher?._id ? fs.replacementTeacher._id.toString() : (fs.replacementTeacher ? fs.replacementTeacher.toString() : '');
    const fsDateStr = normalizeDateOnlyToUtc(fs.date)?.toISOString().split('T')[0] || '';
    const daySlots = (teacherSlotsByDate.get(fsDateStr) || []).filter(
      (item: any) => item._id?.toString() !== fs._id?.toString()
    );
    const nextConflict = targetTeacher && fs.startTime && fs.endTime
      ? checkIntervalConflict(daySlots, { startTime: fs.startTime, endTime: fs.endTime })
      : false;

    let changed = false;
    if (currTeacherStr !== String(targetTeacher || '')) {
      fs.teacher = targetTeacher;
      changed = true;
    }
    if (oldTeacherId && replStr === oldTeacherId) {
      fs.replacementTeacher = undefined;
      changed = true;
    }
    if (Boolean(fs.conflict) !== Boolean(nextConflict)) {
      fs.conflict = nextConflict;
      changed = true;
    }
    if (changed) dirtyUpcoming.push(fs);
  }

  for (let i = 0; i < dirtyUpcoming.length; i += CHUNK_SIZE) {
    await Promise.all(dirtyUpcoming.slice(i, i + CHUNK_SIZE).map((s: any) => s.save()));
  }
}

export const updateBatch = async (req: Request, res: Response): Promise<void> => {
  try {
    const batch = await Batch.findById(req.params.id as string);

    if (!batch) {
      res.status(404).json({ message: 'Batch not found' });
      return;
    }

    const oldTeacherId = batch.assignedTeacher?._id ? batch.assignedTeacher._id.toString() : (batch.assignedTeacher ? batch.assignedTeacher.toString() : '');
    const newTeacherId = req.body.assignedTeacher !== undefined ? (req.body.assignedTeacher || '') : oldTeacherId;
    const teacherChanged = req.body.assignedTeacher !== undefined && String(newTeacherId) !== String(oldTeacherId);

    const oldStartDate = batch.startDate ? normalizeDateOnlyToUtc(batch.startDate)?.toISOString() : '';
    const newStartDate = req.body.startDate !== undefined ? normalizeDateOnlyToUtc(req.body.startDate)?.toISOString() : oldStartDate;
    const startDateChanged = req.body.startDate !== undefined && String(newStartDate || '') !== String(oldStartDate || '');

    const oldDaysStr = JSON.stringify(Array.isArray(batch.days) ? batch.days : []);
    const newDaysStr = req.body.days !== undefined ? JSON.stringify(Array.isArray(req.body.days) ? req.body.days : []) : oldDaysStr;
    const daysChanged = req.body.days !== undefined && newDaysStr !== oldDaysStr;

    const oldTimingStr = JSON.stringify(batch.timing || {});
    const newTimingStr = req.body.timing !== undefined ? JSON.stringify(req.body.timing || {}) : oldTimingStr;
    const oldDayTimingsStr = JSON.stringify(batch.dayTimings || {});
    const newDayTimingsStr = req.body.dayTimings !== undefined ? JSON.stringify(req.body.dayTimings || {}) : oldDayTimingsStr;
    const timingChanged = newTimingStr !== oldTimingStr || newDayTimingsStr !== oldDayTimingsStr || (req.body.timeMode !== undefined && req.body.timeMode !== batch.timeMode);

    const oldPreCompleted = Number(batch.preCompletedClasses) || 0;
    const preCompletedChanged =
      req.body.preCompletedClasses !== undefined &&
      Number(req.body.preCompletedClasses) !== oldPreCompleted;
    const sessionsChanged =
      (req.body.numberOfSessions !== undefined && req.body.numberOfSessions !== batch.numberOfSessions) ||
      preCompletedChanged;

    const datesChanged = startDateChanged || daysChanged || timingChanged || sessionsChanged;

    batch.name = req.body.name ?? batch.name;
    batch.subject = req.body.subject ?? batch.subject;
    if (req.body.assignedTeacher !== undefined) {
      batch.assignedTeacher = req.body.assignedTeacher ? req.body.assignedTeacher : undefined;
    }
    batch.studentsCount = req.body.studentsCount ?? batch.studentsCount;
    batch.timing = req.body.timing ?? batch.timing;
    batch.dayTimings = req.body.dayTimings ?? batch.dayTimings;
    batch.timeMode = req.body.timeMode ?? batch.timeMode;
    batch.days = req.body.days ?? batch.days;
    batch.meetingLink = req.body.meetingLink ?? batch.meetingLink;
    batch.durationType = req.body.durationType ?? batch.durationType;
    batch.status = req.body.status ?? batch.status;
    const updatedBatchLvl = extractLevelNumber(batch.retentionLevel || batch.name || batch.subject);
    if (req.body.isRetention !== undefined) {
      batch.isRetention = updatedBatchLvl === 1 ? false : Boolean(req.body.isRetention);
    } else if (updatedBatchLvl === 1) {
      batch.isRetention = false;
    }
    batch.numberOfSessions = req.body.numberOfSessions !== undefined ? req.body.numberOfSessions : batch.numberOfSessions;

    if (req.body.startDate !== undefined)
      batch.startDate = normalizeDateOnlyToUtc(req.body.startDate);

    const existingSchedules = await Schedule.find({ batch: batch._id });
    const hasArchivedInBatch = existingSchedules.some(
      (s: any) => Boolean(s.isArchived) || s.status === 'Archived' || s.status === 'Paused'
    );
    const isRestartedBatch = Boolean(
      batch.isRestarted ||
      batch.restartedFromBatch ||
      batch.lastRestartDate ||
      req.body.isRestarted ||
      hasArchivedInBatch
    );

    const kolkataNow = getKolkataNow();
    const effectiveStartDate = batch.startDate ? (normalizeDateOnlyToUtc(batch.startDate)?.toISOString().split('T')[0] || '') : '';
    const realConductedCompletedCount = existingSchedules.filter(
      (s: any) => s.status === 'Completed' && s.notes !== AUTO_COMPLETED_NOTE
    ).length;
    const dbCompletedTotal = existingSchedules.filter((s: any) => s.status === 'Completed').length;
    let validatedUpdatePreCompleted = Number(batch.preCompletedClasses) || 0;

    if (isRestartedBatch) {
      batch.isRestarted = true;
      if (req.body.preCompletedClasses !== undefined && req.body.preCompletedClasses !== '') {
        const pre = Number(req.body.preCompletedClasses);
        if (isNaN(pre) || pre < 0 || !Number.isInteger(pre)) {
          res.status(400).json({ message: 'Total Completed Classes must be a whole number 0 or greater' });
          return;
        }
        if (batch.numberOfSessions && pre > Number(batch.numberOfSessions)) {
          res.status(400).json({ message: `Total Completed Classes cannot exceed total classes (${batch.numberOfSessions})` });
          return;
        }
        validatedUpdatePreCompleted = pre;
      }
      if (batch.restartedFromBatch || batch.preRestartCompletedClasses === undefined || req.body.preCompletedClasses !== undefined) {
        batch.preRestartCompletedClasses = Math.max(0, validatedUpdatePreCompleted - dbCompletedTotal);
      }
    } else if (effectiveStartDate) {
      const requestedPre =
        req.body.preCompletedClasses !== undefined && req.body.preCompletedClasses !== ''
          ? Number(req.body.preCompletedClasses)
          : undefined;
      if (requestedPre !== undefined && (isNaN(requestedPre) || requestedPre < 0 || !Number.isInteger(requestedPre))) {
        res.status(400).json({ message: 'Total Completed Classes must be a whole number 0 or greater' });
        return;
      }
      if (requestedPre !== undefined && batch.numberOfSessions && requestedPre > Number(batch.numberOfSessions)) {
        res.status(400).json({ message: `Total Completed Classes cannot exceed total classes (${batch.numberOfSessions})` });
        return;
      }

      if (effectiveStartDate > kolkataNow.todayStr) {
        validatedUpdatePreCompleted = Math.max(
          realConductedCompletedCount,
          requestedPre !== undefined ? requestedPre : (startDateChanged ? oldPreCompleted : 0)
        );
      } else if (effectiveStartDate === kolkataNow.todayStr) {
        const todayParts = effectiveStartDate.split('-').map(Number);
        const todayUtc = new Date(Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2], 12, 0, 0));
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const todayDayName = dayNames[todayUtc.getUTCDay()];
        const effectiveDays = batch.days || [];
        const isTodayClassDay = Array.isArray(effectiveDays) && effectiveDays.includes(todayDayName);

        let todayAutoCompleted = 0;
        if (isTodayClassDay) {
          const timingObj = (batch.dayTimings && batch.dayTimings[todayDayName]) || batch.timing || {};
          const [th, tm] = (timingObj.startTime || '09:00').split(':').map(Number);
          const startMins = (th || 0) * 60 + (tm || 0);
          if (kolkataNow.currentTotalMinutes >= startMins) {
            todayAutoCompleted = 1;
          }
        }
        validatedUpdatePreCompleted = Math.max(
          realConductedCompletedCount,
          todayAutoCompleted,
          requestedPre !== undefined ? requestedPre : oldPreCompleted
        );
      } else if (requestedPre !== undefined) {
        validatedUpdatePreCompleted = Math.max(realConductedCompletedCount, requestedPre);
      } else {
        validatedUpdatePreCompleted = Math.max(realConductedCompletedCount, oldPreCompleted);
      }
    }

    batch.preCompletedClasses = validatedUpdatePreCompleted;

    const updated = await batch.save();

    const kolkata = getKolkataNow();
    const todayStart = new Date(`${kolkata.todayStr}T00:00:00.000Z`);

    const existingFutureCount = existingSchedules.filter((s: any) => {
      if (s.isArchived) return false;
      const sDate = s.date ? new Date(s.date) : null;
      return s.status === 'Scheduled' && sDate && sDate >= todayStart;
    }).length;

    const hasTiming =
      (updated.timing?.startTime && updated.timing?.endTime) ||
      (updated.dayTimings && typeof updated.dayTimings === 'object' && Object.keys(updated.dayTimings).length > 0) ||
      updated.timing?.startTime;

    const targetTeacher = updated.assignedTeacher || null;
    const targetTeacherStr = targetTeacher ? (targetTeacher._id || targetTeacher).toString() : '';

    let oldTeacherName = '';
    let newTeacherName = '';
    if (teacherChanged) {
      try {
        if (oldTeacherId) {
          const oldDoc = await Teacher.findById(oldTeacherId).populate('user', 'name');
          oldTeacherName = oldDoc?.name || (oldDoc as any)?.user?.name || '';
        }
        if (newTeacherId) {
          const newDoc = await Teacher.findById(newTeacherId).populate('user', 'name');
          newTeacherName = newDoc?.name || (newDoc as any)?.user?.name || 'Teacher';
        }
      } catch (hErr: any) {
        console.warn('Error fetching teacher display names:', hErr?.message);
      }
    }

    const canGenerateSchedules = Boolean(updated.startDate && updated.days?.length && hasTiming);
    const onlyTimingChanged = timingChanged && !daysChanged && !startDateChanged && !sessionsChanged;
    const totalBatchSessions = (updated.numberOfSessions && Number(updated.numberOfSessions) > 0)
      ? Number(updated.numberOfSessions)
      : 15;
    const generateUpdatedSchedules = async (): Promise<number> => {
      if (isRestartedBatch) {
        const isGroupContinuation = Boolean(updated.restartedFromBatch);
        const batchCompletedCount = (await Schedule.find({ batch: updated._id }))
          .filter((s: any) => s.status === 'Completed').length;
        const effectiveCompleted = isGroupContinuation
          ? Math.max(validatedUpdatePreCompleted, (Number(updated.preRestartCompletedClasses) || 0) + batchCompletedCount)
          : Math.max(validatedUpdatePreCompleted, batchCompletedCount);
        return generateRestartedSchedulesForBatch({
          batch: updated,
          restartDateUtc: normalizeDateOnlyToUtc(updated.startDate) || new Date(),
          completedCount: effectiveCompleted,
          totalSessions: totalBatchSessions,
          studentId: '',
        });
      }
      return generateSchedulesForBatch(updated, updated.preCompletedClasses || 0);
    };

    if (onlyTimingChanged && canGenerateSchedules) {
      // 1. In-place update of all upcoming Scheduled sessions for this batch
      // Fetch teacher's other events to calculate conflicts in O(1)
      const activeTeacherId = targetTeacherStr || '';
      const teacherSlotsByDate = new Map<string, any[]>();
      if (activeTeacherId) {
        const [tSchedsRaw, tDemos] = await Promise.all([
          Schedule.find({ teacher: activeTeacherId, status: { $nin: ['Cancelled', 'Archived', 'Paused'] } }).select('date startTime endTime batch _id isArchived'),
          DemoSession.find({ teacher: activeTeacherId, status: { $ne: 'Cancelled' } }).select('date startTime endTime')
        ]);
        const tScheds = tSchedsRaw.filter((s: any) => !s.isArchived);
        for (const item of [...tScheds, ...tDemos]) {
          if (!item.date || !item.startTime || !item.endTime) continue;
          const dStr = normalizeDateOnlyToUtc(item.date)?.toISOString().split('T')[0];
          if (!dStr) continue;
          let list = teacherSlotsByDate.get(dStr);
          if (!list) {
            list = [];
            teacherSlotsByDate.set(dStr, list);
          }
          list.push(item);
        }
      }

      const allBatchSchedules = await Schedule.find({ batch: updated._id });
      const schedulesToUpdate: any[] = [];
      for (const s of allBatchSchedules) {
        if (s.isArchived || s.status !== 'Scheduled') continue;
        const sDateStr = normalizeDateOnlyToUtc(s.date)?.toISOString().split('T')[0];
        // Requirement 6: Do not change past attendance records or completed class history
        if (!sDateStr || sDateStr < kolkata.todayStr) continue;
        // If today's class has already been marked with attendance, leave it untouched
        if (sDateStr === kolkata.todayStr && Array.isArray(s.attendance) && s.attendance.some((a: any) => Boolean(a.isPresent))) {
          continue;
        }

        const slotTiming = getSlotTimingForDay(updated, s.date);
        s.startTime = slotTiming.startTime;
        s.endTime = slotTiming.endTime;
        if (teacherChanged) {
          s.teacher = targetTeacher;
        }

        // Recalculate conflict for this schedule against teacher's other slots
        const daySlots = (teacherSlotsByDate.get(sDateStr) || []).filter(
          (item: any) => item._id?.toString() !== s._id?.toString()
        );
        s.conflict = checkIntervalConflict(daySlots, {
          startTime: s.startTime,
          endTime: s.endTime,
        });

        schedulesToUpdate.push(s);
      }

      const CHUNK_SIZE = 10;
      for (let i = 0; i < schedulesToUpdate.length; i += CHUNK_SIZE) {
        await Promise.all(schedulesToUpdate.slice(i, i + CHUNK_SIZE).map((s: any) => s.save()));
      }
      const syncedCount = schedulesToUpdate.length;
      console.log(`⏱️ Automatically synced new timing to ${syncedCount} upcoming session(s) for batch "${updated.name}"`);

      // If there were no upcoming schedules at all, auto-generate remaining needed
      if (existingFutureCount === 0) {
        const generated = await generateUpdatedSchedules();
        console.log(`🔄 Auto-scheduled ${generated} class(es) for batch "${updated.name}"`);
      }
    } else if (datesChanged && canGenerateSchedules) {
      // Days, timing, or start date changed: remove unconducted Scheduled sessions cleanly
      // and regenerate auto-placeholder Completed slots if startDate or preCompletedClasses changed
      const existingAll = await Schedule.find({ batch: updated._id });
      const idsToDelete: string[] = [];
      const autoCompletedExisting: any[] = [];
      for (const s of existingAll) {
        if (s.isArchived) continue;
        const hasAttendance = Array.isArray(s.attendance) && s.attendance.some((a: any) => Boolean(a.isPresent));
        if (s.status === 'Scheduled' && !hasAttendance) {
          idsToDelete.push(s._id.toString());
        } else if (
          (startDateChanged || preCompletedChanged) &&
          !isRestartedBatch &&
          s.status === 'Completed' &&
          s.notes === AUTO_COMPLETED_NOTE
        ) {
          autoCompletedExisting.push(s);
        }
      }
      if (autoCompletedExisting.length > 0) {
        if (!effectiveStartDate || effectiveStartDate < kolkataNow.todayStr) {
          for (const s of autoCompletedExisting) {
            idsToDelete.push(s._id.toString());
          }
        } else {
          // Moving/keeping Start Date Today or Future: preserve existing previous classes on their dates
          const totalExistingCompleted = existingAll.filter((s: any) => s.status === 'Completed').length;
          const excess = Math.max(0, totalExistingCompleted - validatedUpdatePreCompleted);
          if (excess > 0) {
            const newestFirst = [...autoCompletedExisting].sort(
              (a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime()
            );
            for (let k = 0; k < Math.min(excess, newestFirst.length); k++) {
              idsToDelete.push(newestFirst[k]._id.toString());
            }
          }
        }
      }
      if (idsToDelete.length > 0) {
        await Schedule.deleteMany({ _id: { $in: idsToDelete } });
      }
      const generated = await generateUpdatedSchedules();
      console.log(`🔄 Auto-scheduled/regenerated ${generated} class(es) for batch "${updated.name}"`);
    } else if (canGenerateSchedules && existingFutureCount === 0) {
      const generated = await generateUpdatedSchedules();
      console.log(`🔄 Auto-scheduled ${generated} class(es) for batch "${updated.name}"`);
    }

    if (teacherChanged) {
      await syncBatchTeacherAndCalendar({
        batch: updated,
        newTeacherId: targetTeacherStr,
        oldTeacherId,
        oldTeacherName,
        ensureGenerated: true,
      });
    }

    // Automatically sync assigned teacher to all enrolled students in this batch and record teacherHistory
    const batchIdStr = updated._id ? updated._id.toString() : '';
    const allStudents = await Student.find({});
    for (const st of allStudents) {
      const stBatchId = st.batch?._id ? st.batch._id.toString() : (st.batch ? st.batch.toString() : '');
      if (stBatchId === batchIdStr) {
        const currentTutor = st.assignedTutor?._id ? st.assignedTutor._id.toString() : (st.assignedTutor ? st.assignedTutor.toString() : '');
        if (teacherChanged && currentTutor !== targetTeacherStr && targetTeacherStr) {
          if (!st.teacherHistory || !Array.isArray(st.teacherHistory)) st.teacherHistory = [];
          st.teacherHistory.push({
            teacher: targetTeacherStr,
            teacherName: newTeacherName,
            previousTeacher: currentTutor || undefined,
            previousTeacherName: oldTeacherName || undefined,
            changedAt: new Date(),
            changedBy: (req as any).user?._id || undefined,
            reason: 'Batch assigned teacher changed',
          });
          st.assignedTutor = targetTeacher;
          await st.save();
        } else if (currentTutor !== targetTeacherStr) {
          st.assignedTutor = targetTeacher;
          await st.save();
        }
      }
    }

    serverCache.clearPattern('batches_');
    serverCache.clearPattern('stats_');
    serverCache.clearPattern('schedules_');
    serverCache.clearPattern('students_');
    serverCache.clearPattern('timings_');
    serverCache.delete('teachers_all');
    deleteDiskCache('schedules_all');
    if (oldTeacherId) deleteDiskCache(`schedules_teacher_${oldTeacherId}`);
    if (newTeacherId) deleteDiskCache(`schedules_teacher_${newTeacherId}`);

    await updated.populate('assignedTeacher', 'name email');
    res.json(updated);
  } catch (error: any) {
    console.error('Update batch error:', error.message);
    res.status(500).json({ message: 'Server error', detail: error.message });
  }
};

// @desc    Delete a batch + its auto-generated schedules
// @route   DELETE /batches/:id
// @access  Private/Admin
export const deleteBatch = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const batch = await Batch.findById(req.params.id as string);

    if (!batch) {
      res.status(404).json({ message: 'Batch not found' });
      return;
    }

    // Capture all auto-generated schedules tied to this batch
    const schedules = await Schedule.find({ batch: batch._id });

    // Save batch and schedules snapshot to Recycle Bin
    await RecycleBin.addToBin({
      entityType: 'batch',
      entityId: batch._id,
      name: batch.name || 'Unnamed Batch',
      secondaryInfo: `${batch.subject || ''} • ${schedules.length} schedule(s)`,
      itemData: batch,
      associatedData: {
        schedules: schedules.map((s: any) => ({ ...s })),
      },
      deletedBy: req.user,
    });

    // Remove all auto-generated schedules tied to this batch
    await Schedule.deleteMany({ batch: batch._id });
    console.log(`🗑️  Archived and removed ${schedules.length} schedule(s) for deleted batch "${batch.name}"`);

    await Batch.deleteOne({ _id: batch._id });
    serverCache.clearPattern('batches_');
    serverCache.clearPattern('stats_');
    serverCache.clearPattern('schedules_');
    deleteDiskCache('schedules_all');
    res.json({ message: 'Batch and its schedules moved to Recycle Bin' });
  } catch (error: any) {
    console.error('Delete batch error:', error.message);
    res.status(500).json({ message: 'Server error', detail: error.message });
  }
};

// @desc    Get batch analytics (schedules, attendance, progress)
// @route   GET /batches/:id/analytics
// @access  Private
export const getBatchAnalytics = async (req: Request, res: Response): Promise<void> => {
  try {
    const batch = await Batch.findById(req.params.id as string).populate('assignedTeacher', 'name email');
    if (!batch) {
      res.status(404).json({ message: 'Batch not found' });
      return;
    }

    const students = await Student.find({ batch: batch._id });
    const batchSchedules = await Schedule.find({ batch: batch._id }).sort({ date: 1 });

    let preRestartFromOldBatch: any[] = [];
    if (batch.restartedFromBatch) {
      const oldBatchScheds = await Schedule.find({
        batch: batch.restartedFromBatch,
        status: 'Completed',
      }).sort({ date: 1 });
      const batchStuIds = new Set(students.map((st: any) => st._id?.toString()).filter(Boolean));
      preRestartFromOldBatch = oldBatchScheds
        .filter((s: any) => {
          if (batchStuIds.size === 0 || !Array.isArray(s.attendance) || s.attendance.length === 0) return true;
          const rec = s.attendance.find((a: any) => batchStuIds.has((a.studentId?._id || a.studentId || '').toString()));
          return !rec || rec.isPresent !== false;
        })
        .map((s: any) => ({ ...(s.toObject ? s.toObject() : s), isPreRestartCompleted: true }));
    }

    const schedById = new Map<string, any>();
    for (const s of [...preRestartFromOldBatch, ...batchSchedules]) {
      const idStr = s._id?.toString();
      if (idStr && !schedById.has(idStr)) {
        schedById.set(idStr, s);
      }
    }
    const allSchedules = Array.from(schedById.values()).sort(
      (a: any, b: any) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );

    const schedules = allSchedules.filter(
      (s: any) => s.status !== 'Paused' && s.status !== 'Archived' && (!s.isArchived || s.status === 'Completed')
    );

    const completedClasses = schedules.filter((s: any) => s.status === 'Completed');
    const archivedCompletedCount = batchSchedules.filter((s: any) => Boolean(s.isArchived) && s.status === 'Completed').length;
    const activeCompletedCount = batchSchedules.filter((s: any) => !s.isArchived && s.status === 'Completed').length;
    const cancelledClasses = schedules.filter((s: any) => s.status === 'Cancelled');
    const upcomingClasses = schedules.filter((s: any) => !s.isArchived && s.status === 'Scheduled');

    const isGroupContinuation = Boolean(batch.restartedFromBatch);

    const preCompleted = Math.max(0, Number(batch.preCompletedClasses) || 0);
    const preRestartBase = isGroupContinuation
      ? Math.max(preRestartFromOldBatch.length, Math.max(0, Number(batch.preRestartCompletedClasses ?? batch.preCompletedClasses) || 0))
      : Math.max(archivedCompletedCount, Math.max(0, Number(batch.preRestartCompletedClasses ?? batch.preCompletedClasses) || 0));
    const effectiveCompletedCount = isGroupContinuation
      ? Math.max(completedClasses.length, preRestartBase + activeCompletedCount)
      : Math.max(completedClasses.length, preCompleted);

    // Compute attendance statistics per student
    const attendanceStats = students.map((stu: any) => {
      let presentCount = 0;
      let totalCount = 0;

      completedClasses.forEach((cls: any) => {
        const record = cls.attendance?.find((a: any) => a.studentId?.toString() === stu._id.toString());
        if (record) {
          totalCount++;
          if (record.isPresent) presentCount++;
        } else {
          totalCount++;
          presentCount++;
        }
      });

      return {
        studentId: stu._id,
        name: stu.name,
        email: stu.email,
        phone: stu.mobileNumber || stu.phone,
        presentCount: Math.max(presentCount, effectiveCompletedCount),
        totalCount: Math.max(totalCount, effectiveCompletedCount),
        percentage: totalCount > 0 ? Math.round((presentCount / totalCount) * 100) : 0,
        projectSubmissions: stu.projectSubmissions || [],
      };
    });

    const targetSessions = (batch.numberOfSessions && Number(batch.numberOfSessions) > 0)
      ? Number(batch.numberOfSessions)
      : Math.max(schedules.length + (isGroupContinuation && preRestartFromOldBatch.length === 0 ? preRestartBase : 0), effectiveCompletedCount);

    res.json({
      batch,
      studentsCount: students.length,
      totalSchedules: targetSessions,
      completedSchedules: effectiveCompletedCount,
      cancelledSchedules: cancelledClasses.length,
      upcomingSchedules: upcomingClasses.length,
      attendanceStats,
      students: students.map((s: any) => ({
        _id: s._id,
        name: s.name,
        email: s.email,
        phone: s.mobileNumber || s.phone,
        projectSubmissions: s.projectSubmissions || [],
      })),
      schedules,
    });
  } catch (error: any) {
    console.error('Analytics error:', error.message);
    res.status(500).json({ message: 'Server error', detail: error.message });
  }
};
