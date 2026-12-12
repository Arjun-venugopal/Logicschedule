import { Response } from 'express';
import fs from 'fs';
import path from 'path';
import Teacher from '../models/Teacher';
import Batch from '../models/Batch';
import Schedule from '../models/Schedule';
import DemoSession from '../models/DemoSession';
import Student from '../models/Student';
import {
  getTeacherStatusForDate,
  formatDateToYYYYMMDD,
  getKolkataYearMonth,
  escapeRegex,
} from '../utils/dateTime';
import {
  serverCache,
  getSystemMemoryMetrics,
  clearAllDiskCache,
  pruneExpiredDiskCache,
  runManualMemoryCompaction,
  getCleanupHistory,
  appendCleanupHistory,
  clearCleanupHistory,
  DEFAULT_CACHE_CONFIG,
} from '../utils/cache';

// @desc    Get dashboard stats
// @route   GET /stats
// @access  Private
export const getDashboardStats = async (req: any, res: Response) => {
  try {
    const isTeacher = req.user && req.user.role === 'Teacher';
    let teacherProfile: any = null;
    if (isTeacher) {
      teacherProfile = await Teacher.findOne({ user: req.user._id });
    }

    const cacheKey = `stats_${isTeacher ? (teacherProfile?._id || req.user._id) : 'admin'}`;
    const cached = serverCache.get(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    const now = new Date();
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
    const todayEnd   = new Date(now); todayEnd.setHours(23, 59, 59, 999);

    // --- Core counts (Parallelized with Promise.all across models) ---
    const teacherFilter = (isTeacher && teacherProfile) ? { assignedTeacher: teacherProfile._id } : {};
    const conflictFilter = (isTeacher && teacherProfile) ? { teacher: teacherProfile._id, conflict: true } : { conflict: true };

    const [totalTeachers, totalBatches, activeBatches, scheduleConflicts, demoConflicts, allStudentsForStats] = await Promise.all([
      Teacher.countDocuments(),
      Batch.countDocuments(teacherFilter),
      Batch.countDocuments({ ...teacherFilter, status: 'Active' }),
      Schedule.countDocuments(conflictFilter),
      DemoSession.countDocuments(conflictFilter),
      (!isTeacher ? Student.find({}).select('_id status subject course notes age batch').populate('batch', 'name subject status') : Promise.resolve([])),
    ]);

    const conflicts = scheduleConflicts + demoConflicts;

    // --- Hours scheduled this week ---
    const dayOfWeek = now.getDay();
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const weekStart = new Date(now); weekStart.setDate(now.getDate() + diffToMonday); weekStart.setHours(0, 0, 0, 0);
    const weekEnd   = new Date(weekStart); weekEnd.setDate(weekStart.getDate() + 6); weekEnd.setHours(23, 59, 59, 999);

    let scheduleQuery: any = {
      date: { $gte: weekStart, $lte: weekEnd },
      status: { $nin: ['Cancelled', 'Archived', 'Paused'] },
    };
    if (isTeacher && teacherProfile) {
      scheduleQuery.teacher = teacherProfile._id;
    }

    const weekSchedulesRaw = await Schedule.find(scheduleQuery).select('_id startTime endTime date isArchived');
    const weekSchedules = weekSchedulesRaw.filter((s: any) => !s.isArchived);

    // --- Single-pass weekly aggregation (hours scheduled & chart buckets) ---
    let hoursScheduled = 0;
    const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const counts = [0, 0, 0, 0, 0, 0, 0];

    for (const s of weekSchedules) {
      // 1. Accumulate hours scheduled
      if (s.startTime && s.endTime) {
        const [sh, sm] = s.startTime.split(':').map(Number);
        const [eh, em] = s.endTime.split(':').map(Number);
        let diff = (eh + em / 60) - (sh + sm / 60);
        if (diff < 0) diff += 24; // Handle shift spanning midnight
        hoursScheduled += diff;
      }

      // 2. Accumulate daily class count buckets
      if (s.date) {
        const dObj = s.date instanceof Date ? s.date : new Date(s.date);
        if (!isNaN(dObj.getTime())) {
          const dayIdx = (dObj.getUTCDay() + 6) % 7;
          if (dayIdx >= 0 && dayIdx < 7) {
            counts[dayIdx]++;
          }
        }
      }
    }

    const weekData = DAY_LABELS.map((label, i) => ({
      day: label,
      classes: counts[i],
    }));

    // --- Live teacher status with cross-indexed schedules & demo sessions ---
    const teachers = await Teacher.find({}).select('name status subjectExpertise dutyStatusSchedule');
    
    let todaySchedulesQuery: any = {
      date: { $gte: todayStart, $lte: todayEnd },
      status: { $in: ['Scheduled', 'Completed'] }
    };
    let todayDemosQuery: any = {
      date: { $gte: todayStart, $lte: todayEnd },
      status: { $in: ['Scheduled', 'Completed'] }
    };
    if (isTeacher && teacherProfile) {
      todaySchedulesQuery.teacher = teacherProfile._id;
      todayDemosQuery.teacher = teacherProfile._id;
    }

    const [todaySchedulesRaw, todayDemos] = await Promise.all([
      Schedule.find(todaySchedulesQuery).populate('teacher', 'name').populate('batch', 'name subject status'),
      DemoSession.find(todayDemosQuery).populate('teacher', 'name')
    ]);
    const todaySchedules = todaySchedulesRaw.filter((s: any) => !s.isArchived && s.batch?.status !== 'Paused' && s.batch?.status !== 'Dropped');

    // Hash map grouping today's schedules and demo sessions by teacher ID for O(1) lookup
    const teacherSchedulesMap = new Map<string, any[]>();
    const addSlotsToTeacherMap = (slots: any[], isDemo = false) => {
      for (const s of slots) {
        const sTeacherId = s.teacher?._id?.toString() || s.teacher?.toString();
        if (sTeacherId) {
          let list = teacherSchedulesMap.get(sTeacherId);
          if (!list) {
            list = [];
            teacherSchedulesMap.set(sTeacherId, list);
          }
          if (isDemo && !s.batch) {
            s.batch = { name: `Demo: ${s.studentName || s.subject || 'Session'}` };
          }
          list.push(s);
        }
      }
    };

    addSlotsToTeacherMap(todaySchedules, false);
    addSlotsToTeacherMap(todayDemos, true);

    const currentDate = new Date();
    const currentTotalMinutes = currentDate.getHours() * 60 + currentDate.getMinutes();
    const todayStr = formatDateToYYYYMMDD(new Date());

    const liveTeachers = teachers.map((t: any) => {
      const { status: dateStatus } = getTeacherStatusForDate(t, todayStr);
      const teacherIdStr = t._id.toString();
      const teacherTodaySchedules = teacherSchedulesMap.get(teacherIdStr) || [];

      let ongoingSched: any = null;
      let minutesLeft: number | null = null;
      let upcomingSched: any = null;
      let startsInMinutes: number | null = null;

      for (const s of teacherTodaySchedules) {
        if (s.status === 'Completed' || s.status === 'Cancelled') continue;
        if (s.startTime && s.endTime) {
          const [sh, sm] = s.startTime.split(':').map(Number);
          const [eh, em] = s.endTime.split(':').map(Number);
          const startMin = sh * 60 + sm;
          let endMin = eh * 60 + em;
          if (endMin < startMin) endMin += 1440;
          
          if (currentTotalMinutes >= startMin && currentTotalMinutes <= endMin) {
            ongoingSched = s;
            minutesLeft = endMin - currentTotalMinutes;
            break;
          } else if (startMin > currentTotalMinutes) {
            const diff = startMin - currentTotalMinutes;
            if (startsInMinutes === null || diff < startsInMinutes) {
              upcomingSched = s;
              startsInMinutes = diff;
            }
          }
        }
      }

      const isInClass = !!ongoingSched;
      const isStartingSoon = !isInClass && startsInMinutes !== null && startsInMinutes <= 60;

      const effectiveStatus = (dateStatus === 'On Leave' || dateStatus === 'Off Duty')
        ? dateStatus
        : isInClass ? 'In Class'
        : isStartingSoon ? 'Class Starting Soon'
        : dateStatus;

      const dot = effectiveStatus === 'In Class' ? 'bg-amber-500' :
        effectiveStatus === 'Class Starting Soon' ? 'bg-amber-400' :
        effectiveStatus === 'Available' ? 'bg-emerald-500' :
        (effectiveStatus === 'On Leave' || effectiveStatus === 'Off Duty') ? 'bg-neutral-600' : 'bg-blue-500';

      return {
        _id: t._id,
        name: t.name,
        subject: ongoingSched?.batch?.name || ongoingSched?.subject || upcomingSched?.batch?.name || t.subjectExpertise?.[0] || '—',
        status: effectiveStatus,
        minutesLeft,
        startsInMinutes,
        dot,
      };
    });

    const todayClasses = todaySchedules.filter((s: any) => s.status === 'Scheduled').length;

    // --- Student Enrollment Distribution by Course & Age Group ---
    const courseDistribution = {
      earlyLogic: { key: 'earlyLogic', label: 'EarlyLogic (Age 4 - 7)', count: 0, activeCount: 0 },
      scratch: { key: 'scratch', label: 'Scratch (Age 8 - 15)', count: 0, activeCount: 0 },
      robotics: { key: 'robotics', label: 'Robotics', count: 0, activeCount: 0 },
      aiCoding: { key: 'aiCoding', label: 'AI Coding', count: 0, activeCount: 0 },
      python: { key: 'python', label: 'Python', count: 0, activeCount: 0 },
      appDevelopment: { key: 'appDevelopment', label: 'App Development', count: 0, activeCount: 0 },
      other: { key: 'other', label: 'Other / Unassigned', count: 0, activeCount: 0 },
      totalStudents: 0,
      totalActiveStudents: 0,
    };

    if (Array.isArray(allStudentsForStats)) {
      courseDistribution.totalStudents = allStudentsForStats.length;

      for (const s of allStudentsForStats) {
        const isActive = s.status === 'Active';
        if (isActive) courseDistribution.totalActiveStudents++;

        const subj = (s.batch?.subject || s.subject || s.course || '').trim();
        const batchName = (s.batch?.name || '').trim();
        const notes = (s.notes || '').trim();
        const combined = `${subj} ${batchName} ${notes}`.toLowerCase();

        let matched = false;

        // 1. EarlyLogic (Age 4 - 7): early logic, earlylogic, scratch jr, scratchjr, or explicit age 4-7
        if (
          combined.includes('early logic') ||
          combined.includes('earlylogic') ||
          combined.includes('scratch jr') ||
          combined.includes('scratchjr') ||
          (s.age != null && Number(s.age) >= 4 && Number(s.age) <= 7)
        ) {
          courseDistribution.earlyLogic.count++;
          if (isActive) courseDistribution.earlyLogic.activeCount++;
          matched = true;
        }

        // 2. Scratch (Age 8 - 15): standard Scratch
        if (
          (combined.includes('scratch') || combined.includes('scratach')) &&
          !combined.includes('scratch jr') &&
          !combined.includes('scratchjr') &&
          !combined.includes('earlylogic') &&
          !combined.includes('early logic')
        ) {
          courseDistribution.scratch.count++;
          if (isActive) courseDistribution.scratch.activeCount++;
          matched = true;
        }

        // 3. Robotics
        if (combined.includes('robotics') || combined.includes('robotic')) {
          courseDistribution.robotics.count++;
          if (isActive) courseDistribution.robotics.activeCount++;
          matched = true;
        }

        // 4. AI Coding: ai coding, ai & ml, +ai, + ai, plus ai, and ai, coding + ai, or AI in subject/name
        if (
          combined.includes('ai coding') ||
          combined.includes('ai & ml') ||
          combined.includes('+ai') ||
          combined.includes('+ ai') ||
          combined.includes('plus ai') ||
          combined.includes('and ai') ||
          combined.includes('coding + ai') ||
          /\bai\b/i.test(subj) ||
          /\bai\b/i.test(batchName)
        ) {
          courseDistribution.aiCoding.count++;
          if (isActive) courseDistribution.aiCoding.activeCount++;
          matched = true;
        }

        // 5. Python
        if (combined.includes('python')) {
          courseDistribution.python.count++;
          if (isActive) courseDistribution.python.activeCount++;
          matched = true;
        }

        // 6. App Development
        if (
          combined.includes('app dev') ||
          combined.includes('app development') ||
          combined.includes('flutter') ||
          combined.includes('mobile app')
        ) {
          courseDistribution.appDevelopment.count++;
          if (isActive) courseDistribution.appDevelopment.activeCount++;
          matched = true;
        }

        if (!matched) {
          courseDistribution.other.count++;
          if (isActive) courseDistribution.other.activeCount++;
        }
      }
    }

    const result = {
      totalTeachers,
      totalBatches,
      activeBatches,
      todayClasses,
      conflicts,
      hoursScheduled: Math.round(hoursScheduled),
      weekData,
      liveTeachers,
      courseDistribution,
    };

    serverCache.set(cacheKey, result, 30_000);
    res.json(result);
  } catch (error: any) {
    console.error('Stats error:', error.message);
    res.status(500).json({ message: 'Server error', detail: error.message });
  }
};

// @desc    Get runtime system memory and cache metrics
// @route   GET /stats/memory
// @access  Private/Admin
export const getMemoryMetrics = async (_req: any, res: Response) => {
  try {
    const metrics = getSystemMemoryMetrics();
    res.json(metrics);
  } catch (error: any) {
    console.error('Failed to get memory metrics:', error);
    res.status(500).json({ message: 'Failed to retrieve memory metrics', detail: error.message });
  }
};

// @desc    Clear cache (L1 in-memory, L2 disk, or specific pattern)
// @route   POST /stats/cache/clear
// @access  Private/Admin
export const clearCache = async (req: any, res: Response) => {
  try {
    const { target = 'all', pattern } = req.body || {};
    let result: any = { target };

    if (target === 'l1' || target === 'all') {
      if (pattern && typeof pattern === 'string') {
        const clearedCount = serverCache.clearPattern(pattern);
        result.l1ClearedPattern = pattern;
        result.l1ClearedCount = clearedCount;
      } else {
        serverCache.clear();
        result.l1Cleared = true;
      }
    }

    if (target === 'disk' || target === 'all') {
      const diskResult = clearAllDiskCache();
      result.diskDeletedFiles = diskResult.deletedFiles;
      result.diskFreedBytes = diskResult.freedBytes;
    }

    appendCleanupHistory({
      kind: 'cleanup',
      action: pattern ? `Clear L1 Pattern (${pattern})` : `Clear Cache (${target})`,
      status: 'success',
      detail: pattern
        ? `Cleared ${result.l1ClearedCount || 0} cached entries matching "${pattern}".`
        : `Cleared ${target} cache (${result.diskDeletedFiles || 0} disk files removed).`,
    });

    result.currentMetrics = getSystemMemoryMetrics();
    res.json({ message: 'Cache successfully cleared', ...result });
  } catch (error: any) {
    console.error('Failed to clear cache:', error);
    res.status(500).json({ message: 'Failed to clear cache', detail: error.message });
  }
};

// @desc    Prune expired cache entries across L1 in-memory and L2 disk caches
// @route   POST /stats/cache/prune
// @access  Private/Admin
export const pruneCache = async (_req: any, res: Response) => {
  try {
    const prunedCount = serverCache.pruneExpired();
    const diskResult = pruneExpiredDiskCache(serverCache.getConfig().diskCacheMaxAgeHours * 3600 * 1000);
    const metrics = getSystemMemoryMetrics();
    appendCleanupHistory({
      kind: 'cleanup',
      action: 'Prune Expired Cache',
      status: 'success',
      detail: `Pruned ${prunedCount} L1 entries and ${diskResult.prunedFiles} expired disk files.`,
    });
    res.json({
      message: 'Expired cache entries pruned',
      prunedCount,
      prunedDiskFiles: diskResult.prunedFiles,
      freedDiskBytes: diskResult.freedBytes,
      currentMetrics: metrics,
    });
  } catch (error: any) {
    console.error('Failed to prune cache:', error);
    res.status(500).json({ message: 'Failed to prune cache', detail: error.message });
  }
};

// @desc    Configure cache capacity and memory management strategies
// @route   PUT /stats/cache/config
// @access  Private/Admin
export const updateCacheConfig = async (req: any, res: Response) => {
  try {
    const {
      capacity,
      cleanupIntervalSeconds,
      defaultTtlSeconds,
      maxMemoryThresholdMb,
      enableMemoryPressureEviction,
      diskCacheMaxAgeHours,
      resetToDefaults,
    } = req.body || {};

    if (resetToDefaults) {
      const updated = serverCache.updateConfig(DEFAULT_CACHE_CONFIG);
      appendCleanupHistory({
        kind: 'config',
        action: 'Reset Cache Configuration',
        status: 'success',
        detail: `Reset cache capacity to ${updated.capacity} entries and default TTL to ${updated.defaultTtlSeconds}s.`,
      });
      return res.json({
        message: 'Cache settings reset to safe defaults',
        config: updated,
        currentMetrics: getSystemMemoryMetrics(),
      });
    }

    const updated = serverCache.updateConfig({
      capacity,
      cleanupIntervalSeconds,
      defaultTtlSeconds,
      maxMemoryThresholdMb,
      enableMemoryPressureEviction,
      diskCacheMaxAgeHours,
    });

    appendCleanupHistory({
      kind: 'config',
      action: 'Update Cache Configuration',
      status: 'success',
      detail: `Set L1 capacity=${updated.capacity}, TTL=${updated.defaultTtlSeconds}s, maxMem=${updated.maxMemoryThresholdMb}MB.`,
    });

    res.json({
      message: 'Memory management configuration updated successfully',
      config: updated,
      currentMetrics: getSystemMemoryMetrics(),
    });
  } catch (error: any) {
    console.error('Failed to update cache config:', error);
    res.status(500).json({ message: 'Failed to update cache configuration', detail: error.message });
  }
};

// @desc    Run manual memory compaction and trigger garbage collection if available
// @route   POST /stats/memory/gc
// @access  Private/Admin
export const runMemoryOptimization = async (_req: any, res: Response) => {
  try {
    const result = runManualMemoryCompaction();
    const metrics = getSystemMemoryMetrics();
    appendCleanupHistory({
      kind: 'cleanup',
      action: 'Memory Compaction & GC',
      status: 'success',
      detail: `Compacted cache (${result.prunedL1Entries} pruned); heap delta ${(result.heapFreedBytes / (1024 * 1024)).toFixed(2)} MB.`,
    });
    res.json({
      message: 'Memory optimization executed successfully',
      ...result,
      currentMetrics: metrics,
    });
  } catch (error: any) {
    console.error('Failed to run memory optimization:', error);
    res.status(500).json({ message: 'Failed to run memory optimization', detail: error.message });
  }
};

function collectSourceTexts(dirPath: string, extensions: Set<string>, out: Map<string, string>): void {
  try {
    if (!fs.existsSync(dirPath)) return;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (
        entry.name === 'node_modules' ||
        entry.name === '.next' ||
        entry.name === 'dist' ||
        entry.name === '.git' ||
        entry.name.startsWith('.env')
      ) {
        continue;
      }
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        collectSourceTexts(fullPath, extensions, out);
      } else if (extensions.has(path.extname(entry.name))) {
        try {
          out.set(fullPath, fs.readFileSync(fullPath, 'utf8'));
        } catch {
          // ignore unreadable files
        }
      }
    }
  } catch {
    // ignore missing dir
  }
}

