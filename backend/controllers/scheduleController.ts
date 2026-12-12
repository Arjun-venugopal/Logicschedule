import { Request, Response } from 'express';
import Schedule from '../models/Schedule';
import Batch from '../models/Batch';
import Teacher from '../models/Teacher';
import Student from '../models/Student';
import RecycleBin from '../models/RecycleBin';
import { checkTeacherConflict } from '../utils/scheduleHelper';
import { getKolkataNow, formatDateToYYYYMMDD, normalizeDateOnlyToUtc, computeEndTime } from '../utils/dateTime';
import { serverCache, saveDiskCache, readDiskCache, deleteDiskCache } from '../utils/cache';
import { getSlotTimingForDay } from '../services/batchScheduleService';
import { resolveScheduleAttendance } from '../utils/attendanceHelper';

// @desc    Get all schedules
// @route   GET /schedules
// @access  Private
export const getSchedules = async (req: any, res: Response) => {
  const isTeacher = req.user && req.user.role === 'Teacher';
  const cacheKey = isTeacher ? `schedules_teacher_${req.user._id}` : 'schedules_all';

  try {
    const cached = serverCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    let schedules: any[] = [];

    // If logged in user is a Teacher, only fetch their schedules using indexed queries
    if (isTeacher) {
      const teacher = await Teacher.findOne({ user: req.user._id });
      if (teacher) {
        const teacherBatches = await Batch.find({ assignedTeacher: teacher._id }).select('_id');
        const teacherBatchIds = teacherBatches.map((b: any) => b._id.toString());

        // Query teacher, replacementTeacher, and active batch schedules
        const [primarySchedules, replacementSchedules, batchSchedules] = await Promise.all([
          Schedule.find({ teacher: teacher._id })
            .sort({ date: -1 })
            .populate('teacher', 'name email')
            .populate('batch', 'name subject status assignedTeacher')
            .populate('replacementTeacher', 'name email'),
          Schedule.find({ replacementTeacher: teacher._id })
            .sort({ date: -1 })
            .populate('teacher', 'name email')
            .populate('batch', 'name subject status assignedTeacher')
            .populate('replacementTeacher', 'name email'),
          teacherBatchIds.length > 0
            ? Schedule.find({ batch: { $in: teacherBatchIds }, status: { $in: ['Scheduled', 'Completed'] } })
                .sort({ date: -1 })
                .populate('teacher', 'name email')
                .populate('completedBy', 'name email')
                .populate('batch', 'name subject status assignedTeacher')
                .populate('replacementTeacher', 'name email')
            : Promise.resolve([])
        ]);

        const map = new Map<string, any>();
        primarySchedules.forEach((s: any) => {
          // If this upcoming scheduled class belongs to a batch assigned to a different teacher,
          // do NOT display it to the former teacher (unless they are assigned as replacement)
          if (s.status === 'Scheduled' && s.batch && typeof s.batch === 'object') {
            const bTeacherId = s.batch.assignedTeacher?._id ? s.batch.assignedTeacher._id.toString() : (s.batch.assignedTeacher ? s.batch.assignedTeacher.toString() : '');
            const repTeacherId = s.replacementTeacher?._id ? s.replacementTeacher._id.toString() : (s.replacementTeacher ? s.replacementTeacher.toString() : '');
            if (bTeacherId && bTeacherId !== teacher._id.toString() && repTeacherId !== teacher._id.toString()) {
              return;
            }
          }
          map.set(s._id.toString(), s);
        });
        replacementSchedules.forEach((s: any) => map.set(s._id.toString(), s));
        batchSchedules.forEach((s: any) => map.set(s._id.toString(), s));
        schedules = Array.from(map.values()).sort((a: any, b: any) => {
          const tA = a.date ? new Date(a.date).getTime() : 0;
          const tB = b.date ? new Date(b.date).getTime() : 0;
          return tB - tA;
        });
      } else {
        res.json([]);
        return;
      }
    } else {
      schedules = await Schedule.find({})
        .sort({ date: -1 })
        .populate('teacher', 'name email')
        .populate('batch', 'name subject status')
        .populate('replacementTeacher', 'name email');
    }

    // Filter out dropped students from regular schedules according to requirements:
    // - Do not display dropped students in daily or weekly schedules
    // - Remove them from upcoming class lists
    // - Preserve their previous attendance and class history for admin reference
    // - Only Active students should be visible in the regular class schedule
    const [allStudents, allBatches] = await Promise.all([
      Student.find({}).select('_id batch status'),
      Batch.find({}).select('_id status')
    ]);

    const droppedStudentIdSet = new Set<string>();
    const batchActiveStudentsMap = new Map<string, number>();
    const batchTotalStudentsMap = new Map<string, number>();
    const explicitlyDroppedBatchSet = new Set<string>();
    const explicitlyPausedBatchSet = new Set<string>();

    for (const b of allBatches) {
      if (!b) continue;
      if (b.status === 'Dropped' || b.status === 'Cancelled') {
        explicitlyDroppedBatchSet.add(b._id.toString());
      } else if (b.status === 'Paused') {
        explicitlyPausedBatchSet.add(b._id.toString());
      }
    }

    for (const st of allStudents) {
      const sId = st._id.toString();
      const isInactive = st.status === 'Dropped' || st.status === 'Paused';
      if (isInactive) {
        droppedStudentIdSet.add(sId);
      }
      const bId = st.batch?._id ? st.batch._id.toString() : (st.batch ? st.batch.toString() : '');
      if (bId) {
        batchTotalStudentsMap.set(bId, (batchTotalStudentsMap.get(bId) || 0) + 1);
        if (!isInactive) {
          batchActiveStudentsMap.set(bId, (batchActiveStudentsMap.get(bId) || 0) + 1);
        }
      }
    }

    const visibleSchedules: any[] = [];
    for (const s of schedules) {
      const isCompletedRecord = s.status === 'Completed';
      if (s.status === 'Archived' || s.status === 'Paused' || (s.isArchived && !isCompletedRecord)) {
        // Archived / paused uncompleted classes must not appear in active schedules or teacher calendars
        continue;
      }

      const bId = s.batch?._id ? s.batch._id.toString() : (s.batch ? s.batch.toString() : '');
      const isDroppedBatch = explicitlyDroppedBatchSet.has(bId);
      const isPausedBatch = explicitlyPausedBatchSet.has(bId);
      const totalInBatch = batchTotalStudentsMap.get(bId) || 0;
      const activeInBatch = batchActiveStudentsMap.get(bId) || 0;

      // Always drop dropped batches; for paused batches/students, hide upcoming/uncompleted slots while keeping historical Completed records
      if (isDroppedBatch) {
        continue;
      }
      if (!isCompletedRecord && (isPausedBatch || (totalInBatch > 0 && activeInBatch === 0))) {
        continue;
      }

      // If schedule is upcoming / scheduled, filter out dropped/paused students from attendance list
      if (s.status === 'Scheduled' && Array.isArray(s.attendance)) {
        s.attendance = s.attendance.filter((a: any) => {
          const aStudentId = (a.studentId?._id || a.studentId || '').toString();
          return !droppedStudentIdSet.has(aStudentId);
        });
      }

      visibleSchedules.push(s);
    }
    schedules = visibleSchedules;

    // Cache schedules in memory and persistent disk
    serverCache.set(cacheKey, schedules, 60_000);
    saveDiskCache(cacheKey, schedules);
    if (!isTeacher) {
      saveDiskCache('schedules_all', schedules);
    }
    res.json(schedules);
  } catch (error: any) {
    console.error('Get schedules error:', error.message);
    // Graceful fallback to stale cache or disk cache if temporary connection error
    let fallback = serverCache.getStale ? serverCache.getStale(cacheKey) : serverCache.get(cacheKey);
    if (!fallback) {
      fallback = readDiskCache(cacheKey);
    }
    if (!fallback && isTeacher) {
      const allSchedules: any = readDiskCache('schedules_all');
      if (Array.isArray(allSchedules)) {
        fallback = allSchedules.filter((s: any) =>
          (s.teacher?._id || s.teacher) === req.user._id ||
          (s.replacementTeacher?._id || s.replacementTeacher) === req.user._id
        );
      }
    }

    if (fallback) {
      console.warn('Returning cached fallback schedules due to error:', error.message);
      res.json(fallback);
      return;
    }
    res.status(500).json({ message: 'Server error: unable to load schedules. Please try again shortly.' });
  }
};

