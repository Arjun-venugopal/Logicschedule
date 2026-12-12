import crypto from 'crypto';
import { getSupabase } from '../config/supabase';
import { serverCache } from '../utils/cache';
import Student from './Student';
import Teacher from './Teacher';
import Batch from './Batch';
import Schedule from './Schedule';
import DemoSession from './DemoSession';
import DemoSlot from './DemoSlot';
import DemoReport from './DemoReport';
import Payment from './Payment';
import User from './User';
import { syncDemoReminderNotifications } from '../utils/pushService';

export type BinEntityType =
  | 'student'
  | 'teacher'
  | 'batch'
  | 'schedule'
  | 'demoSession'
  | 'demoSlot'
  | 'demoReport'
  | 'payment'
  | 'subAdmin'
  | 'salesPerson'
  | 'user';

export interface IBinItem {
  _id: string;
  entityType: BinEntityType;
  entityId: string;
  name: string;
  email?: string;
  secondaryInfo?: string;
  itemData: any;
  associatedData?: {
    user?: any;
    schedules?: any[];
    [key: string]: any;
  };
  deletedAt: string;
  deletedBy?: {
    _id?: string;
    name?: string;
    email?: string;
    role?: string;
  };
  emailStatus?: 'held' | 'released' | 'restored';
  status: 'in_bin' | 'restored';
  restoredAt?: string;
}

const MISSING_TABLE_MESSAGE =
  "Supabase table 'public.recycle_bin' is missing. Run the recycle_bin DDL in backend/supabase_schema.sql in the Supabase SQL Editor.";

function isMissingTableError(err: any): boolean {
  const msg = String(err?.message || '').toLowerCase();
  return (
    err?.code === 'PGRST205' ||
    err?.code === '42P01' ||
    msg.includes('schema cache') ||
    msg.includes('does not exist')
  );
}

function throwRecycleBinError(err: any): never {
  if (isMissingTableError(err)) {
    throw new Error(MISSING_TABLE_MESSAGE);
  }
  throw err;
}

class RecycleBinModel {
  private missingTableWarned = false;

  private _mapRow(row: any): IBinItem {
    const extraData = row?.data && typeof row.data === 'object' ? row.data : {};
    return {
      _id: row._id,
      entityType: row.entityType,
      entityId: row.entityId,
      name: row.name || 'Unnamed Item',
      email: row.email || undefined,
      secondaryInfo: row.secondaryInfo || '',
      itemData: row.itemData || {},
      associatedData: row.associatedData || {},
      deletedAt: row.deletedAt || row.createdAt,
      deletedBy: row.deletedBy && Object.keys(row.deletedBy).length > 0 ? row.deletedBy : undefined,
      emailStatus: row.emailStatus || undefined,
      status: row.status || 'in_bin',
      restoredAt: row.restoredAt || extraData.restoredAt || undefined,
    };
  }

  async addToBin(params: {
    entityType: BinEntityType;
    entityId: string;
    name: string;
    email?: string;
    secondaryInfo?: string;
    itemData: any;
    associatedData?: any;
    deletedBy?: any;
    emailStatus?: 'held' | 'released' | 'restored';
  }): Promise<IBinItem> {
    const cleanItemData = { ...(params.itemData || {}) };
    delete cleanItemData.data;

    const now = new Date().toISOString();
    const email = params.email ? String(params.email).trim().toLowerCase() : undefined;
    const deletedBy = params.deletedBy
      ? {
          _id: params.deletedBy._id || params.deletedBy.id,
          name: params.deletedBy.name,
          email: params.deletedBy.email,
          role: params.deletedBy.role,
        }
      : undefined;
    const emailStatus = email ? params.emailStatus || 'held' : undefined;

    const newItem: IBinItem = {
      _id: crypto.randomUUID(),
      entityType: params.entityType,
      entityId: String(params.entityId),
      name: params.name || 'Unnamed Item',
      email,
      secondaryInfo: params.secondaryInfo || '',
      itemData: cleanItemData,
      associatedData: params.associatedData || {},
      deletedAt: now,
      deletedBy,
      emailStatus,
      status: 'in_bin',
    };

    const { error } = await getSupabase().from('recycle_bin').insert({
      _id: newItem._id,
      entityType: newItem.entityType,
      entityId: newItem.entityId,
      name: newItem.name,
      email: email || null,
      secondaryInfo: newItem.secondaryInfo || '',
      emailStatus: emailStatus || null,
      status: newItem.status,
      deletedAt: newItem.deletedAt,
      deletedBy: deletedBy || {},
      itemData: newItem.itemData,
      associatedData: newItem.associatedData || {},
      createdAt: now,
      updatedAt: now,
      data: {},
    });

    if (error) {
      throwRecycleBinError(error);
    }

    return newItem;
  }

