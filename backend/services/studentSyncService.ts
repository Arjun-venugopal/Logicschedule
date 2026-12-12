import Student from '../models/Student';
import Batch from '../models/Batch';
import Schedule from '../models/Schedule';
import { serverCache, deleteDiskCache } from '../utils/cache';
import { escapeRegex, normalizeDateOnlyToUtc } from '../utils/dateTime';
import {
  generateSchedulesForBatch,
  generateRestartedSchedulesForBatch,
} from './batchScheduleService';

const CHUNK_SIZE = 10;

export async function syncStudentBatchSchedules(
  studentId: string,
  newBatchId?: string,
  oldBatchId?: string
): Promise<void> {
  // 1. If moved from an old batch, remove student from Scheduled classes of that old batch (batched)
  if (oldBatchId && oldBatchId !== newBatchId) {
    try {
      const oldFutureSchedules = await Schedule.find({
        batch: oldBatchId,
        status: 'Scheduled',
      });
      const dirtyOld: any[] = [];
      for (const os of oldFutureSchedules) {
        if (Array.isArray(os.attendance)) {
          const filtered = os.attendance.filter(
            (a: any) => (a.studentId?._id || a.studentId || '').toString() !== studentId
          );
          if (filtered.length !== os.attendance.length) {
            os.attendance = filtered;
            dirtyOld.push(os);
          }
        }
      }
      for (let i = 0; i < dirtyOld.length; i += CHUNK_SIZE) {
        await Promise.all(dirtyOld.slice(i, i + CHUNK_SIZE).map((s: any) => s.save()));
      }
    } catch (err: any) {
      console.warn('Failed to remove student from old batch future schedules:', err?.message);
    }
  }

  // 2. If assigned to a new batch, ensure student and batch schedules are synchronized
  if (newBatchId) {
    try {
      const [batchDoc, studentDoc] = await Promise.all([
        Batch.findById(newBatchId),
        Student.findById(studentId),
      ]);

      if (batchDoc) {
        if (
          ['Paused', 'Dropped', 'Cancelled', 'Archived'].includes(batchDoc.status) ||
          studentDoc?.status === 'Paused' ||
          studentDoc?.status === 'Dropped'
        ) {
          return;
        }

        const batchTeacherId = batchDoc.assignedTeacher?._id
          ? batchDoc.assignedTeacher._id.toString()
          : (batchDoc.assignedTeacher ? batchDoc.assignedTeacher.toString() : '');

        if (studentDoc && batchTeacherId) {
          const currentTutorId = studentDoc.assignedTutor?._id
            ? studentDoc.assignedTutor._id.toString()
            : (studentDoc.assignedTutor ? studentDoc.assignedTutor.toString() : '');
          if (currentTutorId !== batchTeacherId) {
            studentDoc.assignedTutor = batchTeacherId;
            await studentDoc.save();
          }
        }

        const existingSchedules = await Schedule.find({ batch: batchDoc._id });
        const activeExistingSchedules = existingSchedules.filter((s: any) => !s.isArchived && s.status !== 'Archived' && s.status !== 'Paused');
        const scheduledClasses = activeExistingSchedules.filter((s: any) => s.status === 'Scheduled');

        const hasTiming =
          (batchDoc.timing?.startTime && batchDoc.timing?.endTime) ||
          (batchDoc.dayTimings && typeof batchDoc.dayTimings === 'object' && Object.keys(batchDoc.dayTimings).length > 0) ||
          batchDoc.timing?.startTime;

        const targetSessions = (studentDoc?.classesNeeded && Number(studentDoc.classesNeeded) > 0)
          ? Number(studentDoc.classesNeeded)
          : (batchDoc.numberOfSessions && Number(batchDoc.numberOfSessions) > 0 ? Number(batchDoc.numberOfSessions) : 0);

        const isRestartedBatch = Boolean(
          batchDoc.isRestarted || batchDoc.restartedFromBatch || batchDoc.lastRestartDate
        );

        if (scheduledClasses.length === 0 && batchDoc.startDate && batchDoc.days?.length && hasTiming) {
          if (isRestartedBatch) {
            const totalS = targetSessions > 0 ? targetSessions : 15;
            const completedS = Math.max(
              Number(batchDoc.preCompletedClasses) || 0,
              existingSchedules.filter((s: any) => s.status === 'Completed').length
            );
            await generateRestartedSchedulesForBatch({
              batch: batchDoc,
              restartDateUtc: normalizeDateOnlyToUtc(batchDoc.lastRestartDate || batchDoc.startDate) || new Date(),
              completedCount: completedS,
              totalSessions: totalS,
              studentId,
            });
          } else {
            await generateSchedulesForBatch(batchDoc, batchDoc.preCompletedClasses || 0, studentId, targetSessions);
          }
        } else {
          // Batch update attendance/teacher on existing Scheduled classes
          const dirtyNew: any[] = [];
          for (const sched of scheduledClasses) {
            let modified = false;
            const att = Array.isArray(sched.attendance) ? [...sched.attendance] : [];
            const exists = att.some(
              (a: any) => (a.studentId?._id || a.studentId || '').toString() === studentId
            );
            if (!exists) {
              att.push({ studentId, isPresent: false, date: sched.date });
              sched.attendance = att;
              modified = true;
            }

            if (batchTeacherId) {
              const schedTeacherId = sched.teacher?._id
                ? sched.teacher._id.toString()
                : (sched.teacher ? sched.teacher.toString() : '');
              if (schedTeacherId !== batchTeacherId) {
                sched.teacher = batchTeacherId;
                modified = true;
              }
            }

            if (modified) {
              dirtyNew.push(sched);
            }
          }
          for (let i = 0; i < dirtyNew.length; i += CHUNK_SIZE) {
            await Promise.all(dirtyNew.slice(i, i + CHUNK_SIZE).map((s: any) => s.save()));
          }

          const existingCompletedCount = existingSchedules.filter((s: any) => s.status === 'Completed').length;
          const totalExisting = existingCompletedCount + scheduledClasses.length;
          if (targetSessions > 0 && totalExisting < targetSessions && batchDoc.startDate && batchDoc.days?.length && hasTiming) {
            if (isRestartedBatch) {
              const completedS = Math.max(
                Number(batchDoc.preCompletedClasses) || 0,
                existingCompletedCount
              );
              await generateRestartedSchedulesForBatch({
                batch: batchDoc,
                restartDateUtc: normalizeDateOnlyToUtc(batchDoc.lastRestartDate || batchDoc.startDate) || new Date(),
                completedCount: completedS,
                totalSessions: targetSessions,
                studentId,
              });
            } else {
              await generateSchedulesForBatch(batchDoc, batchDoc.preCompletedClasses || 0, studentId, targetSessions);
            }
          }
        }
      }
    } catch (err: any) {
      console.warn('Failed to sync student to new batch schedules:', err?.message);
    }
  }

  serverCache.clearPattern('schedules_');
  serverCache.clearPattern('students_');
  serverCache.clearPattern('batches_');
  serverCache.clearPattern('stats_');
  serverCache.delete('teachers_all');
  deleteDiskCache('schedules_all');
}

export async function findExistingStudent(studentName: string, studentEmail?: string, phoneNumber?: string) {
  const cleanEmail = studentEmail ? String(studentEmail).trim().toLowerCase() : '';
  const cleanPhone = phoneNumber ? String(phoneNumber).replace(/\D/g, '') : '';
  const cleanName = studentName ? String(studentName).trim() : '';

  if (cleanEmail) {
    const byEmail = await Student.findOne({ email: cleanEmail });
    if (byEmail) return byEmail;
  }

  if (cleanPhone && cleanPhone.length >= 8) {
    const allStudents = await Student.find({}).select('_id name mobileNumber email batch pastBatches');
    const last10 = cleanPhone.slice(-10);
    const byPhone = allStudents.find((s: any) => {
      const p = String(s.mobileNumber || '').replace(/\D/g, '');
      return p.length >= 8 && p.slice(-10) === last10;
    });
    if (byPhone) return Student.findById(byPhone._id);
  }

  if (cleanName) {
    const escaped = escapeRegex(cleanName);
    const byName = await Student.findOne({
      name: { $regex: `^\\s*${escaped}\\s*$`, $options: 'i' }
    });
    if (byName) return byName;
  }

  return null;
}
