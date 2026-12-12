import Student from '../models/Student';
import Batch from '../models/Batch';
import { serverCache } from './cache';

/**
 * Fetch all student IDs enrolled in the given batch.
 */
async function getBatchStudentIds(batchId: any): Promise<string[]> {
  if (!batchId) return [];
  const bId = typeof batchId === 'object' ? (batchId._id ? batchId._id.toString() : batchId.toString()) : batchId.toString();
  if (!bId) return [];

  const cacheKey = `batch_student_ids_${bId}`;
  const cached = serverCache.get(cacheKey);
  if (Array.isArray(cached)) {
    return cached;
  }

  const ids = new Set<string>();

  try {
    const students = await Student.find({ batch: bId });
    if (Array.isArray(students)) {
      students.forEach((s: any) => {
        if (s && s._id) ids.add(s._id.toString());
      });
    }
  } catch (err: any) {
    console.error('Error fetching students by batch in getBatchStudentIds:', err.message);
  }

  try {
    const batchDoc = await Batch.findById(bId);
    if (batchDoc && Array.isArray(batchDoc.students)) {
      batchDoc.students.forEach((st: any) => {
        const id = st?._id ? st._id.toString() : (typeof st === 'string' ? st : '');
        if (id) ids.add(id);
      });
    }
  } catch (err: any) {
    console.error('Error fetching batch students in getBatchStudentIds:', err.message);
  }

  const result = Array.from(ids);
  serverCache.set(cacheKey, result, 30_000);
  return result;
}

/**
 * Automatically resolve attendance according to requirements:
 * 1. Completed class: automatically mark student(s) present (isPresent: true).
 *    Preserves custom teacher overrides if explicitly passed.
 * 2. Cancelled class: automatically mark student(s) absent (isPresent: false).
 * 3. Scheduled class: empty array [] until marked Completed.
 * 4. Rescheduled class: empty array [] (attendance moves to new date).
 */
export async function resolveScheduleAttendance(params: {
  status: string;
  batchId: any;
  date?: string | Date;
  existingAttendance?: any[];
  inputAttendance?: any[];
  preserveCustomIfCompleted?: boolean;
}): Promise<any[]> {
  const { status, batchId, date, existingAttendance, inputAttendance, preserveCustomIfCompleted } = params;

  if (status === 'Rescheduled') {
    return [];
  }

  const dateStr = date
    ? (typeof date === 'string'
        ? date.split('T')[0]
        : (date instanceof Date ? date.toISOString().split('T')[0] : ''))
    : undefined;

  const batchStudentIds = await getBatchStudentIds(batchId);
  const studentIdSet = new Set<string>(batchStudentIds);

  if (Array.isArray(inputAttendance)) {
    inputAttendance.forEach((a: any) => {
      const sId = a.studentId?._id ? a.studentId._id.toString() : (a.studentId ? a.studentId.toString() : '');
      if (sId) studentIdSet.add(sId);
    });
  }
  if (Array.isArray(existingAttendance)) {
    existingAttendance.forEach((a: any) => {
      const sId = a.studentId?._id ? a.studentId._id.toString() : (a.studentId ? a.studentId.toString() : '');
      if (sId) studentIdSet.add(sId);
    });
  }

  const studentIds = Array.from(studentIdSet);
  if (studentIds.length === 0) {
    return [];
  }

  const createRecord = (studentId: string, isPresent: boolean, notes?: string) => {
    const record: any = { studentId, isPresent };
    if (dateStr) record.date = dateStr;
    if (notes) record.notes = notes;
    return record;
  };

  if (status === 'Cancelled') {
    return studentIds.map(studentId => createRecord(studentId, false));
  }

  if (status === 'Completed') {
    const sourceList = (Array.isArray(inputAttendance) && inputAttendance.length > 0)
      ? inputAttendance
      : (preserveCustomIfCompleted && Array.isArray(existingAttendance) && existingAttendance.length > 0 ? existingAttendance : null);

    if (sourceList && sourceList.length > 0) {
      const statusMap = new Map<string, { isPresent: boolean; notes?: string }>();
      sourceList.forEach((a: any) => {
        const sId = a.studentId?._id ? a.studentId._id.toString() : (a.studentId ? a.studentId.toString() : '');
        if (sId) {
          statusMap.set(sId, { isPresent: !!a.isPresent, notes: a.notes });
        }
      });
      return studentIds.map(studentId => {
        if (statusMap.has(studentId)) {
          const custom = statusMap.get(studentId)!;
          return createRecord(studentId, custom.isPresent, custom.notes);
        }
        return createRecord(studentId, true);
      });
    }

    return studentIds.map(studentId => createRecord(studentId, true));
  }

  return [];
}