  async getAll(options?: {
    entityType?: string;
    search?: string;
    emailOnly?: boolean;
    status?: 'in_bin' | 'restored' | 'all';
  }): Promise<IBinItem[]> {
    const targetStatus = options?.status || 'in_bin';
    const pageSize = 1000;
    const MAX_PAGES = 20;
    const rawRows: any[] = [];

    for (let page = 0; page < MAX_PAGES; page++) {
      let q = getSupabase()
        .from('recycle_bin')
        .select('*')
        .order('deletedAt', { ascending: false });

      if (targetStatus !== 'all') {
        q = q.eq('status', targetStatus);
      }
      if (options?.entityType && options.entityType !== 'all') {
        q = q.eq('entityType', options.entityType);
      }
      if (options?.emailOnly) {
        q = q.not('email', 'is', null);
      }

      const offset = page * pageSize;
      const { data, error } = await q.range(offset, offset + pageSize - 1);
      if (error) {
        throwRecycleBinError(error);
      }
      if (!data || data.length === 0) break;
      rawRows.push(...data);
      if (data.length < pageSize) break;
    }

    let items = rawRows.map((row) => this._mapRow(row));

    if (options?.search && options.search.trim() !== '') {
      const q = options.search.trim().toLowerCase();
      items = items.filter(
        (i) =>
          (i.name && i.name.toLowerCase().includes(q)) ||
          (i.email && i.email.toLowerCase().includes(q)) ||
          (i.secondaryInfo && i.secondaryInfo.toLowerCase().includes(q)) ||
          (i.entityType && i.entityType.toLowerCase().includes(q))
      );
    }

    return items;
  }

  async getById(id: string): Promise<IBinItem | null> {
    const { data, error } = await getSupabase()
      .from('recycle_bin')
      .select('*')
      .eq('_id', id)
      .maybeSingle();

    if (error) {
      throwRecycleBinError(error);
    }
    return data ? this._mapRow(data) : null;
  }

  async getDeletedEmails(): Promise<any[]> {
    const { data, error } = await getSupabase()
      .from('recycle_bin')
      .select('_id, entityId, entityType, name, email, secondaryInfo, deletedAt, deletedBy, emailStatus, status, createdAt')
      .eq('status', 'in_bin')
      .not('email', 'is', null)
      .order('deletedAt', { ascending: false });

    if (error) {
      throwRecycleBinError(error);
    }

    const emailItems = (data || []).map((row) => this._mapRow(row)).filter((i) => Boolean(i.email));

    const targetEmails = Array.from(
      new Set(emailItems.map((i) => (i.email || '').trim().toLowerCase()).filter(Boolean))
    );

    const activeUserByEmail = new Map<string, any>();
    const activeStudentByEmail = new Map<string, any>();

    if (targetEmails.length > 0) {
      try {
        const [{ data: usersRows }, activeStudents] = await Promise.all([
          getSupabase().from('users').select('_id, name, email, role').in('email', targetEmails),
          Student.find({}).select('_id name email'),
        ]);

        for (const u of usersRows || []) {
          if (u.email) activeUserByEmail.set(String(u.email).trim().toLowerCase(), u);
        }
        for (const st of activeStudents || []) {
          if (st.email) activeStudentByEmail.set(String(st.email).trim().toLowerCase(), st);
        }
      } catch {
        // fallback cleanly with empty maps
      }
    }

    return emailItems.map((item) => {
      const emailLower = (item.email || '').trim().toLowerCase();
      let isEmailTakenInActive = false;
      let activeEntityDetail: string | null = null;

      const activeUser = activeUserByEmail.get(emailLower);
      if (activeUser && activeUser._id !== item.entityId) {
        isEmailTakenInActive = true;
        activeEntityDetail = `Active User (${activeUser.name || 'Account'}, Role: ${activeUser.role})`;
      } else {
        const activeStudent = activeStudentByEmail.get(emailLower);
        if (activeStudent && activeStudent._id !== item.entityId) {
          isEmailTakenInActive = true;
          activeEntityDetail = `Active Student (${activeStudent.name || 'Student'})`;
        }
      }

      return {
        binId: item._id,
        entityId: item.entityId,
        entityType: item.entityType,
        name: item.name,
        email: item.email,
        role:
          item.entityType === 'teacher'
            ? 'Teacher'
            : item.entityType === 'student'
            ? 'Student'
            : item.entityType === 'salesPerson'
            ? 'Sales Person'
            : item.entityType === 'subAdmin'
            ? 'Sub Admin'
            : 'User',
        secondaryInfo: item.secondaryInfo,
        deletedAt: item.deletedAt,
        deletedBy: item.deletedBy,
        emailStatus: item.emailStatus || 'held',
        isEmailTakenInActive,
        activeEntityDetail,
        canRestore: !isEmailTakenInActive || item.emailStatus === 'released',
        canRelease: item.emailStatus !== 'released',
      };
    });
  }