// @desc    Create a schedule
// @route   POST /schedules
// @access  Private/Admin
export const createSchedule = async (req: any, res: Response): Promise<void> => {
  try {
    const { teacher, batch, date, startTime, endTime, status, replacementTeacher, meetingLink, subject, notes, isExtraClass, extraClassReason, nextExtraClassDate, nextExtraClassStartTime, nextExtraClassEndTime } = req.body;

    let targetTeacherId = teacher;
    if (req.user && req.user.role === 'Teacher') {
      const teacherProfile = await Teacher.findOne({ user: req.user._id });
      if (!teacherProfile) {
        res.status(403).json({ message: 'Teacher profile not found' });
        return;
      }
      targetTeacherId = teacherProfile._id;
    }

    if (!targetTeacherId || !batch || !date || !startTime || !endTime) {
      res.status(400).json({ message: 'Please provide teacher, batch, date, startTime and endTime' });
      return;
    }

    const normalizedDate = normalizeDateOnlyToUtc(date) || new Date(date);
    const activeTeacherId = (replacementTeacher || targetTeacherId)?._id?.toString() || (replacementTeacher || targetTeacherId)?.toString();

    // Check for interval conflict across both regular schedules and demo sessions using binary search sweep
    const conflictResult = await checkTeacherConflict({
      teacherId: activeTeacherId,
      date: normalizedDate,
      startTime,
      endTime,
    });

    const isConflict = conflictResult.hasConflict;

    const kolkata = getKolkataNow();
    const sDateStr = formatDateToYYYYMMDD(normalizedDate);
    let scheduleStatus = status || 'Scheduled';
    // Any class whose date is strictly after today must never be marked Completed
    if (sDateStr > kolkata.todayStr && scheduleStatus === 'Completed') {
      scheduleStatus = 'Scheduled';
    }

    if (scheduleStatus === 'Completed') {
      if (!subject || (typeof subject === 'string' && !subject.trim())) {
        res.status(400).json({ message: 'Subject / Topic Covered is required to mark this class as Completed.' });
        return;
      }
      if (!notes || (typeof notes === 'string' && !notes.trim())) {
        res.status(400).json({ message: 'Class Notes / Remarks are required to mark this class as Completed.' });
        return;
      }
    }

    const batchId = batch?._id ? batch._id : batch;
    const resolvedAttendance = await resolveScheduleAttendance({
      status: scheduleStatus,
      batchId,
      date: normalizedDate,
      inputAttendance: req.body.attendance,
    });

    const schedule = await Schedule.create({
      teacher: targetTeacherId,
      batch,
      date: normalizedDate,
      startTime,
      endTime,
      status: scheduleStatus,
      replacementTeacher,
      conflict: isConflict,
      meetingLink: meetingLink || '',
      subject: subject || '',
      notes: notes || '',
      attendance: resolvedAttendance,
      cancellationReason: req.body.cancellationReason || '',
      isExtraClass: Boolean(isExtraClass),
      extraClassReason: extraClassReason || '',
      nextExtraClassDate: nextExtraClassDate || '',
      nextExtraClassStartTime: nextExtraClassStartTime || '',
      nextExtraClassEndTime: nextExtraClassEndTime || '',
    });


    if (Boolean(isExtraClass) && nextExtraClassDate) {
      try {
        const nextDateUtc = normalizeDateOnlyToUtc(nextExtraClassDate);
        if (nextDateUtc) {
          const existingNext = await Schedule.findOne({
            teacher: targetTeacherId,
            batch,
            date: nextDateUtc,
            isExtraClass: true,
          });
          if (!existingNext) {
            const nextStart = nextExtraClassStartTime || startTime || '09:00';
            const nextEnd = nextExtraClassEndTime || endTime || '10:00';
            await Schedule.create({
              teacher: targetTeacherId,
              batch,
              date: nextDateUtc,
              startTime: nextStart,
              endTime: nextEnd,
              status: 'Scheduled',
              subject: subject ? `${subject} (Extra Class)` : 'Extra Class',
              notes: `Follow-up extra class scheduled after extra session on ${formatDateToYYYYMMDD(normalizedDate)}`,
              isExtraClass: true,
              extraClassReason: extraClassReason || 'Follow-up extra session',
              attendance: [],
            });
          }
        }
      } catch (nextErr: any) {
        console.error('[createSchedule] Error auto-scheduling next extra class:', nextErr.message);
      }
    }

    const populated = await schedule.populate([
      { path: 'teacher', select: 'name email' },
      { path: 'batch', select: 'name subject' },
    ]);

    serverCache.clearPattern('timings_');
    serverCache.clearPattern('stats_');
    serverCache.clearPattern('batches_');
    serverCache.clearPattern('schedules_');
    deleteDiskCache('schedules_all');

    res.status(201).json(populated);
  } catch (error: any) {
    console.error('Create schedule error:', error.message);
    res.status(500).json({ message: 'Server error', detail: error.message });
  }
};

