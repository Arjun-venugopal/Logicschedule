import { formatTime12h, computeEndTime } from "./utils";

export interface SlotTiming {
  startTime: string;
  endTime: string;
}

export interface SchedulePreviewItem {
  classNumber: number;
  dateStr: string; // YYYY-MM-DD
  displayDate: string; // "Mon, 02 Nov 2026"
  dayOfWeek: string; // "Monday"
  startTime: string;
  endTime: string;
  formattedTime: string; // "2:00 PM – 3:00 PM"
  status: "Completed" | "Scheduled";
  teacherName?: string;
  isToday: boolean;
  isPast: boolean;
}

export interface ClassProgressCalculation {
  scenario: "none" | "past" | "today" | "future";
  isManualCompletedRequired: boolean;
  todayStr: string;
  currentMinutes: number;
  autoCompletedCount: number;
  effectiveCompletedCount: number;
  totalClasses: number;
  remainingClasses: number | "Ongoing";
  formattedStartDate: string;
  schedulePreview: SchedulePreviewItem[];
  validationError: string | null;
  statusHint: string;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Returns current date and time in Asia/Kolkata (IST).
 */
export function getKolkataNowDetails(): {
  todayStr: string;
  currentMinutes: number;
  now: Date;
} {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  let year = "",
    month = "",
    day = "",
    hour = "0",
    minute = "0";
  for (const p of parts) {
    if (p.type === "year") year = p.value;
    else if (p.type === "month") month = p.value;
    else if (p.type === "day") day = p.value;
    else if (p.type === "hour") hour = p.value;
    else if (p.type === "minute") minute = p.value;
  }
  const h = parseInt(hour, 10) % 24;
  const m = parseInt(minute, 10);
  return {
    todayStr: `${year}-${month}-${day}`,
    currentMinutes: (isNaN(h) ? 0 : h) * 60 + (isNaN(m) ? 0 : m),
    now,
  };
}

/**
 * Parse "HH:mm" into total minutes from midnight (0..1439).
 */
export function parseTimeToMinutes(timeStr?: string): number {
  if (!timeStr) return 0;
  const [hStr, mStr] = timeStr.split(":");
  const h = parseInt(hStr, 10);
  const m = parseInt(mStr || "0", 10);
  if (isNaN(h)) return 0;
  return (h % 24) * 60 + (isNaN(m) ? 0 : m);
}

/**
 * Format a Date object into "Mon, 02 Nov 2026".
 */
export function formatDisplayDate(dateObj: Date): string {
  try {
    return dateObj.toLocaleDateString("en-US", {
      timeZone: "UTC",
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

/**
 * Intelligent class progress and calendar schedule calculator.
 * Evaluates Start Date against current date in Asia/Kolkata (IST),
 * handles Scenarios A, B, and C, calculates remaining classes, and
 * generates a calendar schedule preview starting strictly from Start Date.
 */
export function calculateBatchProgressAndSchedule(params: {
  startDate?: string;
  days: string[];
  timeMode?: "same" | "different";
  dayTimings?: Record<string, { startTime: string; endTime: string }>;
  fallbackStartTime?: string;
  fallbackEndTime?: string;
  numberOfSessions?: number | string | null;
  preCompletedClassesInput?: number | string | null;
  existingCompletedCount?: number;
  isEditing?: boolean;
  isRestarted?: boolean;
}): ClassProgressCalculation {
  const {
    startDate,
    days = [],
    timeMode = "different",
    dayTimings = {},
    fallbackStartTime = "09:00",
    fallbackEndTime = "10:00",
    numberOfSessions,
    preCompletedClassesInput,
    existingCompletedCount = 0,
    isEditing = false,
    isRestarted = false,
  } = params;

  const kolkata = getKolkataNowDetails();
  const cleanStartDate = startDate ? startDate.split("T")[0] : "";

  let scenario: "none" | "past" | "today" | "future" = "none";
  if (cleanStartDate) {
    if (cleanStartDate > kolkata.todayStr) scenario = "future";
    else if (cleanStartDate === kolkata.todayStr) scenario = "today";
    else scenario = "past";
  }

  const isManualCompletedRequired = scenario === "past" && !isRestarted;

  const totalClasses =
    numberOfSessions !== "" && numberOfSessions !== null && numberOfSessions !== undefined
      ? Math.max(0, Math.floor(Number(numberOfSessions) || 0))
      : 0;

  // Determine slot timing helper (respects timeMode: "same" strictly uses fallbackStartTime/EndTime)
  const getSlotTiming = (dayName: string): { startTime: string; endTime: string } => {
    if (timeMode !== "same") {
      const custom = dayTimings[dayName] || dayTimings[dayName.toLowerCase()];
      if (custom?.startTime) {
        return {
          startTime: custom.startTime,
          endTime: custom.endTime || computeEndTime(custom.startTime, 60),
        };
      }
    }
    const s = fallbackStartTime || "09:00";
    const e = fallbackEndTime || computeEndTime(s, 60);
    return { startTime: s, endTime: e };
  };

  // Scenario A: Auto completed calculation for today
  let autoCompletedCount = 0;
  if (scenario === "today" && !isRestarted) {
    const todayParts = kolkata.todayStr.split("-").map(Number);
    const todayUtc = new Date(Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2], 12, 0, 0));
    const dayNames = DAY_NAMES;
    const todayDayName = dayNames[todayUtc.getUTCDay()];

    if (days.includes(todayDayName)) {
      const timing = getSlotTiming(todayDayName);
      const slotMins = parseTimeToMinutes(timing.startTime);
      if (kolkata.currentMinutes >= slotMins) {
        autoCompletedCount = 1; // Today's class time has already passed
      }
    }
  }

  // Effective completed count
  let effectiveCompletedCount = 0;
  let validationError: string | null = null;
  let statusHint = "";

  const hasExplicitPreCompleted =
    preCompletedClassesInput !== "" &&
    preCompletedClassesInput !== null &&
    preCompletedClassesInput !== undefined;

  if (isRestarted) {
    if (hasExplicitPreCompleted) {
      const numVal = Number(preCompletedClassesInput);
      if (isNaN(numVal) || numVal < 0 || !Number.isInteger(numVal)) {
        validationError = "Total Completed Classes must be a whole number (0 or greater).";
        effectiveCompletedCount = existingCompletedCount || 0;
      } else if (totalClasses > 0 && numVal > totalClasses) {
        validationError = `Total Completed Classes cannot exceed total classes (${totalClasses}).`;
        effectiveCompletedCount = numVal;
      } else {
        effectiveCompletedCount = numVal;
      }
    } else {
      effectiveCompletedCount = Math.min(existingCompletedCount || 0, totalClasses || Infinity);
    }
    statusHint = "Restarted schedule — prior completed classes are preserved and remaining classes begin from the selected Start/Restart Date.";
  } else if (scenario === "future") {
    effectiveCompletedCount = isEditing ? Math.min(existingCompletedCount, totalClasses || Infinity) : 0;
    statusHint = effectiveCompletedCount > 0
      ? "Prior completed classes preserved — remaining classes start in the future."
      : "Batch starts in the future — completed classes default to 0.";
  } else if (scenario === "today") {
    effectiveCompletedCount = Math.max(existingCompletedCount, autoCompletedCount);
    if (autoCompletedCount > 0) {
      statusHint = "Batch starts today — today's scheduled class time has passed and is counted as completed.";
    } else {
      statusHint = "Batch starts today — today's scheduled class is upcoming.";
    }
  } else if (scenario === "past") {
    statusHint = "Batch start date is in the past. Specify completed classes.";
    if (!hasExplicitPreCompleted) {
      validationError = "Total Completed Classes is required when Start Date is in the past.";
      effectiveCompletedCount = existingCompletedCount || 0;
    } else {
      const numVal = Number(preCompletedClassesInput);
      if (isNaN(numVal) || numVal < 0 || !Number.isInteger(numVal)) {
        validationError = "Total Completed Classes must be a whole number (0 or greater).";
        effectiveCompletedCount = 0;
      } else if (totalClasses > 0 && numVal > totalClasses) {
        validationError = `Total Completed Classes cannot exceed total classes (${totalClasses}).`;
        effectiveCompletedCount = numVal;
      } else {
        effectiveCompletedCount = numVal;
      }
    }
  }

  const remainingClasses: number | "Ongoing" =
    totalClasses > 0 ? Math.max(0, totalClasses - effectiveCompletedCount) : "Ongoing";

  // Formatted Start Date
  let formattedStartDate = "";
  if (cleanStartDate) {
    const [y, m, d] = cleanStartDate.split("-").map(Number);
    if (y && m && d) {
      formattedStartDate = formatDisplayDate(new Date(Date.UTC(y, m - 1, d, 12, 0, 0)));
    }
  }

  // Generate Schedule Preview (strictly starting from cleanStartDate forward, matching backend 1:1)
  const schedulePreview: SchedulePreviewItem[] = [];
  const isContinuationSchedule =
    Boolean(isRestarted) ||
    (Boolean(isEditing) && effectiveCompletedCount > 0 && (scenario === "future" || scenario === "today"));

  if (cleanStartDate && days.length > 0) {
    const [sy, sm, sd] = cleanStartDate.split("-").map(Number);
    const [ty, tm, td] = kolkata.todayStr.split("-").map(Number);
    if (sy && sm && sd && ty && tm && td) {
      const startCursor = new Date(Date.UTC(sy, sm - 1, sd, 12, 0, 0));
      const todayCursorUtc = new Date(Date.UTC(ty, tm - 1, td, 12, 0, 0));
      const neededCompleted = isContinuationSchedule ? 0 : effectiveCompletedCount;

      const completedDateKeys = new Set<string>();
      const forwardCompleted: SchedulePreviewItem[] = [];

      // Step 1: Collect completed sessions from past Start Date up to Today
      if (neededCompleted > 0 && startCursor.getTime() <= todayCursorUtc.getTime()) {
        const pastCursor = new Date(startCursor.getTime());
        let pastScanned = 0;
        while (pastScanned < 450 && forwardCompleted.length < neededCompleted) {
          const cy = pastCursor.getUTCFullYear();
          const cm = String(pastCursor.getUTCMonth() + 1).padStart(2, "0");
          const cd = String(pastCursor.getUTCDate()).padStart(2, "0");
          const dateStr = `${cy}-${cm}-${cd}`;
          if (dateStr > kolkata.todayStr) break;

          const dayOfWeek = DAY_NAMES[pastCursor.getUTCDay()];
          if (days.includes(dayOfWeek)) {
            const timing = getSlotTiming(dayOfWeek);
            const slotMins = parseTimeToMinutes(timing.startTime);
            const isToday = dateStr === kolkata.todayStr;
            const isPast = dateStr < kolkata.todayStr;
            const isSlotPastOrNow = isPast || (isToday && kolkata.currentMinutes >= slotMins);

            if (isSlotPastOrNow) {
              completedDateKeys.add(dateStr);
              forwardCompleted.push({
                classNumber: 0,
                dateStr,
                displayDate: formatDisplayDate(pastCursor),
                dayOfWeek,
                startTime: timing.startTime,
                endTime: timing.endTime,
                formattedTime: `${formatTime12h(timing.startTime)} – ${formatTime12h(timing.endTime)}`,
                status: "Completed",
                isToday,
                isPast,
              });
            }
          }
          pastCursor.setUTCDate(pastCursor.getUTCDate() + 1);
          pastScanned++;
        }
      }

      // If Start Date didn't leave enough past class days before Today for all completed classes,
      // backfill remaining completed classes chronologically stepping backward along selected days.
      const backfilledCompleted: SchedulePreviewItem[] = [];
      const remainingToBackfill = neededCompleted - forwardCompleted.length;
      if (remainingToBackfill > 0) {
        const backCursor = new Date(Math.min(startCursor.getTime(), todayCursorUtc.getTime()));
        backCursor.setUTCDate(backCursor.getUTCDate() - 1);
        let backScanned = 0;
        while (backScanned < 450 && backfilledCompleted.length < remainingToBackfill) {
          const dayOfWeek = DAY_NAMES[backCursor.getUTCDay()];
          if (days.includes(dayOfWeek)) {
            const cy = backCursor.getUTCFullYear();
            const cm = String(backCursor.getUTCMonth() + 1).padStart(2, "0");
            const cd = String(backCursor.getUTCDate()).padStart(2, "0");
            const dateStr = `${cy}-${cm}-${cd}`;
            if (!completedDateKeys.has(dateStr)) {
              completedDateKeys.add(dateStr);
              const timing = getSlotTiming(dayOfWeek);
              backfilledCompleted.push({
                classNumber: 0,
                dateStr,
                displayDate: formatDisplayDate(backCursor),
                dayOfWeek,
                startTime: timing.startTime,
                endTime: timing.endTime,
                formattedTime: `${formatTime12h(timing.startTime)} – ${formatTime12h(timing.endTime)}`,
                status: "Completed",
                isToday: false,
                isPast: true,
              });
            }
          }
          backCursor.setUTCDate(backCursor.getUTCDate() - 1);
          backScanned++;
        }
      }

      const orderedCompleted = [...backfilledCompleted.reverse(), ...forwardCompleted];
      orderedCompleted.forEach((item, idx) => {
        schedulePreview.push({ ...item, classNumber: idx + 1 });
      });

      // Step 2: Generate Upcoming Scheduled sessions from max(Start Date, Today) forward
      const effectiveCompletedBase = isContinuationSchedule
        ? effectiveCompletedCount
        : Math.max(effectiveCompletedCount, orderedCompleted.length);
      const remainingUpcomingTarget =
        totalClasses > 0 ? Math.max(0, totalClasses - effectiveCompletedBase) : 15;

      const cursor = new Date(Math.max(startCursor.getTime(), todayCursorUtc.getTime()));
      let upcomingGenerated = 0;
      let daysScanned = 0;

      while (daysScanned < 450 && upcomingGenerated < remainingUpcomingTarget) {
        if (totalClasses > 0 && effectiveCompletedBase + upcomingGenerated >= totalClasses) {
          break;
        }

        const cy = cursor.getUTCFullYear();
        const cm = String(cursor.getUTCMonth() + 1).padStart(2, "0");
        const cd = String(cursor.getUTCDate()).padStart(2, "0");
        const dateStr = `${cy}-${cm}-${cd}`;
        const dayOfWeek = DAY_NAMES[cursor.getUTCDay()];

        if (days.includes(dayOfWeek) && !completedDateKeys.has(dateStr)) {
          const timing = getSlotTiming(dayOfWeek);
          const classNum = effectiveCompletedBase + upcomingGenerated + 1;
          upcomingGenerated++;
          schedulePreview.push({
            classNumber: classNum,
            dateStr,
            displayDate: formatDisplayDate(cursor),
            dayOfWeek,
            startTime: timing.startTime,
            endTime: timing.endTime,
            formattedTime: `${formatTime12h(timing.startTime)} – ${formatTime12h(timing.endTime)}`,
            status: "Scheduled",
            isToday: dateStr === kolkata.todayStr,
            isPast: dateStr < kolkata.todayStr,
          });
        }

        cursor.setUTCDate(cursor.getUTCDate() + 1);
        daysScanned++;
      }
    }
  }

  return {
    scenario,
    isManualCompletedRequired,
    todayStr: kolkata.todayStr,
    currentMinutes: kolkata.currentMinutes,
    autoCompletedCount,
    effectiveCompletedCount,
    totalClasses,
    remainingClasses,
    formattedStartDate,
    schedulePreview,
    validationError,
    statusHint,
  };
}