  async releaseEmail(binId: string): Promise<{ success: boolean; message: string; email: string }> {
    const item = await this.getById(binId);
    if (!item) {
      throw new Error('Item not found in bin');
    }

    if (!item.email) {
      throw new Error('This item has no associated email address');
    }

    const email = item.email.trim().toLowerCase();

    // If there is an inactive/lingering user record in Supabase with this exact email
    // that belonged to this deleted entity or was left behind, rename it so the email is freed up
    try {
      const lingeringUser = await User.findOne({ email });
      if (lingeringUser) {
        const isMatched =
          lingeringUser._id === item.entityId ||
          (item.associatedData?.user && lingeringUser._id === item.associatedData.user._id) ||
          item.entityType === 'teacher' ||
          item.entityType === 'subAdmin' ||
          item.entityType === 'salesPerson';

        if (isMatched) {
          const releasedEmail = `released_${Date.now()}_${email}`;
          await User.update(lingeringUser._id!, { email: releasedEmail });
        }
      }
    } catch (err: any) {
      console.warn('[RecycleBin] Error freeing lingering user email:', err?.message);
    }

    const { error } = await getSupabase()
      .from('recycle_bin')
      .update({
        emailStatus: 'released',
        updatedAt: new Date().toISOString(),
      })
      .eq('_id', binId);

    if (error) {
      throwRecycleBinError(error);
    }

    return {
      success: true,
      message: `Email "${email}" has been successfully released and is now available for new registrations!`,
      email,
    };
  }