// @desc    Update a schedule
// @route   PUT /schedules/:id
// @access  Private
export const updateSchedule = async (req: any, res: Response): Promise<void> => {
  try {
    const schedule = await Schedule.findById(req.params.id as string);

    if (schedule) {
      const isAdmin = req.user.role === 'Admin' || req.user.role === 'Super Admin' || req.user.role === 'Sub Admin';
      let isAssignedTeacher = false;

      const teacherProfile = await Teacher.findOne({ user: req.user._id });
      if (teacherProfile) {
        const schedTeacherId = (schedule.teacher?._id || schedule.teacher)?.toString();
        const schedReplId = schedule.replacementTeacher ? (schedule.replacementTeacher?._id || schedule.replacementTeacher)?.toString() : null;
        if (schedTeacherId === teacherProfile._id.toString() || (schedReplId && schedReplId === teacherProfile._id.toString())) {
          isAssignedTeacher = true;
        }
      }

      if (!isAdmin && !isAssignedTeacher) {
        res.status(403).json({ message: 'Not authorized to update this schedule' });
        return;
      }

      const previousStatus = schedule.status;

      const kolkata = getKolkataNow();
      const targetDate = req.body.date ? (normalizeDateOnlyToUtc(req.body.date) || schedule.date) : schedule.date;
      const targetDateStr = formatDateToYYYYMMDD(targetDate);

      // Requirement: classes after today CANNOT be marked as Completed. They must remain Scheduled.
      if (req.body.status === 'Completed' && targetDateStr > kolkata.todayStr) {
        res.status(400).json({
          message: 'Classes scheduled after today cannot be marked as Completed. Only classes for today or previous days can be completed.'
        });
        return;
      }

      // Requirement: Subject / Topic Covered and Class Notes / Remarks are required when marking a class as Completed
      if (req.body.status === 'Completed') {
        const proposedSubject = req.body.subject !== undefined ? req.body.subject : (schedule as any).subject;
        const proposedNotes = req.body.notes !== undefined ? req.body.notes : schedule.notes;
        const isChangingToCompleted = previousStatus !== 'Completed';
        const isExplicitlyUpdating = req.body.subject !== undefined || req.body.notes !== undefined;
        if (isChangingToCompleted || isExplicitlyUpdating) {
          if (!proposedSubject || (typeof proposedSubject === 'string' && !proposedSubject.trim())) {
            res.status(400).json({
              message: 'Subject / Topic Covered is required to mark this class as Completed.'
            });
            return;
          }
          if (!proposedNotes || (typeof proposedNotes === 'string' && !proposedNotes.trim())) {
            res.status(400).json({
              message: 'Class Notes / Remarks are required to mark this class as Completed.'
            });
            return;
          }
        }
      }

      const prevStartTime = schedule.startTime;
      const prevEndTime = schedule.endTime;

      if (isAdmin) {
        schedule.teacher = req.body.teacher || schedule.teacher;
        schedule.batch = req.body.batch || schedule.batch;
        schedule.date = req.body.date ? (normalizeDateOnlyToUtc(req.body.date) || schedule.date) : schedule.date;
        schedule.startTime = req.body.startTime || schedule.startTime;
        schedule.endTime = req.body.endTime || schedule.endTime;
        if (req.body.status !== undefined) schedule.status = req.body.status;
        schedule.replacementTeacher = req.body.replacementTeacher || schedule.replacementTeacher;
        if (req.body.meetingLink !== undefined) schedule.meetingLink = req.body.meetingLink;
        if (req.body.subject !== undefined) (schedule as any).subject = req.body.subject;
        if (req.body.notes !== undefined) schedule.notes = req.body.notes;
        if (req.body.cancellationReason !== undefined) {
          (schedule as any).cancellationReason = req.body.cancellationReason;
        }
        if (req.body.rescheduleDate !== undefined) (schedule as any).rescheduleDate = req.body.rescheduleDate;
        if (req.body.rescheduleStartTime !== undefined) (schedule as any).rescheduleStartTime = req.body.rescheduleStartTime;
        if (req.body.rescheduleEndTime !== undefined) (schedule as any).rescheduleEndTime = req.body.rescheduleEndTime;
        if (req.body.isExtraClass !== undefined) (schedule as any).isExtraClass = Boolean(req.body.isExtraClass);
        if (req.body.extraClassReason !== undefined) (schedule as any).extraClassReason = req.body.extraClassReason;
        if (req.body.nextExtraClassStartTime !== undefined) (schedule as any).nextExtraClassStartTime = req.body.nextExtraClassStartTime;
        if (req.body.nextExtraClassEndTime !== undefined) (schedule as any).nextExtraClassEndTime = req.body.nextExtraClassEndTime;
        if (req.body.nextExtraClassDate !== undefined) (schedule as any).nextExtraClassDate = req.body.nextExtraClassDate;

        // Synchronize batch timing & upcoming sessions ONLY when class timing actually changed
        const timeChanged = (req.body.startTime && req.body.startTime !== prevStartTime) || (req.body.endTime && req.body.endTime !== prevEndTime);
        const shouldSyncBatchTiming = Boolean(schedule.batch) && timeChanged && req.body.syncBatchTiming !== false;

        if (shouldSyncBatchTiming) {
          try {
            const batchId = schedule.batch?._id ? schedule.batch._id : schedule.batch;
            const batch = await Batch.findById(batchId.toString());
            if (batch) {
              const newStart = schedule.startTime;
              const newEnd = schedule.endTime || computeEndTime(newStart, 60);

              // Maintain single source of truth for batch timings
              const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
              const schedDate = new Date(schedule.date);
              const dayName = dayNames[schedDate.getUTCDay()];

              if (batch.timeMode === 'different' && batch.dayTimings && typeof batch.dayTimings === 'object') {
                batch.dayTimings[dayName] = { startTime: newStart, endTime: newEnd };
              }
              batch.timing = { startTime: newStart, endTime: newEnd };
              await batch.save();

              // Synchronize all upcoming scheduled sessions for this batch
              const allBatchScheds = await Schedule.find({ batch: batch._id, status: 'Scheduled' });
              for (const bs of allBatchScheds) {
                if (bs._id.toString() === schedule._id.toString()) continue;
                const bsDateStr = normalizeDateOnlyToUtc(bs.date)?.toISOString().split('T')[0];
                // Requirement 6: Do not change past attendance records or completed class history
                if (!bsDateStr || bsDateStr < kolkata.todayStr) continue;
                if (Array.isArray(bs.attendance) && bs.attendance.some((a: any) => Boolean(a.isPresent))) continue;

                const slotTiming = getSlotTimingForDay(batch, bs.date);
                bs.startTime = slotTiming.startTime;
                bs.endTime = slotTiming.endTime;
                await bs.save();
              }
              console.log(`⏱️ Synced schedule time change (${newStart}) to batch "${batch.name}" and upcoming sessions.`);
            }
          } catch (bSyncErr) {
            console.warn('[updateSchedule] Error syncing batch timing:', bSyncErr);
          }
        }
      } else {
        // Teacher edits: allowed to change status, subject, completed class note (notes), meetingLink, attendance, cancellationReason, isExtraClass, timings
        if (req.body.startTime !== undefined) schedule.startTime = req.body.startTime;
        if (req.body.endTime !== undefined) schedule.endTime = req.body.endTime;
        if (req.body.status !== undefined) schedule.status = req.body.status;
        if (req.body.subject !== undefined) (schedule as any).subject = req.body.subject;
        if (req.body.notes !== undefined) schedule.notes = req.body.notes;
        if (req.body.meetingLink !== undefined) schedule.meetingLink = req.body.meetingLink;
        if (req.body.cancellationReason !== undefined) {
          (schedule as any).cancellationReason = req.body.cancellationReason;
        }
        if (req.body.rescheduleDate !== undefined) (schedule as any).rescheduleDate = req.body.rescheduleDate;
        if (req.body.rescheduleStartTime !== undefined) (schedule as any).rescheduleStartTime = req.body.rescheduleStartTime;
        if (req.body.rescheduleEndTime !== undefined) (schedule as any).rescheduleEndTime = req.body.rescheduleEndTime;
        if (req.body.isExtraClass !== undefined) (schedule as any).isExtraClass = Boolean(req.body.isExtraClass);
        if (req.body.extraClassReason !== undefined) (schedule as any).extraClassReason = req.body.extraClassReason;
        if (req.body.nextExtraClassStartTime !== undefined) (schedule as any).nextExtraClassStartTime = req.body.nextExtraClassStartTime;
        if (req.body.nextExtraClassEndTime !== undefined) (schedule as any).nextExtraClassEndTime = req.body.nextExtraClassEndTime;
        if (req.body.nextExtraClassDate !== undefined) (schedule as any).nextExtraClassDate = req.body.nextExtraClassDate;
      }

      // Final safeguard: any schedule strictly after today must be Scheduled
      if (targetDateStr > kolkata.todayStr && schedule.status === 'Completed') {
        schedule.status = 'Scheduled';
      }

      // Record completedBy and completedByName when marking a class as Completed
      if (schedule.status === 'Completed') {
        if (!schedule.completedBy) {
          if (!isAdmin) {
            const currentTeacher = await Teacher.findOne({ user: req.user._id }).populate('user', 'name');
            if (currentTeacher) {
              schedule.completedBy = currentTeacher._id;
              schedule.completedByName = currentTeacher.name || (currentTeacher as any).user?.name || req.user.name || 'Teacher';
            } else {
              schedule.completedBy = schedule.replacementTeacher || schedule.teacher;
            }
          } else {
            schedule.completedBy = req.body.completedBy || schedule.replacementTeacher || schedule.teacher;
          }
        }
        if (!schedule.completedByName && schedule.completedBy) {
          try {
            const cTeacherId = schedule.completedBy._id ? schedule.completedBy._id : schedule.completedBy;
            const cTeacher = await Teacher.findById(cTeacherId).populate('user', 'name');
            schedule.completedByName = cTeacher?.name || cTeacher?.user?.name || 'Teacher';
          } catch { }
        }
        (schedule as any).completedAt = (schedule as any).completedAt || new Date().toISOString();
      }

      // Automatically resolve attendance based on date:
      // - Completed -> student(s) automatically marked present
      // - Cancelled -> student(s) automatically marked absent
      // - Scheduled -> student attendance marked by teacher or preserved
      // - Rescheduled -> no mark anything (empty attendance)
      const batchId = schedule.batch?._id ? schedule.batch._id : schedule.batch;
      const statusChanged = req.body.status !== undefined && req.body.status !== previousStatus;
      schedule.attendance = await resolveScheduleAttendance({
        status: schedule.status,
        batchId,
        date: schedule.date,
        existingAttendance: schedule.attendance,
        inputAttendance: req.body.attendance,
        preserveCustomIfCompleted: req.body.attendance !== undefined ? true : !statusChanged,
      });


      // Automatically recalculate conflict status dynamically
      if (schedule.status === 'Cancelled') {
        schedule.conflict = false;
      } else {
        const activeTeacherId = (schedule.replacementTeacher?._id || schedule.replacementTeacher || schedule.teacher?._id || schedule.teacher)?.toString();
        if (activeTeacherId && schedule.date && schedule.startTime && schedule.endTime) {
          const scheduleDate = schedule.date instanceof Date ? schedule.date : new Date(schedule.date);
          const conflictRes = await checkTeacherConflict({
            teacherId: activeTeacherId,
            date: scheduleDate,
            startTime: schedule.startTime,
            endTime: schedule.endTime,
            excludeScheduleId: schedule._id.toString(),
          });
          schedule.conflict = conflictRes.hasConflict;
        } else if (req.body.conflict !== undefined) {
          schedule.conflict = req.body.conflict;
        }
      }

      const updatedSchedule = await schedule.save();

      // If marked as Extra Class and nextExtraClassDate is specified, schedule the next extra class if not already scheduled
      if (Boolean((schedule as any).isExtraClass) && (schedule as any).nextExtraClassDate) {
        try {
          const nextDateUtc = normalizeDateOnlyToUtc((schedule as any).nextExtraClassDate);
          if (nextDateUtc) {
            const batchId = schedule.batch?._id || schedule.batch;
            const teacherId = schedule.teacher?._id || schedule.teacher;
            const existingNext = await Schedule.findOne({
              batch: batchId,
              teacher: teacherId,
              date: nextDateUtc,
              isExtraClass: true,
            });
            if (!existingNext) {
              const nextStart = req.body.nextExtraClassStartTime || (schedule as any).nextExtraClassStartTime || schedule.startTime || '09:00';
              const nextEnd = req.body.nextExtraClassEndTime || (schedule as any).nextExtraClassEndTime || schedule.endTime || '10:00';
              await Schedule.create({
                teacher: teacherId,
                batch: batchId,
                date: nextDateUtc,
                startTime: nextStart,
                endTime: nextEnd,
                status: 'Scheduled',
                subject: schedule.subject ? `${schedule.subject} (Extra Class)` : 'Extra Class',
                notes: `Follow-up extra class scheduled after extra session on ${formatDateToYYYYMMDD(new Date(schedule.date))}`,
                isExtraClass: true,
                extraClassReason: (schedule as any).extraClassReason || 'Follow-up extra session',
                attendance: [],
              });
            }
          }
        } catch (nextErr: any) {
          console.error('[updateSchedule] Error auto-scheduling next extra class:', nextErr.message);
        }
      }

      // Sync batch status if all classes are completed
      if (updatedSchedule.batch) {
        try {
          const batchId = updatedSchedule.batch?._id ? updatedSchedule.batch._id : updatedSchedule.batch;
          const batch = await Batch.findById(batchId.toString());
          if (batch) {
            const allBatchSchedules = await Schedule.find({ batch: batch._id });
            const allCompleted = allBatchSchedules.length > 0 &&
              allBatchSchedules.every((s: any) => s.status === 'Completed');

            if (allCompleted && batch.status !== 'Completed') {
              batch.status = 'Completed';
              await batch.save();
            }
          }
        } catch (err: any) {
          console.error('[updateSchedule] Error syncing batch status:', err.message);
        }
      }

      serverCache.clearPattern('timings_');
      serverCache.clearPattern('stats_');
      serverCache.clearPattern('batches_');
      serverCache.clearPattern('schedules_');
      deleteDiskCache('schedules_all');

      res.json(updatedSchedule);
    } else {
      res.status(404).json({ message: 'Schedule not found' });
    }
  } catch (error: any) {
    console.error('Update schedule error:', error.message);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// @desc    Delete a schedule
// @route   DELETE /schedules/:id
// @access  Private/Admin
export const deleteSchedule = async (req: any, res: Response): Promise<void> => {
  try {
    const schedule = await Schedule.findById(req.params.id as string);

    if (schedule) {
      await RecycleBin.addToBin({
        entityType: 'schedule',
        entityId: schedule._id,
        name: `Schedule (${schedule.date || 'No Date'} ${schedule.startTime || ''}-${schedule.endTime || ''})`,
        secondaryInfo: `Date: ${schedule.date || ''} • Time: ${schedule.startTime || ''}-${schedule.endTime || ''}`,
        itemData: schedule,
        deletedBy: req.user,
      });

      await Schedule.deleteOne({ _id: schedule._id });
      serverCache.clearPattern('timings_');
      serverCache.clearPattern('stats_');
      serverCache.clearPattern('batches_');
      serverCache.clearPattern('schedules_');
      deleteDiskCache('schedules_all');
      res.json({ message: 'Schedule moved to Recycle Bin' });
    } else {
      res.status(404).json({ message: 'Schedule not found' });
    }
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Get schedules by student ID
// @route   GET /schedules/student/:studentId
// @access  Private
export const getSchedulesByStudent = async (req: Request, res: Response): Promise<void> => {
  try {
    const studentId = req.params.studentId as string;
    const student = await Student.findById(studentId);
    if (!student) {
      res.json([]);
      return;
    }

    const batchIdSet = new Set<string>();
    const addBatchId = (val: any) => {
      const id = typeof val === 'object' ? (val?._id || val)?.toString() : val?.toString();
      if (id) batchIdSet.add(id);
    };

    addBatchId(student.batch);
    if (student.pastBatches && Array.isArray(student.pastBatches)) {
      student.pastBatches.forEach((pb: any) => addBatchId(pb.batch));
    }
    if (student.restartHistory && Array.isArray(student.restartHistory)) {
      student.restartHistory.forEach((rh: any) => {
        addBatchId(rh.previousBatchId);
        addBatchId(rh.newBatchId);
      });
    }

    // Include restartedFromBatch if the student's current batch continued from another batch
    const primaryBatchId = typeof student.batch === 'object' ? student.batch?._id?.toString() : student.batch?.toString();
    if (primaryBatchId) {
      const currentBatchDoc: any = await Batch.findById(primaryBatchId).select('restartedFromBatch');
      if (currentBatchDoc?.restartedFromBatch) {
        addBatchId(currentBatchDoc.restartedFromBatch);
      }
    }

    const batchIds = Array.from(batchIdSet);

    let matchingSchedules: any[] = [];
    if (batchIds.length > 0) {
      const foundSchedules = await Schedule.find({ batch: { $in: batchIds } })
        .sort({ date: 1 })
        .populate('teacher', 'name email')
        .populate('completedBy', 'name email')
        .populate('replacementTeacher', 'name email')
        .populate('batch', 'name subject timing days meetingLink');

      const schedMap = new Map<string, any>();
      for (const s of foundSchedules) {
        const sId = s._id?.toString();
        if (!sId || schedMap.has(sId)) continue;

        // Fallback for completed classes where completedBy was not explicitly stored
        if (s.status === 'Completed') {
          if (!s.completedBy) {
            s.completedBy = s.replacementTeacher || s.teacher;
          }
          if (!s.completedByName) {
            s.completedByName = s.completedBy?.name || s.replacementTeacher?.name || s.teacher?.name || 'Teacher';
          }
        }
        schedMap.set(sId, s);
      }

      // Return chronologically sorted (Class 1, Class 2, ...)
      matchingSchedules = Array.from(schedMap.values()).sort((a: any, b: any) => {
        const tA = a.date ? new Date(a.date).getTime() : 0;
        const tB = b.date ? new Date(b.date).getTime() : 0;
        return tA - tB;
      });
    }

    res.json(matchingSchedules);
  } catch (error) {
    console.error('Error fetching student schedules:', error);
    res.status(500).json({ message: 'Server error' });
  }
};