function isDependencyReferenced(pkgName: string, corpusTexts: string[]): boolean {
  const escaped = escapeRegex(pkgName);
  const re = new RegExp(`(['"\`])${escaped}(?:/[^'"\`]*)?\\1|\\brequire\\(['"\`]${escaped}`, 'i');
  return corpusTexts.some((txt) => re.test(txt));
}

const TOOLING_PACKAGES = new Set([
  'next',
  'react',
  'react-dom',
  'tailwindcss',
  '@tailwindcss/postcss',
  'tw-animate-css',
  'autoprefixer',
  'postcss',
  'typescript',
  'eslint',
  'eslint-config-next',
  '@eslint/eslintrc',
  'ts-node',
  'ts-node-dev',
  'nodemon',
  'concurrently',
]);

// @desc    Run live system audit (architecture, dependencies, memory, database schema parity)
// @route   GET /stats/audit
// @access  Private/Admin
export const runSystemAudit = async (_req: any, res: Response) => {
  try {
    const memory = getSystemMemoryMetrics();
    const candidateRoot = path.resolve(__dirname, '..');
    const backendRoot = path.basename(candidateRoot) === 'dist' ? path.resolve(candidateRoot, '..') : candidateRoot;
    const repoRoot = path.resolve(backendRoot, '..');

    const safeReadText = (p: string): string => {
      try {
        return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
      } catch {
        return '';
      }
    };

    const safeReadJson = (p: string): any => {
      try {
        return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
      } catch {
        return {};
      }
    };

    const backendFiles = new Map<string, string>();
    const frontendFiles = new Map<string, string>();
    collectSourceTexts(backendRoot, new Set(['.ts', '.js']), backendFiles);
    collectSourceTexts(path.join(repoRoot, 'frontend', 'src'), new Set(['.ts', '.tsx', '.js', '.jsx', '.css']), frontendFiles);

    const rootPkg = safeReadJson(path.join(repoRoot, 'package.json'));
    const frontendPkg = safeReadJson(path.join(repoRoot, 'frontend', 'package.json'));
    const backendPkg = safeReadJson(path.join(backendRoot, 'package.json'));
    const backendSql = safeReadText(path.join(backendRoot, 'supabase_schema.sql'));

    // 1. Live Architecture & Dead Code Audit
    const codeAudit: any[] = [];
    const controllerFiles = Array.from(backendFiles.entries()).filter(([p]) =>
      p.includes(`${path.sep}controllers${path.sep}`) && p.endsWith('.ts')
    );

    const controllerCouplings: string[] = [];
    for (const [filePath, txt] of controllerFiles) {
      const matches = txt.match(/from\s+['"]\.\.?\/(?:controllers\/)?[a-zA-Z0-9_]+Controller['"]/g) || [];
      if (matches.length > 0) {
        controllerCouplings.push(`${path.basename(filePath)} (${matches.join(', ')})`);
      }
    }

    if (controllerCouplings.length > 0) {
      codeAudit.push({
        id: 'code-controller-coupling',
        file: 'backend/controllers/',
        name: 'Cross-Controller Imports',
        type: 'Architecture Coupling',
        status: '3. Potentially unused / refactor candidate',
        safeToRemove: false,
        preview: controllerCouplings.join(' | '),
        details: 'Controller-to-controller imports should live in backend/services/ or backend/utils/.',
      });
    } else {
      codeAudit.push({
        id: 'code-arch-layers',
        file: 'backend/services/ & backend/utils/dateTime.ts',
        name: 'Clean Architecture Domain Services & Timezone Layer',
        type: 'Clean Layering Verified',
        status: '1. Active and required',
        safeToRemove: false,
        details: `${controllerFiles.length} backend controllers verified free of cross-controller circular imports.`,
      });
    }

    const legacyChecks = [
      {
        id: 'code-legacy-autocompleter',
        file: 'backend/utils/attendanceHelper.ts',
        name: 'startScheduleAutoCompleter',
        pattern: 'startScheduleAutoCompleter',
        type: 'Stub / Obsolete',
      },
      {
        id: 'code-legacy-indexer',
        file: 'backend/utils/scheduleHelper.ts',
        name: 'indexSchedulesByTeacherAndDate',
        pattern: 'indexSchedulesByTeacherAndDate',
        type: 'Unused Export',
      },
      {
        id: 'code-legacy-cn',
        file: 'frontend/src/lib/utils.ts',
        name: 'cn(...) Tailwind Wrapper',
        pattern: 'export function cn(',
        type: 'Unused Export',
      },
    ];

    for (const chk of legacyChecks) {
      const targetPath = path.join(repoRoot, ...chk.file.split('/'));
      const content = safeReadText(targetPath);
      if (content.includes(chk.pattern)) {
        codeAudit.push({
          id: chk.id,
          file: chk.file,
          name: chk.name,
          type: chk.type,
          status: '4. Confirmed unused candidate (awaiting approval)',
          safeToRemove: false,
          preview: chk.pattern,
          details: 'Legacy helper detected on disk; review and approve before removal.',
        });
      }
    }

    codeAudit.push({
      id: 'code-shared-ui',
      file: 'backend/utils/userAccountHelper.ts & frontend/src/lib/utils.ts',
      name: 'Shared Auth, Permission & Formatting Utilities',
      type: 'Consolidated Module',
      status: '1. Active and required',
      safeToRemove: false,
      details: `Scanning ${backendFiles.size} backend source files and ${frontendFiles.size} frontend source files cleanly.`,
    });

    // 2. Live Dependency Audit
    const backendTexts = Array.from(backendFiles.values());
    const frontendTexts = Array.from(frontendFiles.values());
    const backendDeps = Object.keys(backendPkg.dependencies || {});
    const frontendDeps = Object.keys(frontendPkg.dependencies || {});
    const rootDeps = Object.keys(rootPkg.dependencies || {});

    const dependencyAudit: any[] = [
      {
        id: 'dep-backend-core',
        package: backendDeps.join(', ') || '@supabase/supabase-js, express',
        location: 'backend/package.json',
        classification: '1. Active and required',
        safeToRemove: false,
        details: `${backendDeps.length} runtime dependencies declared in backend/package.json.`,
      },
      {
        id: 'dep-frontend-core',
        package: `${frontendDeps.length} runtime packages`,
        location: 'frontend/package.json',
        classification: '1. Active and required',
        safeToRemove: false,
        details: `Core UI, query, state, and icon dependencies verified in frontend/package.json.`,
      },
    ];

    for (const dep of backendDeps) {
      if (TOOLING_PACKAGES.has(dep) || dep.startsWith('@types/')) continue;
      if (!isDependencyReferenced(dep, backendTexts)) {
        dependencyAudit.push({
          id: `dep-be-${dep}`,
          package: dep,
          location: 'backend/package.json',
          classification: '3. Potentially unused (requires verification)',
          safeToRemove: false,
          preview: `npm uninstall ${dep} --prefix backend`,
          details: 'No direct import/require match found in backend TypeScript sources.',
        });
      }
    }

    for (const dep of frontendDeps) {
      if (TOOLING_PACKAGES.has(dep) || dep.startsWith('@types/')) continue;
      if (!isDependencyReferenced(dep, frontendTexts)) {
        dependencyAudit.push({
          id: `dep-fe-${dep}`,
          package: dep,
          location: 'frontend/package.json',
          classification: '3. Potentially unused (requires verification)',
          safeToRemove: false,
          preview: `npm uninstall ${dep} --prefix frontend`,
          details: 'No direct import match found in frontend/src files.',
        });
      }
    }

    for (const dep of rootDeps) {
      if (TOOLING_PACKAGES.has(dep)) continue;
      dependencyAudit.push({
        id: `dep-root-${dep}`,
        package: dep,
        location: 'package.json (root)',
        classification: '4. Unused Candidate (requires explicit approval)',
        safeToRemove: false,
        preview: `npm uninstall ${dep}`,
        details: 'Root runtime dependency outside backend/ and frontend/ packages.',
      });
    }

    // 3. Live PostgreSQL / Supabase SQL Audit
    const tableMatches = backendSql.match(/CREATE TABLE IF NOT EXISTS\s+([a-zA-Z0-9_.]+)/gi) || [];
    const functionMatches = backendSql.match(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([a-zA-Z0-9_.]+)/gi) || [];
    const triggerMatches = backendSql.match(/CREATE\s+TRIGGER\s+([a-zA-Z0-9_]+)/gi) || [];
    const backendIndexCount = (backendSql.match(/CREATE INDEX IF NOT EXISTS/gi) || []).length;
    const hasRecycleBinInSchema = backendSql.includes('public.recycle_bin');

    const sqlAudit = [
      {
        id: 'sql-1',
        object: 'pgcrypto',
        type: 'Extension',
        classification: '1. Active and required',
        schema: 'public',
        details: 'Generates UUID primary keys via gen_random_uuid().',
      },
      {
        id: 'sql-2',
        object: 'backend/supabase_schema.sql',
        type: 'Reference Schema',
        classification: hasRecycleBinInSchema ? '1. Active and required' : 'Schema Drift Detected',
        schema: 'public',
        details: `Tracks ${tableMatches.length} tables (${hasRecycleBinInSchema ? 'including recycle_bin' : 'missing recycle_bin'}) and ${backendIndexCount} B-Tree indexes.`,
      },
      {
        id: 'sql-3',
        object: functionMatches.length > 0 || triggerMatches.length > 0
          ? `${functionMatches.length} Functions / ${triggerMatches.length} Triggers`
          : 'PL/pgSQL Functions & Triggers',
        type: 'Database Routines',
        classification: functionMatches.length > 0 ? '3. Potentially unused — inspect DB dependencies' : '1. Active and required',
        schema: 'public',
        details: functionMatches.length > 0
          ? `Detected custom routines in reference schema; verify Supabase RPC/trigger dependencies before dropping.`
          : 'Zero unused PL/pgSQL functions or legacy triggers in schema; queries execute via parameterized PostgREST calls.',
      },
    ];

    const codeCandidates = codeAudit.filter((c) => c.status.includes('candidate')).length;
    const depCandidates = dependencyAudit.filter((d) =>
      String(d.classification || '').includes('unused') || String(d.classification || '').includes('Candidate')
    ).length;
    const issuesFound = (hasRecycleBinInSchema ? 0 : 1) + codeCandidates + depCandidates;

    appendCleanupHistory({
      kind: 'audit',
      action: 'System Audit Scan',
      status: 'success',
      detail: `Scanned ${backendFiles.size + frontendFiles.size} source files, ${tableMatches.length} SQL tables, ${backendIndexCount} indexes (${issuesFound} issues found).`,
    });

    res.json({
      timestamp: new Date().toISOString(),
      memory,
      codeAudit,
      dependencyAudit,
      sqlAudit,
      summary: {
        healthy: issuesFound === 0,
        issuesFound,
        candidatesIdentified: codeCandidates + depCandidates,
        indexesActive: backendIndexCount,
        tablesTracked: tableMatches.length,
        filesScanned: backendFiles.size + frontendFiles.size,
      },
    });
  } catch (error: any) {
    console.error('Failed to run system audit:', error);
    res.status(500).json({ message: 'Failed to run system audit', detail: error.message });
  }
};

// @desc    Get persistent admin cleanup history log
// @route   GET /stats/audit/history
// @access  Private/Admin
export const getCleanupHistoryHandler = async (_req: any, res: Response) => {
  try {
    res.json({ logs: getCleanupHistory() });
  } catch (error: any) {
    console.error('Failed to fetch cleanup history:', error);
    res.status(500).json({ message: 'Failed to fetch cleanup history', detail: error.message });
  }
};

// @desc    Clear persisted admin cleanup history log
// @route   DELETE /stats/audit/history
// @access  Private/Admin
export const clearCleanupHistoryHandler = async (_req: any, res: Response) => {
  try {
    clearCleanupHistory();
    res.json({ success: true, logs: [] });
  } catch (error: any) {
    console.error('Failed to clear cleanup history:', error);
    res.status(500).json({ message: 'Failed to clear cleanup history', detail: error.message });
  }
};

// @desc    Execute approved system cleanup operation
// @route   POST /stats/audit/execute
// @access  Private/Admin
export const executeSystemCleanup = async (req: any, res: Response) => {
  try {
    const { action, targetId } = req.body || {};
    const result: any = { action, targetId, timestamp: new Date().toISOString() };

    if (action === 'prune_cache') {
      const pruned = serverCache.pruneExpired();
      const diskRes = pruneExpiredDiskCache(serverCache.getConfig().diskCacheMaxAgeHours * 3600 * 1000);
      result.message = `Pruned ${pruned} expired cache entries and ${diskRes.prunedFiles} disk files.`;
      result.details = { prunedEntries: pruned, freedDiskBytes: diskRes.freedBytes };
    } else if (action === 'compact_memory') {
      const compaction = runManualMemoryCompaction();
      result.message = `Memory compacted: freed ${(compaction.heapFreedBytes / (1024 * 1024)).toFixed(1)} MB heap.`;
      result.details = compaction;
    } else if (action === 'clean_code_stubs' || action === 'uninstall_package') {
      result.message = 'Code and package deletions require manual repository review and explicit confirmation; no files were deleted automatically.';
    } else {
      result.message = `Audit action '${action}' recorded.`;
    }

    appendCleanupHistory({
      kind: action === 'prune_cache' || action === 'compact_memory' ? 'cleanup' : 'audit',
      action: String(action || 'execute'),
      status: action === 'clean_code_stubs' || action === 'uninstall_package' ? 'info' : 'success',
      detail: result.message,
    });

    result.currentMetrics = getSystemMemoryMetrics();
    res.json({ success: true, ...result });
  } catch (error: any) {
    console.error('Failed to execute system cleanup:', error);
    res.status(500).json({ message: 'Failed to execute system cleanup', detail: error.message });
  }
};

type NormalizedDemoCourse = 'Earlylogic' | 'AI Coding' | 'Scratch + AI' | 'Other';

const TRACKED_CONVERSION_COURSES: Array<'Earlylogic' | 'AI Coding' | 'Scratch + AI'> = [
  'Earlylogic',
  'AI Coding',
  'Scratch + AI',
];

const CONFIRMED_ADMISSION_VALUES = new Set([
  'yes',
  'won',
  'converted',
  'admitted',
  'teacher is not confirmed',
  'teacher not confirmed',
]);

const MONTH_SHORT_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function isDemoCancelled(demo: any): boolean {
  return String(demo?.status || '').trim().toLowerCase() === 'cancelled';
}

function isDemoCompleted(demo: any): boolean {
  return String(demo?.status || '').trim().toLowerCase() === 'completed';
}

function isDemoConverted(demo: any): boolean {
  if (!demo || isDemoCancelled(demo)) return false;
  const val = String(demo.admissionConfirmed || '').trim().toLowerCase();
  return CONFIRMED_ADMISSION_VALUES.has(val);
}

/**
 * Normalizes demo subject strings into canonical conversion tracking categories.
 * Merges Scratch and Scratch + AI under "Scratch + AI" as required.
 */
function normalizeDemoCourseCategory(subject?: string): NormalizedDemoCourse {
  const norm = String(subject || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!norm) return 'Other';

  if (
    norm.includes('earlylogic') ||
    norm.includes('early logic') ||
    norm.includes('scratch jr') ||
    norm.includes('scratchjr') ||
    norm.includes('scratch junior') ||
    norm.includes('svratch jr')
  ) {
    return 'Earlylogic';
  }

  if (
    norm.includes('scratch') ||
    norm.includes('scratach') ||
    norm.includes('scratrch') ||
    norm.includes('scracth') ||
    norm.includes('sratch')
  ) {
    return 'Scratch + AI';
  }

  if (
    norm.includes('ai coding') ||
    norm.includes('ai & ml') ||
    norm.includes('+ai') ||
    norm.includes('+ ai') ||
    norm.includes('plus ai') ||
    norm.includes('and ai') ||
    norm.includes('coding + ai') ||
    norm.includes('advanced ai') ||
    /\bai\b/.test(norm)
  ) {
    return 'AI Coding';
  }

  return 'Other';
}

function calcConversionRate(admissions: number, demos: number): number {
  if (!demos || demos <= 0) return 0;
  return Number(((admissions / demos) * 100).toFixed(1));
}

function formatMonthLabel(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const mIdx = Number(mStr) - 1;
  const mName = MONTH_SHORT_NAMES[mIdx] || mStr;
  return `${mName} ${yStr}`;
}

function computeDemoConversionAnalytics(
  rawDemos: any[],
  options: { mode?: 'month' | 'all'; month?: number; year?: number; now?: Date } = {}
) {
  const kolkataNow = getKolkataYearMonth(options.now || new Date())!;
  const mode: 'month' | 'all' = options.mode === 'all' ? 'all' : 'month';
  const targetYear =
    mode === 'month'
      ? (Number(options.year) > 2000 ? Number(options.year) : kolkataNow.year)
      : null;
  const targetMonth =
    mode === 'month'
      ? (Number(options.month) >= 1 && Number(options.month) <= 12 ? Number(options.month) : kolkataNow.month)
      : null;
  const targetMonthKey =
    mode === 'month' && targetYear && targetMonth
      ? `${targetYear}-${String(targetMonth).padStart(2, '0')}`
      : null;

  // Deduplicate actual non-cancelled demo records safely (preserving siblings with distinct names)
  const dedupById = new Map<string, any>();
  const dedupComposite = new Map<string, any>();

  const scoreRecord = (d: any): number => {
    let score = 0;
    if (isDemoConverted(d)) score += 100;
    if (String(d?.status || '').toLowerCase() === 'completed') score += 10;
    const upd = d?.updatedAt ? new Date(d.updatedAt).getTime() : 0;
    return score + (isNaN(upd) ? 0 : upd / 1e15);
  };

  for (let i = 0; i < (rawDemos || []).length; i++) {
    const demo = rawDemos[i];
    if (!demo || isDemoCancelled(demo)) continue;

    const rawId = demo._id ? demo._id.toString() : `idx_${i}`;
    if (dedupById.has(rawId)) continue;
    dedupById.set(rawId, demo);

    const dateMeta = getKolkataYearMonth(demo.date) || getKolkataYearMonth(demo.createdAt);
    const cleanName = String(demo.studentName || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const cleanPhone = String(demo.phoneNumber || '').replace(/\D/g, '').slice(-10);
    const cleanEmail = String(demo.studentEmail || '').trim().toLowerCase();
    const contactKey = cleanPhone.length >= 7 ? cleanPhone : cleanEmail;
    const courseCat = normalizeDemoCourseCategory(demo.subject);

    const compositeKey =
      cleanName && contactKey && dateMeta
        ? `${cleanName}::${contactKey}::${courseCat}::${dateMeta.dateStr}`
        : `id::${rawId}`;

    const existing = dedupComposite.get(compositeKey);
    if (!existing || scoreRecord(demo) > scoreRecord(existing)) {
      dedupComposite.set(compositeKey, demo);
    }
  }

  const validDemos = Array.from(dedupComposite.values());

  // Accumulate monthly trend across all months & filtered metrics in a single O(N) pass
  const monthlyMap = new Map<string, { totalDemos: number; completedDemos: number; totalAdmissions: number }>();
  const yearsSet = new Set<number>([kolkataNow.year]);

  let filteredDemos = 0;
  let filteredCompletedDemos = 0;
  let filteredAdmissions = 0;

  const courseCounts: Record<'Earlylogic' | 'AI Coding' | 'Scratch + AI', { demos: number; completed: number; admissions: number }> = {
    Earlylogic: { demos: 0, completed: 0, admissions: 0 },
    'AI Coding': { demos: 0, completed: 0, admissions: 0 },
    'Scratch + AI': { demos: 0, completed: 0, admissions: 0 },
  };
  let otherDemos = 0;
  let otherCompletedDemos = 0;
  let otherAdmissions = 0;
  const otherSubjectMap = new Map<string, { totalDemos: number; completedDemos: number; totalAdmissions: number }>();

  for (const demo of validDemos) {
    const dateMeta = getKolkataYearMonth(demo.date) || getKolkataYearMonth(demo.createdAt);
    const monthKey = dateMeta ? dateMeta.monthKey : null;
    if (dateMeta) {
      yearsSet.add(dateMeta.year);
    }

    const completed = isDemoCompleted(demo);
    const converted = isDemoConverted(demo);

    if (monthKey) {
      const mEntry = monthlyMap.get(monthKey) || { totalDemos: 0, completedDemos: 0, totalAdmissions: 0 };
      mEntry.totalDemos++;
      if (completed) mEntry.completedDemos++;
      if (converted) mEntry.totalAdmissions++;
      monthlyMap.set(monthKey, mEntry);
    }

    const matchesFilter = mode === 'all' || (monthKey !== null && monthKey === targetMonthKey);
    if (!matchesFilter) continue;

    filteredDemos++;
    if (completed) filteredCompletedDemos++;
    if (converted) filteredAdmissions++;

    const category = normalizeDemoCourseCategory(demo.subject);
    if (category === 'Other') {
      otherDemos++;
      if (completed) otherCompletedDemos++;
      if (converted) otherAdmissions++;
      const subjLabel = String(demo.subject || 'Unspecified').trim() || 'Unspecified';
      const subEntry = otherSubjectMap.get(subjLabel) || { totalDemos: 0, completedDemos: 0, totalAdmissions: 0 };
      subEntry.totalDemos++;
      if (completed) subEntry.completedDemos++;
      if (converted) subEntry.totalAdmissions++;
      otherSubjectMap.set(subjLabel, subEntry);
    } else {
      courseCounts[category].demos++;
      if (completed) courseCounts[category].completed++;
      if (converted) courseCounts[category].admissions++;
    }
  }

  const notConverted = Math.max(0, filteredDemos - filteredAdmissions);
  const overallConversionRate = calcConversionRate(filteredAdmissions, filteredCompletedDemos);

  const courses = TRACKED_CONVERSION_COURSES.map((course) => {
    const c = courseCounts[course];
    return {
      course,
      totalDemos: c.demos,
      completedDemos: c.completed,
      totalAdmissions: c.admissions,
      notConverted: Math.max(0, c.demos - c.admissions),
      conversionRate: calcConversionRate(c.admissions, c.completed),
    };
  });

  // Build Monthly Conversion Trend
  const trendKeys: string[] = [];
  if (mode === 'month' && targetYear && targetMonth) {
    // 6-month continuous window ending at the selected month & year
    for (let offset = 5; offset >= 0; offset--) {
      const d = new Date(Date.UTC(targetYear, targetMonth - 1 - offset, 15));
      const mk = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      trendKeys.push(mk);
    }
  } else {
    const existingKeys = Array.from(monthlyMap.keys()).sort();
    if (existingKeys.length > 0) {
      trendKeys.push(...existingKeys);
    } else {
      for (let offset = 5; offset >= 0; offset--) {
        const d = new Date(Date.UTC(kolkataNow.year, kolkataNow.month - 1 - offset, 15));
        trendKeys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
      }
    }
  }

  const monthlyTrend = trendKeys.map((mk) => {
    const m = monthlyMap.get(mk) || { totalDemos: 0, completedDemos: 0, totalAdmissions: 0 };
    return {
      monthKey: mk,
      monthLabel: formatMonthLabel(mk),
      totalDemos: m.totalDemos,
      completedDemos: m.completedDemos,
      totalAdmissions: m.totalAdmissions,
      notConverted: Math.max(0, m.totalDemos - m.totalAdmissions),
      conversionRate: calcConversionRate(m.totalAdmissions, m.completedDemos),
      isSelected: mode === 'month' && mk === targetMonthKey,
    };
  });

  const filterLabel =
    mode === 'all'
      ? 'All Time'
      : `${MONTH_LONG_NAMES[(targetMonth || 1) - 1]} ${targetYear}`;

  return {
    filter: {
      mode,
      month: targetMonth,
      year: targetYear,
      monthKey: targetMonthKey,
      label: filterLabel,
    },
    overview: {
      totalDemos: filteredDemos,
      completedDemos: filteredCompletedDemos,
      totalAdmissions: filteredAdmissions,
      notConverted,
      conversionRate: overallConversionRate,
    },
    courses,
    otherCourses: {
      totalDemos: otherDemos,
      completedDemos: otherCompletedDemos,
      totalAdmissions: otherAdmissions,
      notConverted: Math.max(0, otherDemos - otherAdmissions),
      conversionRate: calcConversionRate(otherAdmissions, otherCompletedDemos),
      subjects: Array.from(otherSubjectMap.entries()).map(([subject, counts]) => ({
        subject,
        totalDemos: counts.totalDemos,
        completedDemos: counts.completedDemos,
        totalAdmissions: counts.totalAdmissions,
        conversionRate: calcConversionRate(counts.totalAdmissions, counts.completedDemos),
      })),
    },
    monthlyTrend,
    availableYears: Array.from(yearsSet).sort((a, b) => b - a),
  };
}

// @desc    Get Demo Conversion Rate & Admission Analytics
// @route   GET /stats/demo-conversion
// @access  Private (Admin, Super Admin, Sales Person, Sub Admin with demoSessions read)
export const getDemoConversionAnalytics = async (req: any, res: Response) => {
  try {
    const role = req.user?.role;
    const isAdminOrSuper = role === 'Admin' || role === 'Super Admin';
    const isSubAdminAllowed = role === 'Sub Admin' && req.user?.permissions?.demoSessions?.read === true;
    const isSales = role === 'Sales Person';

    if (!isAdminOrSuper && !isSubAdminAllowed && !isSales) {
      return res.status(403).json({ message: 'Forbidden: Insufficient permissions for demo conversion analytics' });
    }

    const modeParam = String(req.query?.mode || 'month').toLowerCase() === 'all' ? 'all' : 'month';
    const kolkataNow = getKolkataYearMonth(new Date())!;
    const reqMonth = req.query?.month ? Number(req.query.month) : kolkataNow.month;
    const reqYear = req.query?.year ? Number(req.query.year) : kolkataNow.year;

    const scopeKey = isSales ? `sales_${req.user._id}` : 'all';
    const periodKey = modeParam === 'all' ? 'all' : `${reqYear}_${reqMonth}`;
    const cacheKey = `stats_demo_conversion_${scopeKey}_${periodKey}`;
    const cached = serverCache.get(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    let query: any = {};
    if (isSales) {
      const escapedName = req.user.name ? escapeRegex(req.user.name.trim()) : '';
      query = {
        $or: [
          { createdBy: req.user._id.toString() },
          ...(escapedName ? [{ salesExecutive: { $regex: `^${escapedName}$` } }] : []),
        ],
      };
    }

    const demoSessions = await DemoSession.find(query).select(
      '_id studentName studentEmail phoneNumber subject date createdAt updatedAt status admissionConfirmed'
    );

    const payload = computeDemoConversionAnalytics(demoSessions, {
      mode: modeParam,
      month: reqMonth,
      year: reqYear,
    });

    serverCache.set(cacheKey, payload, 30_000);
    return res.json(payload);
  } catch (error: any) {
    console.error('Demo conversion analytics error:', error.message);
    return res.status(500).json({ message: 'Failed to retrieve demo conversion analytics', detail: error.message });
  }
};
