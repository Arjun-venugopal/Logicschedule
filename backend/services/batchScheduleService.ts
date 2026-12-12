import Schedule from '../models/Schedule';
import Teacher from '../models/Teacher';
import Student from '../models/Student';
import DemoSession from '../models/DemoSession';
import { checkIntervalConflict } from '../utils/scheduleHelper';
import {
  DAY_INDEX,
  normalizeDateOnlyToUtc,
  computeEndTime,
  getKolkataNow,
} from '../utils/dateTime';

export const AUTO_COMPLETED_NOTE = 'Auto-generated as Completed (Classes Already Completed)';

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
    return 0;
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

  // Remove stale unconducted Scheduled classes from the past that have no attendance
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
        notes: AUTO_COMPLETED_NOTE,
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

  // Generate Upcoming (Scheduled) sessions from max(Start Date, Today) forward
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
    const dirtyRegular: any[] = [];
    for (let i = 0; i < regularScheduled.length; i++) {
      const targetNum = completedCount + i + 1;
      const targetNotes = `Class ${targetNum} of ${totalSessions}`;
      if (regularScheduled[i].sessionNumber !== targetNum || (regularScheduled[i].notes || '').startsWith('Class ')) {
        if (regularScheduled[i].sessionNumber !== targetNum || regularScheduled[i].notes !== targetNotes) {
          regularScheduled[i].sessionNumber = targetNum;
          if (!regularScheduled[i].notes || regularScheduled[i].notes.startsWith('Class ')) {
            regularScheduled[i].notes = targetNotes;
          }
          dirtyRegular.push(regularScheduled[i]);
        }
      }
    }
    for (let i = 0; i < dirtyRegular.length; i += 10) {
      await Promise.all(dirtyRegular.slice(i, i + 10).map((s: any) => s.save()));
    }
  }

  return schedulesToCreate.length;
}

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