  async restoreItem(
    binId: string,
    options?: { newEmail?: string }
  ): Promise<{ success: boolean; message: string; restoredEntity: any }> {
    const { data: rawRow, error: fetchError } = await getSupabase()
      .from('recycle_bin')
      .select('*')
      .eq('_id', binId)
      .maybeSingle();

    if (fetchError) {
      throwRecycleBinError(fetchError);
    }
    if (!rawRow) {
      throw new Error('Item not found in bin');
    }

    const item = this._mapRow(rawRow);
    if (item.status === 'restored') {
      throw new Error('This item has already been restored');
    }

    let restoredEntity: any = null;
    const targetEmail = options?.newEmail
      ? options.newEmail.trim().toLowerCase()
      : item.email
      ? item.email.trim().toLowerCase()
      : undefined;

    switch (item.entityType) {
      case 'student': {
        const studentPayload = { ...item.itemData };
        if (targetEmail) studentPayload.email = targetEmail;
        delete studentPayload.createdAt;
        delete studentPayload.updatedAt;

        const restored = await Student.create(studentPayload);
        if (restored.batch) {
          try {
            await Batch.findByIdAndUpdate(restored.batch, { $inc: { studentsCount: 1 } });
          } catch {
            // ignore
          }
        }
        serverCache.clearPattern('students_');
        restoredEntity = restored;
        break;
      }

      case 'teacher': {
        let userId = item.associatedData?.user?._id;
        const userEmail = targetEmail || item.associatedData?.user?.email || item.email;

        if (userEmail) {
          const normEmail = userEmail.trim().toLowerCase();
          const existingUser = await User.findOne({ email: normEmail });

          if (existingUser && existingUser._id !== userId) {
            throw new Error(
              `The email "${normEmail}" is currently used by another active account. Please provide a different email or release the existing email first.`
            );
          }

          if (existingUser) {
            await User.update(existingUser._id!, { role: 'Teacher', name: item.name });
            userId = existingUser._id;
          } else {
            const userData = item.associatedData?.user || {};
            const createdUser = await User.create({
              _id: userData._id || crypto.randomUUID(),
              name: item.name,
              email: normEmail,
              password: userData.password || 'Temp@1234',
              role: 'Teacher',
              mustChangePassword: false,
              isVerified: true,
            });
            userId = createdUser._id;
          }
        }

        const teacherPayload = { ...item.itemData, user: userId };
        if (targetEmail) teacherPayload.email = targetEmail;
        delete teacherPayload.createdAt;
        delete teacherPayload.updatedAt;

        const restored = await Teacher.create(teacherPayload);
        serverCache.delete('teachers_all');
        serverCache.clearPattern('timings_');
        serverCache.clearPattern('stats_');
        restoredEntity = restored;
        break;
      }

      case 'batch': {
        const batchPayload = { ...item.itemData };
        delete batchPayload.createdAt;
        delete batchPayload.updatedAt;

        const restored = await Batch.create(batchPayload);

        // Restore any auto-generated schedules tied to this batch in a single batch insert
        if (Array.isArray(item.associatedData?.schedules) && item.associatedData!.schedules.length > 0) {
          const schedulePayloads = item.associatedData!.schedules.map((sched: any) => {
            const schedPayload = { ...sched };
            delete schedPayload.createdAt;
            delete schedPayload.updatedAt;
            schedPayload.batch = restored._id;
            return schedPayload;
          });
          try {
            await Schedule.insertMany(schedulePayloads);
          } catch {
            // ignore duplicate schedule issues
          }
        }

        serverCache.clearPattern('batches_');
        serverCache.clearPattern('schedules_');
        serverCache.clearPattern('stats_');
        restoredEntity = restored;
        break;
      }

      case 'schedule': {
        const schedPayload = { ...item.itemData };
        delete schedPayload.createdAt;
        delete schedPayload.updatedAt;

        const restored = await Schedule.create(schedPayload);
        serverCache.clearPattern('schedules_');
        serverCache.clearPattern('timings_');
        serverCache.clearPattern('stats_');
        restoredEntity = restored;
        break;
      }

      case 'demoSession': {
        const demoPayload = { ...item.itemData };
        delete demoPayload.createdAt;
        delete demoPayload.updatedAt;

        const restored = await DemoSession.create(demoPayload);
        restored.reminderNotifications = await syncDemoReminderNotifications(restored);
        serverCache.clearPattern('demo_sessions_');
        serverCache.clearPattern('stats_');
        restoredEntity = restored;
        break;
      }

      case 'demoSlot': {
        const slotPayload = { ...item.itemData };
        delete slotPayload.createdAt;
        delete slotPayload.updatedAt;

        const restored = await DemoSlot.create(slotPayload);
        serverCache.clearPattern('demo_slots_');
        restoredEntity = restored;
        break;
      }

      case 'demoReport': {
        const reportPayload = { ...item.itemData };
        delete reportPayload.createdAt;
        delete reportPayload.updatedAt;

        const restored = await DemoReport.create(reportPayload);
        restoredEntity = restored;
        break;
      }

      case 'payment': {
        const paymentPayload = { ...item.itemData };
        delete paymentPayload.createdAt;
        delete paymentPayload.updatedAt;

        const restored = await Payment.safeCreate(paymentPayload);
        restoredEntity = restored;
        break;
      }

      case 'subAdmin':
      case 'salesPerson':
      case 'user': {
        if (!targetEmail) {
          throw new Error('A valid email address is required to restore this user account');
        }

        const normEmail = targetEmail.trim().toLowerCase();
        const existing = await User.findOne({ email: normEmail });
        if (existing) {
          throw new Error(
            `An active user with email "${normEmail}" already exists. Please choose a different email or release the existing one.`
          );
        }

        const role =
          item.entityType === 'subAdmin'
            ? 'Sub Admin'
            : item.entityType === 'salesPerson'
            ? 'Sales Person'
            : item.itemData?.role || 'User';

        const restored = await User.create({
          _id: item.entityId || crypto.randomUUID(),
          name: item.name,
          email: normEmail,
          password: item.itemData?.password || 'Temp@1234',
          role,
          permissions: item.itemData?.permissions || {},
          mustChangePassword: false,
          isVerified: true,
        });

        restoredEntity = restored;
        break;
      }

      default:
        throw new Error(`Unsupported entity type: ${item.entityType}`);
    }

    const restoredAt = new Date().toISOString();
    const baseUpdate: Record<string, any> = {
      status: 'restored',
      updatedAt: restoredAt,
      data: { ...(rawRow.data && typeof rawRow.data === 'object' ? rawRow.data : {}), restoredAt },
    };
    if (item.email) {
      baseUpdate.emailStatus = 'restored';
    }

    let { error: updateError } = await getSupabase()
      .from('recycle_bin')
      .update({ ...baseUpdate, restoredAt })
      .eq('_id', binId);

    if (updateError && (updateError.code === 'PGRST204' || updateError.message?.includes('restoredAt'))) {
      ({ error: updateError } = await getSupabase()
        .from('recycle_bin')
        .update(baseUpdate)
        .eq('_id', binId));
    }

    if (updateError) {
      throwRecycleBinError(updateError);
    }

    return {
      success: true,
      message: `Successfully restored ${item.name} (${item.entityType})!`,
      restoredEntity,
    };
  }

