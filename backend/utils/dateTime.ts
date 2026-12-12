/**
 * Pure Domain Utilities for Asia/Kolkata Date/Time Normalization,
 * Regex Escaping, Level Parsing, and Duty-Status Evaluation.
 */

export const DAY_INDEX: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
  thursday: 4, friday: 5, saturday: 6,
  Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3,
  Thursday: 4, Friday: 5, Saturday: 6,
};

export function toIdString(val: any): string {
  if (!val) return '';
  if (typeof val === 'object') {
    return val._id ? String(val._id) : (val.id ? String(val.id) : String(val));
  }
  return String(val);
}

export function escapeRegex(str: string): string {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractLevel(text?: string, fallback = 'Level 1'): string {
  if (!text) return fallback;
  const match = text.match(/level\s*[-]?\s*(\d+)/i) || text.match(/lvl\s*[-]?\s*(\d+)/i);
  return match ? `Level ${match[1]}` : fallback;
}

export function extractLevelNumber(text?: string): number | null {
  if (!text) return null;
  const match = text.match(/level\s*[-]?\s*(\d+)/i) || text.match(/lvl\s*[-]?\s*(\d+)/i);
  if (!match) return null;
  const parsed = parseInt(match[1], 10);
  return isNaN(parsed) ? null : parsed;
}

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

export function toKolkataDateString(dateVal: any): string {
  if (!dateVal) return '';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function toKolkataMonthKey(dateVal: any): string {
  const dStr = toKolkataDateString(dateVal);
  return dStr ? dStr.substring(0, 7) : '';
}

export function getKolkataYearMonth(dateInput?: Date | string | null): {
  year: number;
  month: number;
  dateStr: string;
  monthKey: string;
} | null {
  const dateStr = toKolkataDateString(dateInput);
  if (!dateStr) return null;
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1]) return null;
  return {
    year: parts[0],
    month: parts[1],
    dateStr,
    monthKey: dateStr.substring(0, 7),
  };
}

export function getKolkataNow(): { todayStr: string; currentTotalMinutes: number; now: Date } {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  let year = '', month = '', day = '', hour = '0', minute = '0';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'hour') hour = part.value;
    else if (part.type === 'minute') minute = part.value;
  }
  const h = Number(hour) % 24;
  const m = Number(minute);
  return {
    todayStr: `${year}-${month}-${day}`,
    currentTotalMinutes: h * 60 + m,
    now,
  };
}

export function formatDateToYYYYMMDD(dateVal: Date | string): string {
  if (!dateVal) return getKolkataNow().todayStr;
  if (typeof dateVal === 'string') {
    return dateVal.split('T')[0];
  }
  if (dateVal instanceof Date) {
    if (isNaN(dateVal.getTime())) return '';
    if (dateVal.getUTCHours() === 0 && dateVal.getUTCMinutes() === 0 && dateVal.getUTCSeconds() === 0) {
      const y = dateVal.getUTCFullYear();
      const m = String(dateVal.getUTCMonth() + 1).padStart(2, '0');
      const d = String(dateVal.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dateVal);
  }
  return '';
}

export function getTeacherStatusForDate(teacher: any, dateVal: Date | string): { status: string; reason?: string } {
  const dateStr = formatDateToYYYYMMDD(dateVal);
  if (teacher?.dutyStatusSchedule && Array.isArray(teacher.dutyStatusSchedule)) {
    const activeEntry = teacher.dutyStatusSchedule.find((item: any) => {
      const start = formatDateToYYYYMMDD(item.startDate);
      const end = formatDateToYYYYMMDD(item.endDate || item.startDate);
      return dateStr >= start && dateStr <= end;
    });
    if (activeEntry) {
      return { status: activeEntry.status, reason: activeEntry.reason };
    }
  }
  return { status: teacher.status || 'Available' };
}
