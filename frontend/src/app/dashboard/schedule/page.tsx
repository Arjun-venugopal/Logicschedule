"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/axios";
import { useState, useMemo, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { format, addDays, startOfWeek, isSameDay, parseISO, startOfMonth, endOfMonth, endOfWeek, eachDayOfInterval, isSameMonth, addMonths } from "date-fns";
import { ChevronLeft, ChevronRight, Plus, X, Trash2, Edit2, Clock, AlertTriangle, Link as LinkIcon, User, Users, BookOpen, Calendar, AlignLeft, Info, Loader2, CheckCircle2, Sparkles } from "lucide-react";
import { useAuthStore } from "@/store/authStore";
import { usePermissions } from "@/hooks/usePermissions";
import { getSafeDateOnly } from "@/lib/utils";
import { DeleteConfirmModal } from "@/components/common/DeleteConfirmModal";
import { SuccessToast } from "@/components/common/SuccessToast";

interface EventColorTheme {
  bg: string;
  border: string;
  accent: string;
  text: string;
}

const SLOT_COLORS: EventColorTheme[] = [
  {
    bg: "bg-blue-50 hover:bg-blue-100/80 dark:bg-blue-500/15 dark:hover:bg-blue-500/25",
    border: "border-blue-200 dark:border-blue-500/40",
    accent: "border-l-blue-500 dark:border-l-blue-400",
    text: "text-blue-950 dark:text-blue-200",
  },
  {
    bg: "bg-emerald-50 hover:bg-emerald-100/80 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25",
    border: "border-emerald-200 dark:border-emerald-500/40",
    accent: "border-l-emerald-500 dark:border-l-emerald-400",
    text: "text-emerald-950 dark:text-emerald-200",
  },
  {
    bg: "bg-violet-50 hover:bg-violet-100/80 dark:bg-violet-500/15 dark:hover:bg-violet-500/25",
    border: "border-violet-200 dark:border-violet-500/40",
    accent: "border-l-violet-500 dark:border-l-violet-400",
    text: "text-violet-950 dark:text-violet-200",
  },
  {
    bg: "bg-rose-50 hover:bg-rose-100/80 dark:bg-rose-500/15 dark:hover:bg-rose-500/25",
    border: "border-rose-200 dark:border-rose-500/40",
    accent: "border-l-rose-500 dark:border-l-rose-400",
    text: "text-rose-950 dark:text-rose-200",
  },
  {
    bg: "bg-amber-50 hover:bg-amber-100/80 dark:bg-amber-500/15 dark:hover:bg-amber-500/25",
    border: "border-amber-200 dark:border-amber-500/40",
    accent: "border-l-amber-500 dark:border-l-amber-400",
    text: "text-amber-950 dark:text-amber-200",
  },
  {
    bg: "bg-cyan-50 hover:bg-cyan-100/80 dark:bg-cyan-500/15 dark:hover:bg-cyan-500/25",
    border: "border-cyan-200 dark:border-cyan-500/40",
    accent: "border-l-cyan-500 dark:border-l-cyan-400",
    text: "text-cyan-950 dark:text-cyan-200",
  },
  {
    bg: "bg-indigo-50 hover:bg-indigo-100/80 dark:bg-indigo-500/15 dark:hover:bg-indigo-500/25",
    border: "border-indigo-200 dark:border-indigo-500/40",
    accent: "border-l-indigo-500 dark:border-l-indigo-400",
    text: "text-indigo-950 dark:text-indigo-200",
  },
  {
    bg: "bg-teal-50 hover:bg-teal-100/80 dark:bg-teal-500/15 dark:hover:bg-teal-500/25",
    border: "border-teal-200 dark:border-teal-500/40",
    accent: "border-l-teal-500 dark:border-l-teal-400",
    text: "text-teal-950 dark:text-teal-200",
  },
  {
    bg: "bg-fuchsia-50 hover:bg-fuchsia-100/80 dark:bg-fuchsia-500/15 dark:hover:bg-fuchsia-500/25",
    border: "border-fuchsia-200 dark:border-fuchsia-500/40",
    accent: "border-l-fuchsia-500 dark:border-l-fuchsia-400",
    text: "text-fuchsia-950 dark:text-fuchsia-200",
  },
  {
    bg: "bg-orange-50 hover:bg-orange-100/80 dark:bg-orange-500/15 dark:hover:bg-orange-500/25",
    border: "border-orange-200 dark:border-orange-500/40",
    accent: "border-l-orange-500 dark:border-l-orange-400",
    text: "text-orange-950 dark:text-orange-200",
  },
  {
    bg: "bg-sky-50 hover:bg-sky-100/80 dark:bg-sky-500/15 dark:hover:bg-sky-500/25",
    border: "border-sky-200 dark:border-sky-500/40",
    accent: "border-l-sky-500 dark:border-l-sky-400",
    text: "text-sky-950 dark:text-sky-200",
  },
  {
    bg: "bg-lime-50 hover:bg-lime-100/80 dark:bg-lime-500/15 dark:hover:bg-lime-500/25",
    border: "border-lime-200 dark:border-lime-500/40",
    accent: "border-l-lime-500 dark:border-l-lime-400",
    text: "text-lime-950 dark:text-lime-200",
  },
];

// Dedicated distinct theme for Rescheduled classes
const RESCHEDULED_COLOR: EventColorTheme = {
  bg: "bg-purple-50 hover:bg-purple-100/80 dark:bg-purple-900/30 dark:hover:bg-purple-900/45",
  border: "border-purple-200 dark:border-purple-500/60",
  accent: "border-l-purple-500 dark:border-l-purple-400",
  text: "text-purple-950 dark:text-purple-200",
};

function hashEventKey(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const STATUS_OPTIONS = ["Scheduled", "Completed", "Cancelled", "Rescheduled"];

interface Teacher {
  _id: string;
  name: string;
  email: string;
  phone?: string;
  status?: string;
}

interface Batch {
  _id: string;
  name: string;
  subject: string;
  studentsCount?: number;
  assignedTeacher?: string;
  timing?: { startTime: string; endTime: string };
  meetingLink?: string;
  durationType?: string;
  startDate?: string;
  endDate?: string;
  status?: string;
  days?: string[];
}

type ScheduleEntry = {
  _id?: string;
  teacher: string;
  batch: string;
  date: string;
  startTime: string;
  endTime: string;
  status: string;
  meetingLink: string;
  subject: string;
  notes: string;
  attendance?: { studentId: string; isPresent: boolean }[];
  cancellationReason?: string;
  rescheduleDate?: string;
  rescheduleStartTime?: string;
  rescheduleEndTime?: string;
  isExtraClass?: boolean;
  extraClassReason?: string;
  sessionNumber?: number;
  nextExtraClassStartTime?: string;
  nextExtraClassEndTime?: string;
  nextExtraClassDate?: string;
  syncBatchTiming?: boolean;
};

type PopulatedScheduleEntry = {
  _id: string;
  teacher: Teacher;
  batch: Batch;
  date: string;
  startTime: string;
  endTime: string;
  status: string;
  meetingLink?: string;
  subject?: string;
  notes?: string;
  sessionNumber?: number;
  attendance?: { studentId: any; isPresent: boolean; date?: string; notes?: string }[];
  cancellationReason?: string;
  rescheduleDate?: string;
  rescheduleStartTime?: string;
  rescheduleEndTime?: string;
  isExtraClass?: boolean;
  extraClassReason?: string;
  nextExtraClassStartTime?: string;
  nextExtraClassEndTime?: string;
  nextExtraClassDate?: string;
  syncBatchTiming?: boolean;
};

const emptyForm = (): ScheduleEntry => ({
  teacher: "",
  batch: "",
  date: "",
  startTime: "09:00",
  endTime: "10:00",
  status: "Scheduled",
  meetingLink: "",
  subject: "",
  notes: "",
  attendance: [],
  cancellationReason: "",
  rescheduleDate: "",
  rescheduleStartTime: "",
  rescheduleEndTime: "",
  isExtraClass: false,
  extraClassReason: "",
  nextExtraClassStartTime: "09:00",
  nextExtraClassEndTime: "10:00",
  nextExtraClassDate: "",
  syncBatchTiming: true,
});

export default function SchedulePage() {
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const isTeacher = user?.role === "Teacher";
  const { canWrite } = usePermissions();
  const hasWriteAccess = canWrite("schedule");

  const canEditSchedule = (s: any) => {
    if (isTeacher) return true;
    if (hasWriteAccess) return true;
    if (s?.teacher?._id === user?._id || s?.teacher === user?._id) return true;
    if (s?.replacementTeacher?._id === user?._id || s?.replacementTeacher === user?._id) return true;
    return false;
  };

  const [currentDate, setCurrentDate] = useState(new Date());
  const [modal, setModal] = useState<{ open: boolean; mode: "create" | "edit"; prefillDate?: string } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [form, setForm] = useState<ScheduleEntry>(emptyForm());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [initialEditTiming, setInitialEditTiming] = useState<{ startTime: string; endTime: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [filterTeacher, setFilterTeacher] = useState<string>("");
  const [filterBatch, setFilterBatch] = useState<string>("");
  const [filterStudent, setFilterStudent] = useState<string>("");

  const [viewMode, setViewMode] = useState<"day" | "week" | "month">("week");

  let startDate = startOfWeek(currentDate, { weekStartsOn: 1 });
  let calendarDays: Date[] = [];

  if (viewMode === "day") {
    calendarDays = [currentDate];
  } else if (viewMode === "week") {
    calendarDays = Array.from({ length: 7 }, (_, i) => addDays(startDate, i));
  } else {
    const monthStart = startOfMonth(currentDate);
    const monthEnd = endOfMonth(monthStart);
    startDate = startOfWeek(monthStart, { weekStartsOn: 1 });
    const endDate = endOfWeek(monthEnd, { weekStartsOn: 1 });
    calendarDays = eachDayOfInterval({ start: startDate, end: endDate });
  }

  // Queries with caching and background fetch prevention
  const {
    data: schedules = [],
    isLoading: isLoadingSchedules,
    isError: isErrorSchedules,
    refetch: refetchSchedules
  } = useQuery<PopulatedScheduleEntry[]>({
    queryKey: ["schedules"],
    queryFn: async () => (await api.get("/schedules")).data,
    staleTime: 2 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const { data: teachers = [] } = useQuery<Teacher[]>({
    queryKey: ["teachers"],
    queryFn: async () => (await api.get("/teachers")).data,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const { data: batches = [] } = useQuery<Batch[]>({
    queryKey: ["batches"],
    queryFn: async () => (await api.get("/batches")).data,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const { data: allStudents = [] } = useQuery<any[]>({
    queryKey: ["students-all"],
    queryFn: async () => (await api.get("/students")).data,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const { data: students = [] } = useQuery({
    queryKey: ["students", form.batch],
    queryFn: async () => {
      if (!form.batch) return [];
      return (await api.get(`/students/batch/${form.batch}`)).data;
    },
    enabled: !!form.batch,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const activeStudents = useMemo(() => {
    return students.filter((st: any) => st && st.status !== "Dropped");
  }, [students]);

  // Mutations
  const createSchedule = useMutation({
    mutationFn: (data: ScheduleEntry) => api.post("/schedules", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      queryClient.invalidateQueries({ queryKey: ["batches"] });
      queryClient.invalidateQueries({ queryKey: ["all-completed-schedules"] });
      queryClient.invalidateQueries({ queryKey: ["my-performance"] });
      queryClient.invalidateQueries({ queryKey: ["teacher-performance"] });
      closeModal();
    },
  });

  const updateSchedule = useMutation({
    mutationFn: ({ id, data }: { id: string; data: ScheduleEntry }) => api.put(`/schedules/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      queryClient.invalidateQueries({ queryKey: ["batches"] });
      queryClient.invalidateQueries({ queryKey: ["batch-analytics"] });
      queryClient.invalidateQueries({ queryKey: ["student-schedules"] });
      queryClient.invalidateQueries({ queryKey: ["all-completed-schedules"] });
      queryClient.invalidateQueries({ queryKey: ["my-performance"] });
      queryClient.invalidateQueries({ queryKey: ["teacher-performance"] });
      closeModal();
    },
  });

  const deleteSchedule = useMutation({
    mutationFn: (id: string) => api.delete(`/schedules/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      queryClient.invalidateQueries({ queryKey: ["my-performance"] });
      queryClient.invalidateQueries({ queryKey: ["teacher-performance"] });
      setDeleteConfirm(null);
      setSuccessMessage("Class schedule deleted successfully");
      setTimeout(() => setSuccessMessage(null), 4000);
    },
  });

  // Helpers
  const openCreate = (prefillDate?: string) => {
    let defaultTeacher = "";
    if (isTeacher && user?._id) {
      const myTeacher = teachers.find((t: any) => t.user === user._id || (t.user as any)?._id === user._id || t._id === user._id || t.email === user.email);
      if (myTeacher) defaultTeacher = myTeacher._id;
    }
    setForm({
      ...emptyForm(),
      teacher: defaultTeacher,
      date: prefillDate || format(new Date(), "yyyy-MM-dd")
    });
    setEditingId(null);
    setFormError(null);
    setModal({ open: true, mode: "create", prefillDate });
  };

  const openEdit = (s: any) => {
    setFormError(null);
    const todayStr = format(new Date(), "yyyy-MM-dd");
    const safeDate = getSafeDateOnly(s.date);
    const isAfterToday = Boolean(safeDate && safeDate > todayStr);
    const resolvedStatus = isAfterToday && s.status === "Completed" ? "Scheduled" : s.status;

    setForm({
      teacher: s.teacher?._id || s.teacher,
      batch: s.batch?._id || s.batch,
      date: safeDate,
      startTime: s.startTime,
      endTime: s.endTime,
      status: resolvedStatus,
      meetingLink: s.meetingLink || "",
      subject: s.subject || "",
      notes: s.notes || "",
      attendance: s.attendance || [],
      cancellationReason: s.cancellationReason || "",
      rescheduleDate: (() => {
        if (s.rescheduleDate) return s.rescheduleDate.split("T")[0];
        if (s.notes) {
          const match = s.notes.match(/Rescheduled to ([A-Za-z]+ \d{1,2},? \d{4})/i);
          if (match) {
            try {
              const p = new Date(match[1]);
              if (!isNaN(p.getTime())) return format(p, "yyyy-MM-dd");
            } catch { }
          }
        }
        return "";
      })(),
      rescheduleStartTime: s.rescheduleStartTime || s.startTime || "09:00",
      rescheduleEndTime: s.rescheduleEndTime || s.endTime || "10:00",
      isExtraClass: Boolean(s.isExtraClass),
      extraClassReason: s.extraClassReason || "",
      nextExtraClassStartTime: s.nextExtraClassStartTime || s.startTime || "09:00",
      nextExtraClassEndTime: s.nextExtraClassEndTime || s.endTime || "10:00",
      nextExtraClassDate: s.nextExtraClassDate ? (typeof s.nextExtraClassDate === "string" ? s.nextExtraClassDate.split("T")[0] : "") : "",
      syncBatchTiming: true,
    });
    setInitialEditTiming({ startTime: s.startTime || "09:00", endTime: s.endTime || "10:00" });
    setEditingId(s._id);
    setModal({ open: true, mode: "edit" });
  };

  const closeModal = () => {
    setModal(null);
    setForm(emptyForm());
    setInitialEditTiming(null);
    setEditingId(null);
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const todayStr = format(new Date(), "yyyy-MM-dd");
    const formDateStr = form.date ? form.date.split("T")[0] : "";
    const isAfterToday = Boolean(formDateStr && formDateStr > todayStr);

    // Requirement: strictly after today, status must always be Scheduled (cannot be Completed)
    const effectiveForm = { ...form };
    if (isAfterToday && effectiveForm.status === "Completed") {
      effectiveForm.status = "Scheduled";
    }

    // Requirement: Subject / Topic Covered and Class Notes / Remarks are required when marking a class as Completed
    if (effectiveForm.status === "Completed") {
      if (!effectiveForm.subject?.trim()) {
        setFormError("Subject / Topic Covered is required to mark this class as Completed.");
        return;
      }
      if (!effectiveForm.notes?.trim()) {
        setFormError("Class Notes / Remarks are required to mark this class as Completed.");
        return;
      }
    } else if (isTeacher && !effectiveForm.subject?.trim()) {
      setFormError("Subject / Topic Covered is required.");
      return;
    }

    setFormError(null);

    if (modal?.mode === "edit" && editingId) {
      if (effectiveForm.status === "Cancelled") {
        const reasonText = effectiveForm.cancellationReason?.trim() || "";
        const notesSuffix = reasonText ? `Cancelled. Reason: ${reasonText}` : "Cancelled";
        const cancelledAttendance = activeStudents.length > 0
          ? activeStudents.map((st: any) => ({ studentId: st._id, isPresent: false }))
          : (effectiveForm.attendance?.map((a: any) => ({ ...a, isPresent: false })) || []);
        const updateData = {
          ...effectiveForm,
          cancellationReason: reasonText,
          notes: effectiveForm.notes ? (effectiveForm.notes.includes(notesSuffix) ? effectiveForm.notes : `${notesSuffix}\n\n${effectiveForm.notes}`) : notesSuffix,
          attendance: cancelledAttendance
        };
        updateSchedule.mutate({ id: editingId, data: updateData });
      } else if (effectiveForm.status === "Rescheduled" && effectiveForm.rescheduleDate && effectiveForm.rescheduleStartTime && effectiveForm.rescheduleEndTime) {
        const notesSuffix = `Rescheduled to ${format(parseISO(effectiveForm.rescheduleDate), "MMM d, yyyy")} ${effectiveForm.rescheduleStartTime}-${effectiveForm.rescheduleEndTime}.${effectiveForm.cancellationReason ? ` Reason: ${effectiveForm.cancellationReason}` : ''}`;
        const updateData = {
          ...effectiveForm,
          syncBatchTiming: false,
          rescheduleDate: effectiveForm.rescheduleDate,
          rescheduleStartTime: effectiveForm.rescheduleStartTime,
          rescheduleEndTime: effectiveForm.rescheduleEndTime,
          notes: effectiveForm.notes ? `${notesSuffix}\n\n${effectiveForm.notes}` : notesSuffix,
          attendance: []
        };
        try {
          await updateSchedule.mutateAsync({ id: editingId, data: updateData });

          const newClass: ScheduleEntry = {
            ...emptyForm(),
            teacher: effectiveForm.teacher,
            batch: effectiveForm.batch,
            date: effectiveForm.rescheduleDate,
            startTime: effectiveForm.rescheduleStartTime,
            endTime: effectiveForm.rescheduleEndTime,
            status: "Scheduled",
            meetingLink: effectiveForm.meetingLink || "",
            isExtraClass: Boolean(effectiveForm.isExtraClass),
            subject: effectiveForm.subject,
            notes: "Rescheduled from " + (effectiveForm.date ? format(parseISO(effectiveForm.date), "MMM d, yyyy") : "previous date"),
            attendance: []
          };
          await createSchedule.mutateAsync(newClass);
        } catch {
          // Handled cleanly via mutation error banner
        }
      } else if (effectiveForm.status === "Completed") {
        const resolvedAttendance = activeStudents.length > 0
          ? activeStudents.map((st: any) => {
            const existing = effectiveForm.attendance?.find((a: any) => (a.studentId?._id || a.studentId) === st._id);
            return {
              studentId: st._id,
              isPresent: existing !== undefined ? existing.isPresent : true
            };
          })
          : (effectiveForm.attendance || []);
        updateSchedule.mutate({ id: editingId, data: { ...effectiveForm, attendance: resolvedAttendance } });
      } else {
        updateSchedule.mutate({ id: editingId, data: { ...effectiveForm, attendance: [] } });
      }
    } else {
      const createData = { ...effectiveForm };
      if (effectiveForm.status === "Completed") {
        createData.attendance = activeStudents.length > 0 ? activeStudents.map((st: any) => ({ studentId: st._id, isPresent: true })) : [];
      } else {
        createData.attendance = [];
      }
      createSchedule.mutate(createData);
    }
  };

  // Memoized batches filtered by selected teacher in filter option
  const filteredTeacherBatches = useMemo(() => {
    const list = Array.isArray(batches) ? batches : [];
    if (!filterTeacher) return list;
    return list.filter((b: any) => {
      if (!b || !b._id) return false;
      const tId = b.assignedTeacher?._id
        ? b.assignedTeacher._id.toString()
        : (b.assignedTeacher ? b.assignedTeacher.toString() : "");
      if (tId === filterTeacher) return true;
      // Also match if any schedule for this batch is assigned to this teacher
      return Array.isArray(schedules) && schedules.some((s: any) => {
        if (!s) return false;
        const sBatchId = s.batch?._id ? s.batch._id.toString() : (s.batch ? s.batch.toString() : "");
        const sTeacherId = s.teacher?._id ? s.teacher._id.toString() : (s.teacher ? s.teacher.toString() : "");
        return sBatchId === b._id && sTeacherId === filterTeacher;
      });
    });
  }, [batches, filterTeacher, schedules]);

  // When teacher filter changes, reset batch filter if current batch does not belong to selected teacher
  useEffect(() => {
    if (filterTeacher && filterBatch) {
      const isBatchValid = filteredTeacherBatches.some((b: Batch) => b && b._id === filterBatch);
      if (!isBatchValid) {
        setFilterBatch("");
      }
    }
  }, [filterTeacher, filterBatch, filteredTeacherBatches]);

  const studentBatchMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const st of allStudents) {
      if (!st?._id) continue;
      const set = new Set<string>();
      const addId = (v: any) => {
        const id = typeof v === "object" ? (v?._id || v)?.toString() : v?.toString();
        if (id) set.add(id);
      };
      addId(st.batch);
      if (Array.isArray(st.pastBatches)) {
        st.pastBatches.forEach((pb: any) => addId(pb?.batch));
      }
      if (Array.isArray(st.restartHistory)) {
        st.restartHistory.forEach((rh: any) => {
          addId(rh?.previousBatchId);
          addId(rh?.newBatchId);
        });
      }
      map.set(st._id.toString(), set);
    }
    return map;
  }, [allStudents]);

  // Memoized filtered schedules and O(1) lookup maps
  const filteredSchedules = useMemo(() => {
    const selectedStuBatches = filterStudent ? studentBatchMap.get(filterStudent) : null;
    return schedules.filter((s: any) => {
      if (s.batch?.status === "Dropped" || s.batch?.status === "Cancelled") return false;
      const sBatchId = s.batch?._id ? s.batch._id.toString() : (s.batch ? s.batch.toString() : "");
      if (filterStudent) {
        if (!selectedStuBatches || !sBatchId || !selectedStuBatches.has(sBatchId)) return false;
      }
      if (!isTeacher) {
        if (filterTeacher && (s.teacher?._id || s.teacher) !== filterTeacher) return false;
        if (filterBatch && sBatchId !== filterBatch) return false;
      }
      return true;
    });
  }, [schedules, isTeacher, filterTeacher, filterBatch, filterStudent, studentBatchMap]);

  const calendarHours = useMemo(() => {
    let minH = 9;
    let maxH = 22;
    for (const s of filteredSchedules) {
      const h = parseInt(s.startTime?.split(":")[0] || "9", 10);
      if (!isNaN(h)) {
        if (h < minH) minH = Math.max(5, h);
        if (h > maxH) maxH = Math.min(23, h);
      }
    }
    return Array.from({ length: maxH - minH + 1 }, (_, i) => i + minH);
  }, [filteredSchedules]);

  const { cellEventMap, dayEventsMap, eventColorMap } = useMemo(() => {
    const cellMap = new Map<string, PopulatedScheduleEntry[]>();
    const dayMap = new Map<string, PopulatedScheduleEntry[]>();
    const colorMap = new Map<string, EventColorTheme>();

    for (const s of filteredSchedules) {
      if (!s.date) continue;
      const sDateStr = getSafeDateOnly(s.date);
      const sHour = parseInt(s.startTime?.split(":")[0] || "0", 10);

      // Cell key format: "yyyy-MM-dd_hour"
      const cellKey = `${sDateStr}_${sHour}`;
      let cellList = cellMap.get(cellKey);
      if (!cellList) {
        cellList = [];
        cellMap.set(cellKey, cellList);
      }
      cellList.push(s);

      // Day events
      let list = dayMap.get(sDateStr);
      if (!list) {
        list = [];
        dayMap.set(sDateStr, list);
      }
      list.push(s);
    }

    // Assign a distinct color to each event on the calendar, preventing collisions on the same day
    for (const [, list] of dayMap.entries()) {
      const sortedDayList = [...list].sort(
        (a: any, b: any) =>
          (a.startTime || "").localeCompare(b.startTime || "") ||
          String(a._id || "").localeCompare(String(b._id || ""))
      );
      const usedOnDay = new Set<number>();
      for (const ev of sortedDayList) {
        if (ev.status === "Rescheduled") continue;
        const key = String(ev._id || `${ev.date}_${ev.startTime}_${ev.batch?._id || ev.batch || ""}`);
        let idx = hashEventKey(key) % SLOT_COLORS.length;
        if (usedOnDay.has(idx) && usedOnDay.size < SLOT_COLORS.length) {
          for (let step = 1; step < SLOT_COLORS.length; step++) {
            const candidate = (idx + step) % SLOT_COLORS.length;
            if (!usedOnDay.has(candidate)) {
              idx = candidate;
              break;
            }
          }
        }
        usedOnDay.add(idx);
        colorMap.set(key, SLOT_COLORS[idx]);
      }
    }

    return {
      cellEventMap: cellMap,
      dayEventsMap: dayMap,
      eventColorMap: colorMap,
    };
  }, [filteredSchedules]);

  // Match schedules to a day+hour cell with O(1) complexity
  const getEventsForCell = (dayDate: Date, hour: number): PopulatedScheduleEntry[] => {
    const key = `${format(dayDate, "yyyy-MM-dd")}_${hour}`;
    const list = cellEventMap.get(key) || [];
    return [...list].sort((a: any, b: any) => a.startTime.localeCompare(b.startTime));
  };

  const getEventsForDay = (dayDate: Date) => {
    const key = format(dayDate, "yyyy-MM-dd");
    const list = dayEventsMap.get(key) || [];
    return [...list].sort((a: any, b: any) => a.startTime.localeCompare(b.startTime));
  };

  const getEventColor = (event: any): EventColorTheme => {
    if (event?.status === "Rescheduled") {
      return RESCHEDULED_COLOR;
    }
    const key = String(event?._id || `${event?.date}_${event?.startTime}_${event?.batch?._id || event?.batch || ""}`);
    return eventColorMap.get(key) || SLOT_COLORS[hashEventKey(key) % SLOT_COLORS.length];
  };

  const getRescheduledTargetInfo = (event: any): { targetText: string; shortText: string } | null => {
    if (event?.status !== "Rescheduled") return null;

    if (event.rescheduleDate) {
      try {
        const rawDate = typeof event.rescheduleDate === "string" ? event.rescheduleDate.split("T")[0] : "";
        const parsed = parseISO(rawDate);
        if (!isNaN(parsed.getTime())) {
          const dayName = format(parsed, "EEEE");
          const dateStr = format(parsed, "MMM d");
          const timePart = event.rescheduleStartTime ? ` at ${event.rescheduleStartTime}` : "";
          return {
            targetText: `Rescheduled to ${dayName}, ${dateStr}${timePart}`,
            shortText: `↳ Rescheduled to ${dayName}, ${dateStr}`,
          };
        }
      } catch {
        // fallback
      }
    }

    if (event.notes) {
      const match = event.notes.match(/Rescheduled to ([A-Za-z]+ \d{1,2},? \d{4})(?:\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2}))?/i);
      if (match) {
        try {
          const parsed = new Date(match[1]);
          if (!isNaN(parsed.getTime())) {
            const dayName = format(parsed, "EEEE");
            const dateStr = format(parsed, "MMM d");
            const timePart = match[2] ? ` at ${match[2]}` : "";
            return {
              targetText: `Rescheduled to ${dayName}, ${dateStr}${timePart}`,
              shortText: `↳ Rescheduled to ${dayName}, ${dateStr}`,
            };
          }
        } catch {
          // fallback
        }
        return {
          targetText: `Rescheduled to ${match[1]}`,
          shortText: `↳ Rescheduled to ${match[1]}`,
        };
      }
    }

    return {
      targetText: "Rescheduled to the scheduled day",
      shortText: "↳ Rescheduled",
    };
  };

  const isPending = createSchedule.isPending || updateSchedule.isPending;
  const apiError = (createSchedule.error || updateSchedule.error) as any;

  return (
    <div className="flex flex-col gap-3 sm:gap-4 flex-1 h-[calc(100vh-130px)] md:h-[calc(100vh-112px)] min-h-[520px] w-full min-w-0">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between shrink-0 gap-3 sm:gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">{isTeacher ? "My Schedule" : "Schedule"}</h1>
          <p className="text-neutral-400 text-xs sm:text-sm mt-0.5">
            {isTeacher ? "View your classes · Click an event to add completed subject & notes" : "Click a cell to add · Click an event to edit"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-3">
          {/* View Mode Toggles - Available on all screens */}
          <div className="flex items-center bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden p-0.5 sm:p-1 mr-1 sm:mr-2">
            {(["day", "week", "month"] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setViewMode(mode)}
                className={`px-2.5 sm:px-4 py-1 sm:py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg capitalize transition-all cursor-pointer ${viewMode === mode
                  ? "bg-neutral-800 text-white shadow-sm"
                  : "text-neutral-500 hover:text-white hover:bg-neutral-800/50"
                  }`}
              >
                {mode}
              </button>
            ))}
          </div>

          <div className="flex items-center bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden">
            <button
              onClick={() => {
                if (viewMode === "day") setCurrentDate(addDays(currentDate, -1));
                else if (viewMode === "week") setCurrentDate(addDays(currentDate, -7));
                else setCurrentDate(addMonths(currentDate, -1));
              }}
              className="p-1.5 sm:px-3 sm:py-2 hover:bg-neutral-800 transition-colors text-neutral-400 hover:text-white cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-2 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-medium text-white border-x border-neutral-800 min-w-[105px] sm:min-w-[130px] text-center truncate">
              {viewMode === "day"
                ? format(currentDate, "MMM d, yyyy")
                : viewMode === "week"
                  ? `${format(startDate, "MMM d")} – ${format(addDays(startDate, 6), "MMM d")}`
                  : format(currentDate, "MMMM yyyy")}
            </span>
            <button
              onClick={() => {
                if (viewMode === "day") setCurrentDate(addDays(currentDate, 1));
                else if (viewMode === "week") setCurrentDate(addDays(currentDate, 7));
                else setCurrentDate(addMonths(currentDate, 1));
              }}
              className="p-1.5 sm:px-3 sm:py-2 hover:bg-neutral-800 transition-colors text-neutral-400 hover:text-white cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <button
            onClick={() => setCurrentDate(new Date())}
            className="px-2.5 sm:px-3 py-1.5 sm:py-2 bg-neutral-900 border border-neutral-800 rounded-xl text-xs sm:text-sm text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            Today
          </button>
          {(hasWriteAccess || isTeacher) && (
            <button
              onClick={() => openCreate()}
              className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-1.5 sm:py-2 brand-gradient text-black font-semibold rounded-xl hover:opacity-90 text-xs sm:text-sm shadow-lg shadow-amber-500/20 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> <span className="hidden xs:inline">New</span> Class
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col md:flex-row md:items-center gap-3 shrink-0 bg-neutral-900 border border-neutral-800 p-3 rounded-2xl">
        {!isTeacher && (
          <>
            <div className="flex-1 md:max-w-xs">
              <select
                value={filterTeacher}
                onChange={(e) => setFilterTeacher(e.target.value)}
                className="w-full bg-neutral-800 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-amber-500 transition-all"
              >
                <option value="">All Teachers</option>
                {teachers.map((t: Teacher) => (
                  <option key={t._id} value={t._id}>{t.name}</option>
                ))}
              </select>
            </div>
            <div className="flex-1 md:max-w-xs">
              <select
                value={filterBatch}
                onChange={(e) => setFilterBatch(e.target.value)}
                className="w-full bg-neutral-800 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-amber-500 transition-all"
              >
                <option value="">{filterTeacher ? "All Teacher's Batches" : "All Batches"}</option>
                {filteredTeacherBatches.map((b: Batch) => (
                  <option key={b._id} value={b._id}>{b.name}</option>
                ))}
              </select>
            </div>
          </>
        )}
        <div className="flex-1 md:max-w-xs">
          <select
            value={filterStudent}
            onChange={(e) => setFilterStudent(e.target.value)}
            className="w-full bg-neutral-800 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-amber-500 transition-all"
          >
            <option value="">All Students (Student Calendar)</option>
            {allStudents.map((st: any) => (
              <option key={st._id} value={st._id}>{st.name}</option>
            ))}
          </select>
        </div>
        {(filterTeacher || filterBatch || filterStudent) && (
          <button
            onClick={() => { setFilterTeacher(""); setFilterBatch(""); setFilterStudent(""); }}
            className="p-2 text-neutral-400 hover:text-white bg-neutral-800 hover:bg-neutral-700 rounded-xl transition-colors self-start md:self-auto"
            title="Clear Filters"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Calendar Grid */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden flex flex-col flex-1 min-h-0 shadow-lg">
        {isLoadingSchedules ? (
          <div className="flex-1 flex flex-col items-center justify-center p-12 text-neutral-400">
            <Loader2 className="w-8 h-8 text-amber-500 animate-spin mb-3" />
            <p className="text-sm font-medium">Loading schedule calendar data...</p>
          </div>
        ) : isErrorSchedules ? (
          <div className="flex-1 flex flex-col items-center justify-center p-12 text-red-400">
            <AlertTriangle className="w-8 h-8 mb-3" />
            <p className="text-sm font-medium mb-3">Unable to load schedule data</p>
            <button
              onClick={() => refetchSchedules()}
              className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-white rounded-xl text-xs font-semibold"
            >
              Retry
            </button>
          </div>
        ) : viewMode === "month" ? (
          <div className="flex flex-col h-full overflow-x-auto custom-scrollbar bg-neutral-950">
            <div className="min-w-[800px] h-full flex flex-col flex-1">
              <div className="grid grid-cols-7 border-b border-neutral-800 bg-neutral-900 shrink-0">
                {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => (
                  <div key={day} className="py-3 text-center text-[11px] text-neutral-400 uppercase font-bold tracking-wider border-l border-neutral-800/50 first:border-0">
                    {day}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 flex-1 auto-rows-[minmax(100px,1fr)] overflow-y-auto custom-scrollbar bg-neutral-900/30">
                {calendarDays.map((dayDate, i) => {
                  const isToday = isSameDay(dayDate, new Date());
                  const isCurrentMonth = isSameMonth(dayDate, currentDate);
                  const dayEvents = getEventsForDay(dayDate);

                  return (
                    <div
                      key={i}
                      className={`border-b border-r border-neutral-800/40 p-1.5 md:p-2 flex flex-col group cursor-pointer hover:bg-neutral-800/40 transition-colors ${isCurrentMonth ? 'bg-transparent' : 'bg-neutral-950/50'}`}
                      onClick={() => {
                        if (hasWriteAccess || isTeacher) openCreate(format(dayDate, "yyyy-MM-dd"));
                      }}
                    >
                      <div className="flex justify-between items-start mb-1.5 pl-1">
                        <span className={`text-xs font-bold w-7 h-7 flex items-center justify-center rounded-full transition-transform ${isToday ? 'brand-gradient text-black shadow-lg shadow-amber-500/20 scale-110' : isCurrentMonth ? 'text-neutral-300' : 'text-neutral-600'}`}>
                          {format(dayDate, "d")}
                        </span>
                        {(hasWriteAccess || isTeacher) && (
                          <div className="opacity-0 group-hover:opacity-100 p-1 rounded-full hover:bg-neutral-700/50 text-neutral-500 hover:text-white transition-all mt-0.5 mr-0.5">
                            <Plus className="w-3.5 h-3.5" />
                          </div>
                        )}
                      </div>
                      <div className="flex-1 overflow-y-auto custom-scrollbar space-y-1 pr-0.5 pb-1">
                        {dayEvents.map((event: any) => {
                          const isRescheduled = event.status === "Rescheduled";
                          const color = getEventColor(event);
                          const rescheduledInfo = isRescheduled ? getRescheduledTargetInfo(event) : null;
                          return (
                            <div
                              key={event._id}
                              onClick={(e) => { e.stopPropagation(); openEdit(event); }}
                              className={`px-2 py-1.5 rounded-lg border border-l-[3px] ${color.bg} ${color.border} ${color.accent} cursor-pointer hover:shadow-sm transition-all`}
                              title={isRescheduled && rescheduledInfo ? `${rescheduledInfo.targetText} (${event.startTime})` : `${event.startTime} - ${event.batch?.name || "Class"}`}
                            >
                              <div className={`text-[10px] font-bold ${color.text} flex justify-between items-center gap-1.5`}>
                                <span className="truncate min-w-0">{event.batch?.name || "Class"}</span>
                                <span className="shrink-0 opacity-80 text-[9px] font-medium">{event.startTime}</span>
                              </div>
                              <div className={`text-[9px] truncate opacity-80 ${color.text} flex items-center gap-1 mt-0.5`}>
                                <User className="w-2.5 h-2.5 shrink-0" />
                                <span className="truncate">{event.teacher?.name || "Teacher"}</span>
                              </div>
                              {(event.sessionNumber || event.isExtraClass || event.status === "Completed" || event.status === "Cancelled" || isRescheduled) && (
                                <div className="flex flex-wrap items-center gap-1 mt-1">
                                  {event.sessionNumber && (
                                    <span className="text-[8px] px-1 py-0.2 rounded font-bold bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/30">
                                      #{event.sessionNumber}
                                    </span>
                                  )}
                                  {event.isExtraClass && (
                                    <span className="text-[8px] px-1 py-0.2 rounded font-bold bg-purple-100 text-purple-800 border border-purple-300 dark:bg-purple-500/30 dark:text-purple-200 dark:border-purple-500/40">
                                      ⭐ Extra Class
                                    </span>
                                  )}
                                  {event.status === "Completed" ? (
                                    <span className="text-[8px] px-1 py-0.2 rounded font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/30">
                                      ✓ Completed
                                    </span>
                                  ) : event.status === "Cancelled" ? (
                                    <span className="text-[8px] px-1 py-0.2 rounded font-semibold bg-red-100 text-red-700 border border-red-300 dark:bg-red-500/20 dark:text-red-300 dark:border-red-500/30">
                                      ✕ Cancelled
                                    </span>
                                  ) : isRescheduled ? (
                                    <span className="text-[8px] px-1 py-0.2 rounded font-semibold bg-purple-100 text-purple-800 border border-purple-300 dark:bg-purple-500/20 dark:text-purple-300 dark:border-purple-500/30 flex items-center gap-0.5">
                                      ⟳ Rescheduled
                                    </span>
                                  ) : null}
                                </div>
                              )}
                              {isRescheduled && rescheduledInfo && (
                                <div className="mt-1 px-1.5 py-0.5 rounded bg-purple-100 border border-purple-300 text-[9px] text-purple-800 dark:bg-purple-950/70 dark:border-purple-500/40 dark:text-purple-200 font-medium truncate flex items-center gap-1 shadow-sm">
                                  <Clock className="w-2.5 h-2.5 text-purple-600 dark:text-purple-400 shrink-0" />
                                  <span className="truncate">{rescheduledInfo.shortText}</span>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col h-full overflow-x-auto custom-scrollbar">
            <div className="flex flex-col h-full min-w-max md:min-w-0">
              {/* Day Headers (Day/Week View) */}
              <div
                className="grid border-b border-neutral-800 bg-neutral-900/80 shrink-0"
                style={{ gridTemplateColumns: `64px repeat(${calendarDays.length}, minmax(${viewMode === 'week' ? '120px' : '0px'}, 1fr))` }}
              >
                <div className="p-3 flex items-center justify-center sticky left-0 bg-neutral-900/80 border-r border-neutral-800 z-10">
                  <Clock className="w-3.5 h-3.5 text-neutral-700" />
                </div>
                {calendarDays.map((date, i) => {
                  const isToday = isSameDay(date, new Date());
                  return (
                    <div key={i} className="p-3 text-center border-l border-neutral-800">
                      <div className="text-[10px] text-neutral-500 uppercase font-semibold mb-1 tracking-wider">
                        {format(date, "EEE")}
                      </div>
                      <div
                        className={`text-sm font-bold inline-flex items-center justify-center w-7 h-7 rounded-full mx-auto ${isToday ? "brand-gradient text-black" : "text-neutral-300"
                          }`}
                      >
                        {format(date, "d")}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Time Rows */}
              <div className="flex-1 overflow-y-auto">
                {calendarHours.map((hour) => (
                  <div
                    key={hour}
                    className="grid border-b border-neutral-800/40"
                    style={{ gridTemplateColumns: `64px repeat(${calendarDays.length}, minmax(${viewMode === 'week' ? '120px' : '0px'}, 1fr))`, minHeight: "76px" }}
                  >
                    {/* Hour label */}
                    <div className="p-2 text-center text-[10px] text-neutral-600 font-medium pt-2.5 border-r border-neutral-800/40 sticky left-0 bg-neutral-900 z-10">
                      {hour >= 12
                        ? `${hour === 12 ? 12 : hour - 12}:00 PM`
                        : `${hour}:00 AM`}
                    </div>

                    {calendarDays.map((dayDate, dayIdx) => {
                      const events = getEventsForCell(dayDate, hour);
                      return (
                        <div
                          key={dayIdx}
                          className="border-l border-neutral-800/40 relative p-1 hover:bg-neutral-800/20 transition-colors group cursor-pointer min-h-[76px]"
                          onClick={() => {
                            if (events.length === 0 && (hasWriteAccess || isTeacher)) openCreate(format(dayDate, "yyyy-MM-dd"));
                          }}
                        >
                          {events.length > 0 ? (
                            <div className="h-full flex flex-col gap-1 overflow-y-auto custom-scrollbar">
                              {events.map((event) => {
                                const isRescheduled = event.status === "Rescheduled";
                                const color = getEventColor(event);
                                const rescheduledInfo = isRescheduled ? getRescheduledTargetInfo(event) : null;
                                return (
                                  <motion.div
                                    key={event._id}
                                    initial={{ opacity: 0, scale: 0.96 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    className={`relative rounded-xl border border-l-[3px] ${color.bg} ${color.border} ${color.accent} p-2 overflow-hidden group/item cursor-default shadow-sm transition-colors`}
                                  >
                                    {/* Event content */}
                                    <div
                                      className={`text-[11px] font-bold truncate leading-tight ${color.text}`}
                                      title={event.batch?.name || (typeof event.batch === "string" ? event.batch : "Class")}
                                    >
                                      {event.batch?.name || (typeof event.batch === "string" ? event.batch : "Class")}
                                    </div>

                                    <div className={`text-[10px] truncate opacity-80 ${color.text} mt-0.5`}>
                                      {event.teacher?.name || (typeof event.teacher === "string" ? event.teacher : "Teacher")}
                                    </div>

                                    <div className={`text-[9px] truncate opacity-75 ${color.text} mt-0.5`}>
                                      {event.startTime} – {event.endTime}
                                    </div>

                                    {(event.sessionNumber || event.isExtraClass || event.status === "Completed" || event.status === "Cancelled" || isRescheduled) && (
                                      <div className="flex flex-wrap items-center gap-1 mt-1">
                                        {event.sessionNumber && (
                                          <span className="text-[8px] px-1 py-0.5 rounded font-bold shrink-0 bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/30">
                                            Class #{event.sessionNumber}
                                          </span>
                                        )}
                                        {event.isExtraClass && (
                                          <span className="text-[8px] px-1 py-0.5 rounded font-bold shrink-0 bg-purple-100 text-purple-800 border border-purple-300 dark:bg-purple-500/30 dark:text-purple-200 dark:border-purple-500/40">
                                            ⭐ Extra Class {event.startTime && event.endTime ? `(${event.startTime}–${event.endTime})` : ""}
                                          </span>
                                        )}
                                        {event.status === "Completed" ? (
                                          <span className="text-[8px] px-1 py-0.5 rounded font-semibold shrink-0 bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-500/30 dark:text-emerald-300 dark:border-emerald-500/40">
                                            ✓ Completed{event.attendance && event.attendance.length > 0 ? ` (${event.attendance.filter((a: any) => a.isPresent).length}/${event.attendance.length} P)` : ''}
                                          </span>
                                        ) : event.status === "Cancelled" ? (
                                          <span className="text-[8px] px-1 py-0.5 rounded font-semibold shrink-0 bg-red-100 text-red-700 border border-red-300 dark:bg-red-500/30 dark:text-red-300 dark:border-red-500/40">
                                            ✕ Cancelled
                                          </span>
                                        ) : isRescheduled ? (
                                          <span className="text-[8px] px-1.5 py-0.5 rounded font-semibold shrink-0 bg-purple-100 text-purple-800 border border-purple-300 dark:bg-purple-500/30 dark:text-purple-200 dark:border-purple-500/40 flex items-center gap-1">
                                            <Clock className="w-2.5 h-2.5 text-purple-600 dark:text-purple-300" /> Rescheduled
                                          </span>
                                        ) : null}
                                      </div>
                                    )}

                                    {/* Distinct banner marking the scheduled day for rescheduled classes */}
                                    {isRescheduled && rescheduledInfo && (
                                      <div className="mt-1 px-2 py-1 rounded-lg bg-purple-100 border border-purple-300 text-[10px] text-purple-900 dark:bg-purple-950/70 dark:border-purple-500/40 dark:text-purple-200 font-medium flex items-center gap-1.5 shadow-sm">
                                        <Clock className="w-3 h-3 text-purple-600 dark:text-purple-400 shrink-0" />
                                        <span className="truncate">
                                          <strong className="font-semibold">{rescheduledInfo.targetText}</strong>
                                        </span>
                                      </div>
                                    )}

                                    {/* Mark indicator on the newly scheduled class on the target day */}
                                    {!isRescheduled && event.notes && event.notes.startsWith("Rescheduled from") && (
                                      <div className="mt-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[9px] text-amber-800 dark:bg-neutral-800/80 dark:border-neutral-700/80 dark:text-amber-300/90 font-medium flex items-center gap-1">
                                        <Clock className="w-2.5 h-2.5 shrink-0 text-amber-600 dark:text-amber-400" />
                                        <span className="truncate">{event.notes.split(".")[0]}</span>
                                      </div>
                                    )}

                                    {/* Action buttons (hover) */}
                                    <div className="absolute bottom-1 right-1 flex gap-1 opacity-0 group-hover/item:opacity-100 transition-opacity">
                                      {event.meetingLink && (
                                        <a
                                          href={event.meetingLink}
                                          target="_blank"
                                          rel="noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          className="p-1 rounded bg-blue-100 hover:bg-blue-200 dark:bg-blue-500/30 dark:hover:bg-blue-500/50 transition-colors"
                                          title="Join Meeting"
                                        >
                                          <LinkIcon className="w-2.5 h-2.5 text-blue-700 dark:text-blue-300" />
                                        </a>
                                      )}
                                      {canEditSchedule(event) && (
                                        <>
                                          {event.status === "Completed" && (
                                            <button
                                              onClick={(e) => { e.stopPropagation(); openEdit(event); }}
                                              className="p-1 rounded bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-500/20 dark:hover:bg-emerald-500/30 transition-colors"
                                              title="View / Edit Attendance"
                                            >
                                              <Users className="w-2.5 h-2.5 text-emerald-700 dark:text-emerald-300" />
                                            </button>
                                          )}
                                          <button
                                            onClick={(e) => { e.stopPropagation(); openEdit(event); }}
                                            className="p-1 rounded bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/20 transition-colors"
                                            title={isTeacher ? "Add session notes / topic" : "Edit Class"}
                                          >
                                            <Edit2 className={`w-2.5 h-2.5 ${color.text}`} />
                                          </button>
                                          {!isTeacher && (
                                            <button
                                              onClick={(e) => { e.stopPropagation(); setDeleteConfirm(event._id); }}
                                              className="p-1 rounded bg-red-100 hover:bg-red-200 dark:bg-red-500/20 dark:hover:bg-red-500/40 transition-colors"
                                            >
                                              <Trash2 className="w-2.5 h-2.5 text-red-700 dark:text-red-300" />
                                            </button>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  </motion.div>
                                );
                              })}
                            </div>
                          ) : (
                            !isTeacher && hasWriteAccess && (
                              <div className="absolute inset-1 rounded-xl opacity-0 group-hover:opacity-100 transition-opacity border border-dashed border-neutral-700 flex items-center justify-center">
                                <Plus className="w-3.5 h-3.5 text-neutral-600" />
                              </div>
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      <AnimatePresence>
        {modal?.open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="bg-neutral-900 border border-neutral-700 rounded-2xl w-full max-w-lg shadow-2xl max-h-[92vh] flex flex-col overflow-hidden"
            >
              <div className="flex items-center justify-between p-4 sm:p-6 border-b border-neutral-800 bg-neutral-900/50 shrink-0">
                <div>
                  <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
                    {modal.mode === "edit" ? <><Edit2 className="w-5 h-5 text-amber-500" /> Edit Class Details</> : <><Plus className="w-5 h-5 text-amber-500" /> Schedule New Class</>}
                  </h2>
                  <p className="text-xs text-neutral-500 mt-1">Configure class details, timings, and meeting link.</p>
                </div>
                <button onClick={closeModal} className="p-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-400 hover:text-white rounded-xl transition-colors cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4 sm:space-y-6 flex-1 overflow-y-auto custom-scrollbar">
                {isTeacher ? (
                  <div className="p-4 bg-neutral-800/40 rounded-xl border border-neutral-800 space-y-3">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <span className="text-[10px] uppercase font-semibold text-neutral-500">Batch / Class</span>
                        <p className="text-sm font-medium text-white truncate">
                          {batches.find((b: Batch) => b._id === form.batch)?.name || "—"}
                        </p>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase font-semibold text-neutral-500">Default Subject</span>
                        <p className="text-sm font-medium text-neutral-400 truncate">
                          {batches.find((b: Batch) => b._id === form.batch)?.subject || "—"}
                        </p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4 border-t border-neutral-800/60 pt-2.5">
                      <div>
                        <span className="text-[10px] uppercase font-semibold text-neutral-500">Date</span>
                        <p className="text-sm font-medium text-white">
                          {form.date ? format(parseISO(form.date), "MMM d, yyyy") : "—"}
                        </p>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase font-semibold text-neutral-500">Time Slot</span>
                        <p className="text-sm font-medium text-white flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-amber-500" />
                          {form.startTime} – {form.endTime}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="space-y-4">
                      <h3 className="text-xs font-bold text-neutral-500 uppercase tracking-wider flex items-center gap-2 border-b border-neutral-800 pb-2">
                        <Info className="w-4 h-4" /> Assignment Details
                      </h3>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                        {/* Teacher */}
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-neutral-400 flex items-center gap-1.5">
                            <User className="w-3.5 h-3.5" /> Teacher
                          </label>
                          <div className="relative">
                            <select
                              required
                              value={form.teacher}
                              onChange={(e) => setForm({ ...form, teacher: e.target.value })}
                              className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2.5 text-sm text-white appearance-none focus:outline-none focus:border-amber-500 transition-colors"
                            >
                              <option value="">Select teacher...</option>
                              {teachers.map((t: Teacher) => (
                                <option key={t._id} value={t._id}>{t.name}</option>
                              ))}
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-500">
                              <ChevronRight className="w-4 h-4 rotate-90" />
                            </div>
                          </div>
                        </div>

                        {/* Batch */}
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-neutral-400 flex items-center gap-1.5">
                            <BookOpen className="w-3.5 h-3.5" /> Batch / Class
                          </label>
                          <div className="relative">
                            <select
                              required
                              value={form.batch}
                              onChange={(e) => {
                                const bId = e.target.value;
                                const selBatch = batches.find((b: Batch) => b._id === bId);
                                const teacherId = selBatch?.assignedTeacher ? (typeof selBatch.assignedTeacher === 'object' ? (selBatch.assignedTeacher as any)._id : selBatch.assignedTeacher) : form.teacher;
                                setForm({
                                  ...form,
                                  batch: bId,
                                  teacher: form.teacher || teacherId || "",
                                  meetingLink: form.meetingLink || selBatch?.meetingLink || ""
                                });
                              }}
                              className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2.5 text-sm text-white appearance-none focus:outline-none focus:border-amber-500 transition-colors"
                            >
                              <option value="">Select batch...</option>
                              {batches.map((b: Batch) => (
                                <option key={b._id} value={b._id}>{b.name} — {b.subject}</option>
                              ))}
                              {batches.length === 0 && (
                                <option disabled>No batches yet — create one first</option>
                              )}
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-500">
                              <ChevronRight className="w-4 h-4 rotate-90" />
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-4">
                      <h3 className="text-xs font-bold text-neutral-500 uppercase tracking-wider flex items-center gap-2 border-b border-neutral-800 pb-2">
                        <Clock className="w-4 h-4" /> Schedule Timing
                      </h3>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                        {/* Date */}
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-neutral-400 flex items-center gap-1.5">
                            <Calendar className="w-3.5 h-3.5" /> Date
                          </label>
                          <input
                            type="date"
                            required
                            value={form.date}
                            onChange={(e) => {
                              const newDate = e.target.value;
                              const todayStr = format(new Date(), "yyyy-MM-dd");
                              const isAfterToday = Boolean(newDate && newDate > todayStr);
                              const newStatus = isAfterToday && form.status === "Completed" ? "Scheduled" : form.status;
                              setForm({ ...form, date: newDate, status: newStatus });
                            }}
                            className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-500 transition-colors"
                          />
                        </div>

                        {/* Start Time */}
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-neutral-400">Start Time</label>
                          <input
                            type="time"
                            required
                            value={form.startTime}
                            onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                            className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-500 transition-colors"
                          />
                        </div>

                        {/* End Time */}
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-neutral-400">End Time</label>
                          <input
                            type="time"
                            required
                            value={form.endTime}
                            onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                            className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-500 transition-colors"
                          />
                        </div>

                        {modal.mode === "edit" &&
                          Boolean(form.batch) &&
                          !isTeacher &&
                          initialEditTiming &&
                          (form.startTime !== initialEditTiming.startTime || form.endTime !== initialEditTiming.endTime) && (
                          <div className="sm:col-span-3 mt-1 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-start gap-2.5">
                            <input
                              type="checkbox"
                              id="syncBatchTiming"
                              checked={form.syncBatchTiming ?? true}
                              onChange={(e) => setForm({ ...form, syncBatchTiming: e.target.checked })}
                              className="mt-0.5 rounded border-neutral-700 text-amber-500 focus:ring-amber-500 cursor-pointer"
                            />
                            <label htmlFor="syncBatchTiming" className="text-xs text-neutral-300 cursor-pointer select-none">
                              <span className="font-semibold text-white block">Sync new time with batch and all upcoming sessions</span>
                              <span className="text-[11px] text-neutral-400">Maintains one single source of truth: updates batch timing and synchronizes all upcoming classes on the calendar.</span>
                            </label>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}

                <div className="space-y-4">
                  <h3 className="text-xs font-bold text-neutral-500 uppercase tracking-wider flex items-center gap-2 border-b border-neutral-800 pb-2">
                    <AlignLeft className="w-4 h-4" /> Additional Details
                  </h3>

                  {/* Status (edit only) */}
                  {modal.mode === "edit" && (
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-neutral-400">Status</label>
                      <div className="relative">
                        <select
                          value={form.status}
                          onChange={(e) => {
                            const newStatus = e.target.value;
                            let newAttendance: any[] = [];
                            if (newStatus === "Completed") {
                              newAttendance = students.map((st: any) => {
                                const existing = form.attendance?.find((a: any) => (a.studentId?._id || a.studentId) === st._id);
                                return {
                                  studentId: st._id,
                                  isPresent: existing !== undefined ? existing.isPresent : true
                                };
                              });
                            }
                            if (newStatus !== "Completed" && formError) {
                              setFormError(null);
                            }
                            setForm({ ...form, status: newStatus, attendance: newAttendance });
                          }}
                          className={`w-full bg-neutral-800/50 border rounded-xl px-3 py-2.5 text-sm appearance-none focus:outline-none transition-colors ${form.status === "Scheduled" ? "text-amber-400 border-amber-500/30" :
                            form.status === "Completed" ? "text-emerald-400 border-emerald-500/30" :
                              form.status === "Cancelled" ? "text-red-400 border-red-500/30" :
                                form.status === "Rescheduled" ? "text-purple-400 border-purple-500/30" :
                                  "text-white border-neutral-700"
                            }`}
                        >
                          {STATUS_OPTIONS.map((s) => {
                            const todayStr = format(new Date(), "yyyy-MM-dd");
                            const formDateStr = form.date ? form.date.split("T")[0] : "";
                            const isAfterToday = Boolean(formDateStr && formDateStr > todayStr);
                            const isDisabled = isAfterToday && s === "Completed";
                            return (
                              <option key={s} value={s} disabled={isDisabled}>
                                {s}{isDisabled ? " (Only available for today or previous days)" : ""}
                              </option>
                            );
                          })}
                        </select>
                        <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-500">
                          <ChevronRight className="w-4 h-4 rotate-90" />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Cancellation / Reschedule Fields */}
                  {/* Cancellation Reason (Only reason, no date needed) */}
                  {form.status === "Cancelled" && (
                    <div className="p-4 bg-red-500/5 border border-red-500/20 rounded-xl space-y-3 mb-4">
                      <h4 className="text-xs font-bold text-red-400 uppercase tracking-wider flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4" /> Cancellation Reason
                      </h4>

                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-neutral-400">
                          Reason for Cancellation <span className="text-red-400">*</span>
                        </label>
                        <textarea
                          rows={3}
                          required
                          placeholder="Please provide the reason for cancellation (e.g. Student unwell, Teacher emergency, Exam week...)"
                          value={form.cancellationReason || ""}
                          onChange={(e) => setForm({ ...form, cancellationReason: e.target.value })}
                          className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-red-500 transition-colors placeholder:text-neutral-600 resize-none"
                        />
                      </div>
                    </div>
                  )}

                  {/* Reschedule Details (Date and time only when status is Rescheduled) */}
                  {form.status === "Rescheduled" && (
                    <div className="p-4 bg-purple-500/10 border border-purple-500/30 rounded-xl space-y-4 mb-4">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <h4 className="text-xs font-bold text-purple-300 uppercase tracking-wider flex items-center gap-2">
                          <Clock className="w-4 h-4 text-purple-400" /> Reschedule Details
                        </h4>
                        {form.rescheduleDate && (
                          <span className="text-[11px] font-semibold text-purple-200 bg-purple-500/20 px-2 py-0.5 rounded border border-purple-500/30">
                            Scheduled Day: {(() => {
                              try {
                                return format(parseISO(form.rescheduleDate), "EEEE, MMM d");
                              } catch {
                                return form.rescheduleDate;
                              }
                            })()}
                          </span>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-neutral-400">Reason (Optional)</label>
                        <input
                          type="text"
                          placeholder="e.g. Rescheduled on student's request..."
                          value={form.cancellationReason || ""}
                          onChange={(e) => setForm({ ...form, cancellationReason: e.target.value })}
                          className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500 transition-colors placeholder:text-neutral-600"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-neutral-400">Reschedule Date</label>
                          <input
                            type="date"
                            required
                            value={form.rescheduleDate || ""}
                            onChange={(e) => setForm({ ...form, rescheduleDate: e.target.value })}
                            className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500 transition-colors"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-neutral-400">Start Time</label>
                          <input
                            type="time"
                            required
                            value={form.rescheduleStartTime || ""}
                            onChange={(e) => setForm({ ...form, rescheduleStartTime: e.target.value })}
                            className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500 transition-colors"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-neutral-400">End Time</label>
                          <input
                            type="time"
                            required
                            value={form.rescheduleEndTime || ""}
                            onChange={(e) => setForm({ ...form, rescheduleEndTime: e.target.value })}
                            className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500 transition-colors"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Google Meet Link */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-neutral-400 flex items-center justify-between">
                      <span>Virtual Meeting Link</span>
                      <span className="text-[10px] text-neutral-600 uppercase">Optional</span>
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                        <LinkIcon className="h-4 w-4 text-blue-400" />
                      </div>
                      <input
                        type="url"
                        placeholder="e.g., https://meet.google.com/xxx-xxxx-xxx"
                        value={form.meetingLink}
                        onChange={(e) => setForm({ ...form, meetingLink: e.target.value })}
                        className="w-full bg-neutral-800/50 border border-neutral-700 rounded-xl pl-10 pr-3 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500 transition-colors placeholder:text-neutral-600"
                      />
                    </div>
                  </div>

                  {/* Extra Class Section */}
                  <div className="rounded-xl bg-purple-500/10 border border-purple-500/30 p-3.5 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-purple-500/20 text-purple-300 flex items-center justify-center">
                          <Sparkles className="w-4 h-4 text-purple-400" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-purple-200">Mark as Extra Class</p>
                          <p className="text-[11px] text-purple-300/70">Designate as an extra makeup / revision class for student</p>
                        </div>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(form.isExtraClass)}
                          onChange={(e) => setForm({ ...form, isExtraClass: e.target.checked })}
                          className="sr-only peer"
                        />
                        <div className="w-9 h-5 bg-neutral-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-['] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-purple-600"></div>
                      </label>
                    </div>

                    {Boolean(form.isExtraClass) && (
                      <div className="pt-2 border-t border-purple-500/20 space-y-3">
                        {/* Next Extra Class Date & Timing */}
                        <div className="p-2.5 rounded-xl bg-neutral-800/60 border border-neutral-700/60 space-y-2">
                          <label className="block text-xs font-semibold text-purple-200 flex items-center justify-between">
                            <span className="flex items-center gap-1.5">
                              <Calendar className="w-3.5 h-3.5 text-purple-400" />
                              <span>Student's Next Extra Class (Different Date)</span>
                            </span>
                            <span className="text-[10px] text-purple-400 font-normal">Optional</span>
                          </label>
                          <input
                            type="date"
                            value={form.nextExtraClassDate || ""}
                            onChange={(e) => setForm({ ...form, nextExtraClassDate: e.target.value })}
                            className="w-full bg-neutral-900 border border-neutral-700 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-purple-500 font-mono text-neutral-300"
                          />
                          <p className="text-[10px] text-purple-300/60">If the student has another extra class on a different date, mention it here to schedule and reflect in teacher performance.</p>

                          {form.nextExtraClassDate && (
                            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-neutral-700/40">
                              <div>
                                <span className="text-[10px] text-neutral-400 block mb-0.5">Next Start Time</span>
                                <input
                                  type="time"
                                  value={form.nextExtraClassStartTime || "09:00"}
                                  onChange={(e) => setForm({ ...form, nextExtraClassStartTime: e.target.value })}
                                  className="w-full bg-neutral-900 border border-neutral-700 rounded-xl px-2.5 py-1.5 text-xs text-white outline-none focus:border-purple-500 font-mono"
                                />
                              </div>
                              <div>
                                <span className="text-[10px] text-neutral-400 block mb-0.5">Next End Time</span>
                                <input
                                  type="time"
                                  value={form.nextExtraClassEndTime || "10:00"}
                                  onChange={(e) => setForm({ ...form, nextExtraClassEndTime: e.target.value })}
                                  className="w-full bg-neutral-900 border border-neutral-700 rounded-xl px-2.5 py-1.5 text-xs text-white outline-none focus:border-purple-500 font-mono"
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-purple-200 mb-1">
                            Reason / Focus for Extra Class
                          </label>
                          <input
                            type="text"
                            value={form.extraClassReason || ""}
                            onChange={(e) => setForm({ ...form, extraClassReason: e.target.value })}
                            placeholder="e.g. Doubt clearing, makeup class, exam revision"
                            className="w-full bg-neutral-800/60 border border-neutral-700 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-purple-500 placeholder:text-neutral-600"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Subject / Topic Covered */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-neutral-400 flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        <span>Subject / Topic Covered</span>
                        {(isTeacher || form.status === "Completed") && <span className="text-amber-500 font-bold">*</span>}
                      </span>
                      {isTeacher || form.status === "Completed" ? (
                        <span className="text-[10px] text-amber-500 font-semibold uppercase">Required</span>
                      ) : (
                        <span className="text-[10px] text-neutral-600 uppercase">Optional</span>
                      )}
                    </label>
                    <input
                      type="text"
                      required={isTeacher || form.status === "Completed"}
                      placeholder="e.g. Introduction to Variables, React Hooks..."
                      value={form.subject}
                      onChange={(e) => {
                        setForm({ ...form, subject: e.target.value });
                        if (formError) setFormError(null);
                      }}
                      className={`w-full bg-neutral-800/50 border rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none transition-colors placeholder:text-neutral-600 ${(isTeacher || form.status === "Completed") && !form.subject?.trim() && formError
                        ? "border-red-500 focus:border-red-500"
                        : "border-neutral-700 focus:border-amber-500"
                        }`}
                    />
                    {(isTeacher || form.status === "Completed") && !form.subject?.trim() && formError && (
                      <p className="text-[11px] text-red-400 flex items-center gap-1 mt-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Subject / Topic Covered is required to mark this class as Completed.
                      </p>
                    )}
                  </div>

                  {/* Completed Class Note */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-neutral-400 flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        Class Notes / Remarks
                        {form.status === "Completed" && <span className="text-amber-500 font-bold">*</span>}
                      </span>
                      {form.status === "Completed" ? (
                        <span className="text-[10px] text-amber-500 font-semibold uppercase">Required</span>
                      ) : (
                        <span className="text-[10px] text-neutral-600 uppercase">Optional</span>
                      )}
                    </label>
                    <textarea
                      rows={3}
                      required={form.status === "Completed"}
                      placeholder={
                        form.status === "Completed"
                          ? "Required: Describe what was taught, overall student performance, or any remarks..."
                          : "Describe what was taught, overall student performance, or any homework given..."
                      }
                      value={form.notes}
                      onChange={(e) => {
                        setForm({ ...form, notes: e.target.value });
                        if (formError) setFormError(null);
                      }}
                      className={`w-full bg-neutral-800/50 border rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none transition-colors placeholder:text-neutral-600 resize-none ${form.status === "Completed" && !form.notes?.trim() && formError
                        ? "border-red-500 focus:border-red-500"
                        : "border-neutral-700 focus:border-amber-500"
                        }`}
                    />
                    {form.status === "Completed" && !form.notes?.trim() && formError && (
                      <p className="text-[11px] text-red-400 flex items-center gap-1 mt-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Class Notes / Remarks are required to mark this class as Completed.
                      </p>
                    )}
                  </div>
                </div>

                {/* Attendance: ONLY visible when class is marked Completed */}
                {modal.mode === "edit" && activeStudents.length > 0 && form.status === "Completed" && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="pt-2 border-t border-neutral-800/80"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 mb-2.5">
                      <div>
                        <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                          Student Attendance
                        </label>
                        <p className="text-[11px] text-neutral-500 mt-0.5">
                          {form.date ? `Class Date: ${format(parseISO(form.date), "MMM d, yyyy")}` : "Class Date"} · Auto-marked Present (uncheck if student was absent)
                        </p>
                      </div>
                    </div>

                    <div className="max-h-48 overflow-y-auto space-y-2 pr-1 custom-scrollbar">
                      {activeStudents.map((student: any) => {
                        const existingRecord = form.attendance?.find((a: any) => (a.studentId?._id || a.studentId) === student._id);
                        const isPresent = existingRecord !== undefined ? existingRecord.isPresent : true;

                        return (
                          <label
                            key={student._id}
                            className={`flex items-center justify-between p-2.5 rounded-xl border cursor-pointer transition-all ${isPresent
                              ? "bg-emerald-500/10 border-emerald-500/30 hover:bg-emerald-500/15"
                              : "bg-red-500/5 border-red-500/20 opacity-90 hover:bg-red-500/10"
                              }`}
                          >
                            <div className="flex items-center gap-3">
                              <input
                                type="checkbox"
                                checked={isPresent}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  const currentAttendance = form.attendance || [];
                                  const newAttendance = currentAttendance.filter((a: any) => (a.studentId?._id || a.studentId) !== student._id);
                                  newAttendance.push({ studentId: student._id, isPresent: checked });
                                  setForm({ ...form, attendance: newAttendance });
                                }}
                                className="w-4 h-4 rounded border-neutral-600 text-emerald-500 focus:ring-emerald-500 focus:ring-offset-neutral-900 accent-emerald-500 cursor-pointer"
                              />
                              <div>
                                <span className="text-sm font-medium text-white block">{student.name}</span>
                                {student.mobileNumber && (
                                  <span className="text-[10px] text-neutral-500 block">{student.mobileNumber}</span>
                                )}
                              </div>
                            </div>
                            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${isPresent ? "text-emerald-400 bg-emerald-500/10" : "text-red-400 bg-red-500/10"
                              }`}>
                              {isPresent ? "Present" : "Absent"}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </motion.div>
                )}

                {/* Helpful hint when class is Scheduled */}
                {modal.mode === "edit" && activeStudents.length > 0 && form.status === "Scheduled" && (
                  <div className="text-[11px] text-neutral-400 flex items-center gap-2 pt-2 border-t border-neutral-800/80 bg-neutral-900/40 p-2.5 rounded-xl border border-neutral-800">
                    <Info className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>Student attendance will be visible and recorded when the class is marked as <strong className="text-emerald-400">Completed</strong>.</span>
                  </div>
                )}

                {/* Validation or API Error */}
                {(formError || apiError) && (
                  <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <p>{formError || apiError?.response?.data?.message || "Something went wrong"}</p>
                  </div>
                )}

                <div className="flex gap-3 pt-4 border-t border-neutral-800">
                  <button
                    type="button"
                    onClick={closeModal}
                    className="flex-1 py-2.5 rounded-xl border border-neutral-700 text-neutral-300 hover:bg-neutral-800 transition-colors text-sm font-medium"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isPending}
                    className="flex-1 py-2.5 rounded-xl brand-gradient text-black font-semibold hover:opacity-90 transition-opacity text-sm disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {isPending ? (
                      <><div className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" /> Saving...</>
                    ) : modal.mode === "edit" ? (
                      isTeacher ? (
                        <><Edit2 className="w-4 h-4" /> Save Class Details</>
                      ) : (
                        <><Edit2 className="w-4 h-4" /> Update Class</>
                      )
                    ) : (
                      <><Plus className="w-4 h-4" /> Schedule Class</>
                    )}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirm Dialog */}
      <DeleteConfirmModal
        isOpen={!!deleteConfirm}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => {
          if (deleteConfirm) deleteSchedule.mutate(deleteConfirm);
        }}
        title="Delete Class Schedule"
        message="Are you sure you want to delete this item? This action cannot be undone."
        isLoading={deleteSchedule.isPending}
      />

      <SuccessToast message={successMessage} onClose={() => setSuccessMessage(null)} />
    </div>
  );
}