  async deletePermanently(binId: string): Promise<{ success: boolean; message: string }> {
    const item = await this.getById(binId);
    if (!item) {
      throw new Error('Item not found in bin');
    }

    // If an inactive user was held, permanently delete from users table
    if (item.email && (item.entityType === 'teacher' || item.entityType === 'subAdmin' || item.entityType === 'salesPerson')) {
      try {
        const lingeringUser = await User.findOne({ email: item.email.trim().toLowerCase() });
        if (lingeringUser) {
          await User.delete(lingeringUser._id!);
        }
      } catch {
        // ignore
      }
    }

    const { error } = await getSupabase().from('recycle_bin').delete().eq('_id', binId);
    if (error) {
      throwRecycleBinError(error);
    }

    return {
      success: true,
      message: `Permanently removed "${item.name}" from Recycle Bin`,
    };
  }

  async emptyBin(entityType?: string): Promise<{ success: boolean; message: string; deletedCount: number }> {
    let q = getSupabase().from('recycle_bin').delete({ count: 'exact' });
    if (entityType && entityType !== 'all') {
      q = q.eq('entityType', entityType);
    } else {
      q = q.neq('_id', '');
    }

    const { count, error } = await q;
    if (error) {
      throwRecycleBinError(error);
    }

    const deletedCount = count || 0;
    return {
      success: true,
      message: `Recycle Bin emptied successfully. ${deletedCount} item(s) permanently deleted.`,
      deletedCount,
    };
  }

  async checkEmailInBin(email: string): Promise<IBinItem | null> {
    if (!email) return null;
    const cleanEmail = email.trim().toLowerCase();

    const { data, error } = await getSupabase()
      .from('recycle_bin')
      .select('*')
      .eq('status', 'in_bin')
      .ilike('email', cleanEmail)
      .or('emailStatus.is.null,emailStatus.neq.released')
      .limit(1);

    if (error) {
      if (isMissingTableError(error)) {
        if (!this.missingTableWarned) {
          this.missingTableWarned = true;
          console.warn(`[RecycleBin] ${MISSING_TABLE_MESSAGE}`);
        }
        return null;
      }
      throw error;
    }

    return data && data.length > 0 ? this._mapRow(data[0]) : null;
  }
}

export default new RecycleBinModel();
