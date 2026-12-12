"use client";

import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/axios";
import { useTheme } from "@/context/ThemeContext";
import { motion, AnimatePresence } from "framer-motion";
import {
  Cpu,
  Database,
  HardDrive,
  RefreshCw,
  Trash2,
  Sliders,
  CheckCircle2,
  AlertCircle,
  FileCode2,
  PackageCheck,
  History,
  Activity,
  ShieldCheck,
  Zap,
  Server,
  Layers,
  Info,
  Sparkles,
  RotateCcw,
  Check,
  Eye,
  Code,
} from "lucide-react";

interface CacheStats {
  size: number;
  capacity: number;
  hits: number;
  misses: number;
  hitRatio: number;
  evictions: number;
  expiredPruned: number;
  pressureEvictions?: number;
  estimatedSizeBytes?: number;
  activeKeys: string[];
  namespaceCounts?: Record<string, number>;
}

interface DiskCacheFile {
  name: string;
  sizeBytes: number;
  updatedAt: string;
}

interface DiskCacheStats {
  fileCount: number;
  totalSizeBytes: number;
  cacheDir: string;
  files: DiskCacheFile[];
  expiredPruned?: number;
}

interface CacheConfig {
  capacity: number;
  cleanupIntervalSeconds: number;
  defaultTtlSeconds: number;
  maxMemoryThresholdMb: number;
  enableMemoryPressureEviction: boolean;
  diskCacheMaxAgeHours: number;
}

interface MemoryMetrics {
  heapUsedBytes: number;
  heapTotalBytes: number;
  rssBytes: number;
  externalBytes: number;
  uptimeSeconds: number;
  nodeVersion: string;
  timestamp: string;
  l1Cache: CacheStats;
  l2DiskCache: DiskCacheStats;
  config?: CacheConfig;
}

interface CleanupLogItem {
  id: string;
  timestamp: string;
  action: string;
  detail: string;
  status: "success" | "warning" | "info";
  kind?: "audit" | "cleanup" | "config";
}

const DEFAULT_CONFIG: CacheConfig = {
  capacity: 250,
  cleanupIntervalSeconds: 60,
  defaultTtlSeconds: 30,
  maxMemoryThresholdMb: 384,
  enableMemoryPressureEviction: true,
  diskCacheMaxAgeHours: 24,
};

export default function SystemOptimizationDashboard() {
  const { isDark } = useTheme();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"memory" | "code" | "dependencies" | "sql" | "history">("memory");
  const [patternInput, setPatternInput] = useState("");
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    description: string;
    action: () => void;
  } | null>(null);

  const [previewModal, setPreviewModal] = useState<{
    isOpen: boolean;
    title: string;
    subtitle?: string;
    snippet?: string;
    details: string;
    actionLabel?: string;
    onExecute?: () => void;
  } | null>(null);

  const [configForm, setConfigForm] = useState<CacheConfig>(DEFAULT_CONFIG);
  const [isConfigDirty, setIsConfigDirty] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{ text: string; tone: "success" | "warning" } | null>(null);

  const showNotice = (text: string, tone: "success" | "warning" = "success") => {
    setStatusNotice({ text, tone });
    setTimeout(() => setStatusNotice((prev) => (prev?.text === text ? null : prev)), 4000);
  };

  // Theme-adaptive accent palette (high contrast in both Light and Dark themes)
  const accentAmber = isDark ? "#FBBF24" : "#B45309";
  const accentAmberBg = isDark ? "rgba(245, 158, 11, 0.12)" : "#FFF7E6";
  const accentAmberBorder = isDark ? "rgba(245, 158, 11, 0.30)" : "#FDE68A";
  const accentEmerald = isDark ? "#34D399" : "#047857";
  const accentEmeraldBg = isDark ? "rgba(16, 185, 129, 0.12)" : "#ECFDF5";
  const accentEmeraldBorder = isDark ? "rgba(16, 185, 129, 0.28)" : "#A7F3D0";
  const accentSky = isDark ? "#38BDF8" : "#0369A1";
  const accentDanger = isDark ? "#F87171" : "#B91C1C";

  // 1. Live memory metrics
  const { data: metrics, isLoading, isFetching, refetch } = useQuery<MemoryMetrics>({
    queryKey: ["admin-memory-metrics"],
    queryFn: async () => (await api.get("/stats/memory")).data,
    refetchInterval: 15_000,
    staleTime: 5_000,
  });

  // 2. Persisted audit & cleanup history from backend
  const { data: historyData, isFetching: isHistoryFetching } = useQuery<{ logs: CleanupLogItem[] }>({
    queryKey: ["admin-cleanup-history"],
    queryFn: async () => (await api.get("/stats/audit/history")).data,
    staleTime: 10_000,
  });

  const cleanupLogs = historyData?.logs || [];

  useEffect(() => {
    if (metrics?.config && !isConfigDirty) {
      setConfigForm(metrics.config);
    }
  }, [metrics?.config, isConfigDirty]);

  const invalidateDashboardQueries = () => {
    queryClient.invalidateQueries({ queryKey: ["admin-memory-metrics"] });
    queryClient.invalidateQueries({ queryKey: ["admin-cleanup-history"] });
  };

  const pruneMutation = useMutation({
    mutationFn: async () => (await api.post("/stats/cache/prune")).data,
    onSuccess: (data) => {
      invalidateDashboardQueries();
      showNotice(
        `Pruned ${data.prunedCount || 0} expired entries & ${data.prunedDiskFiles || 0} disk files.`
      );
    },
    onError: (err: any) => {
      showNotice(err.response?.data?.message || err.message, "warning");
    },
  });

  const clearMutation = useMutation({
    mutationFn: async (payload: { target: "all" | "l1" | "disk" | "pattern"; pattern?: string }) =>
      (await api.post("/stats/cache/clear", payload)).data,
    onSuccess: (data, variables) => {
      invalidateDashboardQueries();
      const msg =
        variables.pattern
          ? `Cleared pattern '${variables.pattern}' (${data.l1ClearedCount || 0} keys).`
          : variables.target === "disk"
          ? `Cleared ${data.diskDeletedFiles || 0} disk cache files.`
          : "In-memory cache cleared cleanly.";
      showNotice(msg);
      setConfirmModal(null);
    },
    onError: (err: any) => {
      showNotice(err.response?.data?.message || err.message, "warning");
      setConfirmModal(null);
    },
  });

  const configMutation = useMutation({
    mutationFn: async (payload: Partial<CacheConfig> & { resetToDefaults?: boolean }) =>
      (await api.put("/stats/cache/config", payload)).data,
    onSuccess: (data) => {
      invalidateDashboardQueries();
      if (data.config) setConfigForm(data.config);
      setIsConfigDirty(false);
      showNotice(data.message || "Memory optimization configuration saved.");
    },
    onError: (err: any) => {
      showNotice(err.response?.data?.message || err.message, "warning");
    },
  });

  const gcMutation = useMutation({
    mutationFn: async () => (await api.post("/stats/memory/gc")).data,
    onSuccess: (data) => {
      invalidateDashboardQueries();
      const freedMb = ((data.heapFreedBytes || 0) / (1024 * 1024)).toFixed(1);
      showNotice(`Compacted cache (${data.prunedL1Entries || 0} pruned), ${freedMb} MB heap delta.`);
    },
    onError: (err: any) => {
      showNotice(err.response?.data?.message || err.message, "warning");
    },
  });

  const executeCleanupMutation = useMutation({
    mutationFn: async (payload: { action: string; targetId?: string }) =>
      (await api.post("/stats/audit/execute", payload)).data,
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["admin-system-audit"] });
      invalidateDashboardQueries();
      showNotice(data.message || "Cleanup operation processed.");
      setConfirmModal(null);
      setPreviewModal(null);
    },
    onError: (err: any) => {
      showNotice(err.response?.data?.message || err.message, "warning");
      setConfirmModal(null);
    },
  });

  const clearHistoryMutation = useMutation({
    mutationFn: async () => (await api.delete("/stats/audit/history")).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-cleanup-history"] });
      showNotice("Audit history cleared.");
    },
  });

  // Live automated audit query (read-only inspection)
  const { data: auditData, isFetching: isAuditing, refetch: refetchAudit } = useQuery({
    queryKey: ["admin-system-audit"],
    queryFn: async () => {
      const res = (await api.get("/stats/audit")).data;
      queryClient.invalidateQueries({ queryKey: ["admin-cleanup-history"] });
      return res;
    },
    enabled: activeTab === "code" || activeTab === "dependencies" || activeTab === "sql",
    staleTime: 60_000,
  });

  const formatBytes = (bytes?: number) => {
    if (!bytes || isNaN(bytes)) return "0 MB";
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const formatUptime = (seconds?: number) => {
    if (!seconds) return "0s";
    const d = Math.floor(seconds / (3600 * 24));
    const h = Math.floor((seconds % (3600 * 24)) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m ${seconds % 60}s`;
  };

  const formatTimestamp = (iso: string) => {
    try {
      return new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "short",
        timeStyle: "medium",
      });
    } catch {
      return iso;
    }
  };

  const heapPct =
    metrics?.heapTotalBytes && metrics?.heapUsedBytes
      ? Math.min(100, Math.round((metrics.heapUsedBytes / metrics.heapTotalBytes) * 100))
      : 0;

  const currentCapacity = metrics?.l1Cache?.capacity || configForm.capacity;
  const currentNamespaceCounts = metrics?.l1Cache?.namespaceCounts || {};

  const cardSurfaceStyle: React.CSSProperties = {
    backgroundColor: "var(--bg-card)",
    borderColor: "var(--border-primary)",
    boxShadow: isDark ? "none" : "0 1px 3px 0 rgba(15, 23, 42, 0.04)",
  };

  const subCardStyle: React.CSSProperties = {
    backgroundColor: "var(--bg-card-sub)",
    borderColor: "var(--border-primary)",
  };

  const inputStyle: React.CSSProperties = {
    backgroundColor: "var(--bg-card)",
    borderColor: "var(--border-secondary)",
    color: "var(--text-primary)",
  };

  return (
    <div className="rounded-2xl border p-4 sm:p-6 space-y-6 transition-colors" style={cardSurfaceStyle}>
      {/* Header */}
      <div
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b pb-5"
        style={{ borderColor: "var(--border-primary)" }}
      >
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0"
            style={{
              backgroundColor: accentAmberBg,
              borderColor: accentAmberBorder,
              color: accentAmber,
            }}
          >
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-base sm:text-lg flex items-center gap-2 flex-wrap" style={{ color: "var(--text-primary)" }}>
              Memory Optimization &amp; System Audit
              <span
                className="text-xs px-2 py-0.5 rounded-full font-medium border flex items-center gap-1"
                style={{
                  backgroundColor: accentEmeraldBg,
                  borderColor: accentEmeraldBorder,
                  color: accentEmerald,
                }}
              >
                <Check className="w-3 h-3" /> Safe Defaults Active
              </span>
            </h3>
            <p className="text-xs sm:text-sm" style={{ color: "var(--text-muted)" }}>
              Monitor runtime memory, manage cache eviction, inspect architecture/SQL audits, and track cleanup history
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => gcMutation.mutate()}
            disabled={gcMutation.isPending}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              backgroundColor: accentAmberBg,
              borderColor: accentAmberBorder,
              color: accentAmber,
            }}
            title="Run memory compaction, prune expired cache, and trigger garbage collection"
          >
            <Sparkles className={`w-3.5 h-3.5 ${gcMutation.isPending ? "animate-spin" : ""}`} />
            {gcMutation.isPending ? "Compacting..." : "Optimize Memory"}
          </button>

          <button
            type="button"
            onClick={() => {
              refetch();
              queryClient.invalidateQueries({ queryKey: ["admin-cleanup-history"] });
              showNotice("Live memory & cache metrics refreshed.");
            }}
            disabled={isFetching}
            className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium border transition-colors disabled:opacity-50"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-secondary)",
              color: "var(--text-primary)",
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`} />
            {isFetching ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {/* Transient Feedback Banner */}
      <AnimatePresence>
        {statusNotice && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className="border text-xs px-3.5 py-2.5 rounded-xl flex items-center gap-2"
            style={{
              backgroundColor: statusNotice.tone === "success" ? accentEmeraldBg : accentAmberBg,
              borderColor: statusNotice.tone === "success" ? accentEmeraldBorder : accentAmberBorder,
              color: statusNotice.tone === "success" ? accentEmerald : accentAmber,
            }}
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusNotice.text}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Navigation Tabs */}
      <div
        className="flex items-center gap-1.5 overflow-x-auto pb-2 border-b text-xs font-semibold"
        style={{ borderColor: "var(--border-primary)" }}
      >
        {[
          { id: "memory", label: "Memory Optimization", icon: Activity },
          { id: "code", label: "Code Audit", icon: FileCode2 },
          { id: "dependencies", label: "Dependency Audit", icon: PackageCheck },
          { id: "sql", label: "SQL & DB Audit", icon: Database },
          { id: "history", label: "Cleanup History", icon: History },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as any)}
              className="flex items-center gap-2 px-3.5 py-2 rounded-xl border transition-all whitespace-nowrap"
              style={
                isActive
                  ? {
                      backgroundColor: accentAmberBg,
                      borderColor: accentAmberBorder,
                      color: accentAmber,
                    }
                  : {
                      backgroundColor: "transparent",
                      borderColor: "transparent",
                      color: "var(--text-secondary)",
                    }
              }
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: MEMORY OPTIMIZATION */}
      {activeTab === "memory" && (
        <div className="space-y-6">
          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            {/* Heap Used */}
            <div className="rounded-xl border p-4 space-y-2" style={subCardStyle}>
              <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
                <span className="flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5" style={{ color: accentAmber }} />
                  Node.js Heap
                </span>
                <span className="font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {heapPct}%
                </span>
              </div>
              <p className="text-xl font-bold font-mono" style={{ color: "var(--text-primary)" }}>
                {isLoading ? "..." : formatBytes(metrics?.heapUsedBytes)}
              </p>
              <div className="w-full rounded-full h-1.5 overflow-hidden" style={{ backgroundColor: "var(--bg-subtle)" }}>
                <div
                  className="h-1.5 rounded-full transition-all duration-500"
                  style={{ width: `${heapPct}%`, backgroundColor: "var(--primary-accent)" }}
                />
              </div>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Total: {formatBytes(metrics?.heapTotalBytes)} • RSS: {formatBytes(metrics?.rssBytes)}
              </p>
            </div>

            {/* L1 Cache */}
            <div className="rounded-xl border p-4 space-y-2" style={subCardStyle}>
              <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
                <span className="flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5" style={{ color: accentEmerald }} />
                  L1 In-Memory LRU Cache
                </span>
                <span className="font-mono text-[11px]" style={{ color: accentEmerald }}>
                  {metrics?.l1Cache?.size || 0} / {currentCapacity}
                </span>
              </div>
              <p className="text-xl font-bold font-mono" style={{ color: "var(--text-primary)" }}>
                {isLoading ? "..." : `${metrics?.l1Cache?.size || 0} keys`}
              </p>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Hit Ratio: {metrics?.l1Cache?.hitRatio || 0}% ({metrics?.l1Cache?.hits || 0} hits / {metrics?.l1Cache?.misses || 0} misses)
              </p>
              <p className="text-[10px] font-mono" style={{ color: "var(--text-muted)" }}>
                Pruned: {metrics?.l1Cache?.expiredPruned || 0} • Evicted: {metrics?.l1Cache?.evictions || 0}
              </p>
            </div>

            {/* L2 Disk Cache */}
            <div className="rounded-xl border p-4 space-y-2" style={subCardStyle}>
              <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
                <span className="flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5" style={{ color: accentSky }} />
                  L2 Disk Fallback Cache
                </span>
                <span className="font-mono text-[11px]" style={{ color: accentSky }}>
                  {metrics?.l2DiskCache?.fileCount || 0} files
                </span>
              </div>
              <p className="text-xl font-bold font-mono" style={{ color: "var(--text-primary)" }}>
                {isLoading ? "..." : `${((metrics?.l2DiskCache?.totalSizeBytes || 0) / 1024).toFixed(1)} KB`}
              </p>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Retention: {metrics?.config?.diskCacheMaxAgeHours || configForm.diskCacheMaxAgeHours}h
              </p>
              <p className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                Expired pruned: {metrics?.l2DiskCache?.expiredPruned || 0}
              </p>
            </div>

            {/* Server Health */}
            <div className="rounded-xl border p-4 space-y-2" style={subCardStyle}>
              <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" style={{ color: isDark ? "#C084FC" : "#7E22CE" }} />
                  Server Health
                </span>
                <span className="font-mono text-[11px]" style={{ color: isDark ? "#C084FC" : "#7E22CE" }}>
                  {metrics?.nodeVersion || "Node.js"}
                </span>
              </div>
              <p className="text-xl font-bold font-mono" style={{ color: "var(--text-primary)" }}>
                {isLoading ? "..." : formatUptime(metrics?.uptimeSeconds)}
              </p>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Timezone: Asia/Kolkata
              </p>
              <p className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                Auto-cleanup: Every {metrics?.config?.cleanupIntervalSeconds || configForm.cleanupIntervalSeconds}s
              </p>
            </div>
          </div>

          {/* Active Cache Namespaces */}
          {Object.keys(currentNamespaceCounts).length > 0 && (
            <div className="rounded-xl border p-3.5 space-y-2" style={subCardStyle}>
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
                  <Layers className="w-3.5 h-3.5" style={{ color: accentAmber }} />
                  Active Cache Namespaces in Memory
                </span>
                <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  Estimated Size: ~{((metrics?.l1Cache?.estimatedSizeBytes || 0) / 1024).toFixed(1)} KB
                </span>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {Object.entries(currentNamespaceCounts).map(([prefix, count]) => (
                  <div
                    key={prefix}
                    className="flex items-center gap-1.5 border px-2.5 py-1 rounded-lg text-xs"
                    style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-primary)" }}
                  >
                    <span className="font-mono font-medium" style={{ color: "var(--text-primary)" }}>
                      {prefix}_
                    </span>
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded font-mono font-bold"
                      style={{ backgroundColor: accentAmberBg, color: accentAmber }}
                    >
                      {count}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmModal({
                          isOpen: true,
                          title: `Purge '${prefix}_' Cache?`,
                          description: "Are you sure you want to delete these cached entries? Active database records are unaffected.",
                          action: () => clearMutation.mutate({ target: "l1", pattern: `${prefix}_` }),
                        })
                      }
                      disabled={clearMutation.isPending}
                      className="ml-1 opacity-70 hover:opacity-100 transition-opacity"
                      style={{ color: accentDanger }}
                      title={`Purge all '${prefix}_' entries`}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Main Controls Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Panel A: Cache Cleanup Operations */}
            <div className="rounded-xl border p-4 space-y-4" style={subCardStyle}>
              <div>
                <h4 className="text-sm font-semibold flex items-center gap-2" style={{ color: "var(--text-primary)" }}>
                  <Zap className="w-4 h-4" style={{ color: accentAmber }} />
                  Cache Cleanup &amp; Maintenance (Mutating Operations)
                </h4>
                <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
                  Prune expired entries without touching live cache, or flush specific cache tiers.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => pruneMutation.mutate()}
                  disabled={pruneMutation.isPending}
                  className="flex items-center gap-1.5 px-3.5 py-2 border rounded-xl text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                  style={{
                    backgroundColor: accentEmeraldBg,
                    borderColor: accentEmeraldBorder,
                    color: accentEmerald,
                  }}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${pruneMutation.isPending ? "animate-spin" : ""}`} />
                  {pruneMutation.isPending ? "Pruning..." : "Prune Expired (L1 & L2)"}
                </button>

                <button
                  type="button"
                  onClick={() => gcMutation.mutate()}
                  disabled={gcMutation.isPending}
                  className="flex items-center gap-1.5 px-3.5 py-2 border rounded-xl text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                  style={{
                    backgroundColor: accentAmberBg,
                    borderColor: accentAmberBorder,
                    color: accentAmber,
                  }}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Compact Memory
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setConfirmModal({
                      isOpen: true,
                      title: "Clear L1 In-Memory Cache?",
                      description:
                        "This flushes cached query responses in Node memory. Subsequent requests automatically rebuild fresh cache from Supabase.",
                      action: () => clearMutation.mutate({ target: "l1" }),
                    })
                  }
                  className="flex items-center gap-1.5 px-3 py-2 border rounded-xl text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    borderColor: "var(--border-secondary)",
                    color: "var(--text-primary)",
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" style={{ color: accentAmber }} />
                  Clear In-Memory Cache
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setConfirmModal({
                      isOpen: true,
                      title: "Clear L2 Disk Fallback Cache?",
                      description:
                        "This removes .json fallback snapshots in backend/.cache. Live memory cache and PostgreSQL tables remain untouched.",
                      action: () => clearMutation.mutate({ target: "disk" }),
                    })
                  }
                  className="flex items-center gap-1.5 px-3 py-2 border rounded-xl text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    borderColor: "var(--border-secondary)",
                    color: "var(--text-primary)",
                  }}
                >
                  <HardDrive className="w-3.5 h-3.5" style={{ color: accentSky }} />
                  Clear Disk Cache
                </button>
              </div>

              {/* Targeted Namespace Invalidation */}
              <div className="pt-3 border-t space-y-2" style={{ borderColor: "var(--border-primary)" }}>
                <label className="block text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                  Targeted Namespace Invalidation (e.g. schedules_, batches_, stats_)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Enter prefix: batches_, stats_..."
                    value={patternInput}
                    onChange={(e) => setPatternInput(e.target.value)}
                    className="flex-1 border rounded-xl px-3 py-1.5 text-xs outline-none font-mono"
                    style={inputStyle}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!patternInput.trim()) return;
                      clearMutation.mutate({ target: "l1", pattern: patternInput.trim() });
                      setPatternInput("");
                    }}
                    disabled={!patternInput.trim() || clearMutation.isPending}
                    className="px-3.5 py-1.5 border rounded-xl text-xs font-medium disabled:opacity-50"
                    style={{
                      backgroundColor: "var(--bg-card)",
                      borderColor: "var(--border-secondary)",
                      color: accentAmber,
                    }}
                  >
                    Invalidate Prefix
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {["batches_", "schedules_", "teachers_", "students_", "demo_sessions_", "payments_", "stats_"].map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => clearMutation.mutate({ target: "l1", pattern: p })}
                      className="text-[10px] border rounded px-2 py-0.5 font-mono transition-opacity hover:opacity-80"
                      style={{
                        backgroundColor: "var(--bg-card)",
                        borderColor: "var(--border-primary)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {p}*
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Panel B: Settings */}
            <div className="rounded-xl border p-4 space-y-4" style={subCardStyle}>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold flex items-center gap-2" style={{ color: "var(--text-primary)" }}>
                    <Sliders className="w-4 h-4" style={{ color: accentAmber }} />
                    Memory Limits &amp; Cleanup Schedules
                  </h4>
                  <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
                    Configure eviction thresholds, periodic sweeps, and disk retention.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => configMutation.mutate({ resetToDefaults: true })}
                  disabled={configMutation.isPending}
                  className="flex items-center gap-1 text-[11px] hover:opacity-80 transition-opacity shrink-0"
                  style={{ color: accentAmber }}
                  title="Reset settings to safe defaults"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset Defaults
                </button>
              </div>

              <div className="space-y-3.5">
                {/* LRU Capacity */}
                <div>
                  <div className="flex justify-between items-center text-xs mb-1">
                    <label className="font-medium" style={{ color: "var(--text-secondary)" }}>
                      LRU Cache Capacity (Max Keys)
                    </label>
                    <span className="font-mono text-xs" style={{ color: accentAmber }}>
                      {configForm.capacity} entries
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      min={25}
                      max={5000}
                      step={25}
                      value={configForm.capacity}
                      onChange={(e) => {
                        const val = Math.min(Math.max(25, Number(e.target.value) || 250), 5000);
                        setConfigForm({ ...configForm, capacity: val });
                        setIsConfigDirty(true);
                      }}
                      className="w-28 border rounded-xl px-3 py-1.5 text-xs outline-none font-mono"
                      style={inputStyle}
                    />
                    <div className="flex flex-wrap gap-1 items-center flex-1">
                      {[
                        { label: "100", val: 100 },
                        { label: "250 (Safe)", val: 250 },
                        { label: "500", val: 500 },
                        { label: "1000", val: 1000 },
                      ].map((p) => (
                        <button
                          key={p.val}
                          type="button"
                          onClick={() => {
                            setConfigForm({ ...configForm, capacity: p.val });
                            setIsConfigDirty(true);
                          }}
                          className="text-[11px] px-2 py-1 rounded-lg border transition-all"
                          style={
                            configForm.capacity === p.val
                              ? {
                                  backgroundColor: accentAmberBg,
                                  borderColor: accentAmberBorder,
                                  color: accentAmber,
                                  fontWeight: 600,
                                }
                              : {
                                  backgroundColor: "var(--bg-card)",
                                  borderColor: "var(--border-primary)",
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Schedules & Thresholds */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
                      Auto-Cleanup Schedule
                    </label>
                    <select
                      value={configForm.cleanupIntervalSeconds}
                      onChange={(e) => {
                        setConfigForm({ ...configForm, cleanupIntervalSeconds: Number(e.target.value) });
                        setIsConfigDirty(true);
                      }}
                      className="w-full border rounded-xl px-3 py-1.5 text-xs outline-none"
                      style={inputStyle}
                    >
                      <option value={30}>Every 30 seconds</option>
                      <option value={60}>Every 60 seconds (Safe Default)</option>
                      <option value={120}>Every 2 minutes</option>
                      <option value={300}>Every 5 minutes</option>
                      <option value={600}>Every 10 minutes</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
                      Memory Pressure Limit
                    </label>
                    <select
                      value={configForm.maxMemoryThresholdMb}
                      onChange={(e) => {
                        setConfigForm({ ...configForm, maxMemoryThresholdMb: Number(e.target.value) });
                        setIsConfigDirty(true);
                      }}
                      className="w-full border rounded-xl px-3 py-1.5 text-xs outline-none"
                      style={inputStyle}
                    >
                      <option value={256}>256 MB (Low RAM)</option>
                      <option value={384}>384 MB (Safe Default)</option>
                      <option value={512}>512 MB (Standard)</option>
                      <option value={1024}>1024 MB (High Capacity)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
                      Disk Cache Retention
                    </label>
                    <select
                      value={configForm.diskCacheMaxAgeHours}
                      onChange={(e) => {
                        setConfigForm({ ...configForm, diskCacheMaxAgeHours: Number(e.target.value) });
                        setIsConfigDirty(true);
                      }}
                      className="w-full border rounded-xl px-3 py-1.5 text-xs outline-none"
                      style={inputStyle}
                    >
                      <option value={6}>6 Hours</option>
                      <option value={12}>12 Hours</option>
                      <option value={24}>24 Hours (Safe Default)</option>
                      <option value={48}>48 Hours</option>
                      <option value={168}>7 Days</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-2 pt-5">
                    <input
                      type="checkbox"
                      id="pressureEviction"
                      checked={configForm.enableMemoryPressureEviction}
                      onChange={(e) => {
                        setConfigForm({ ...configForm, enableMemoryPressureEviction: e.target.checked });
                        setIsConfigDirty(true);
                      }}
                      className="w-4 h-4 rounded accent-amber-500"
                    />
                    <label htmlFor="pressureEviction" className="text-xs cursor-pointer" style={{ color: "var(--text-secondary)" }}>
                      Auto-evict LRU on memory threshold
                    </label>
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => configMutation.mutate(configForm)}
                    disabled={configMutation.isPending}
                    className="flex items-center gap-1.5 px-4 py-2 brand-gradient text-black rounded-xl text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity"
                  >
                    {configMutation.isPending ? "Saving Settings..." : "Save Optimization Settings"}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            className="border rounded-xl p-3 flex items-start gap-2.5 text-xs"
            style={{ backgroundColor: accentAmberBg, borderColor: accentAmberBorder, color: accentAmber }}
          >
            <Info className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">Safe Defaults Guard: </span>
              Cache maintenance affects only temporary in-memory and disk cache snapshots. Student, batch, teacher, payment, and schedule records in Supabase are never altered.
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CODE AUDIT */}
      {activeTab === "code" && (
        <div className="space-y-4">
          <div className="rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3" style={subCardStyle}>
            <div>
              <h4 className="text-sm font-semibold flex items-center gap-2 mb-1" style={{ color: "var(--text-primary)" }}>
                <FileCode2 className="w-4 h-4" style={{ color: accentAmber }} />
                Architecture &amp; Dead Code Audit (Read-Only Scan)
              </h4>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                Verifies clean controller-service-util separation and checks workspace files for legacy stubs or unused exports.
              </p>
            </div>
            <button
              type="button"
              onClick={() => refetchAudit()}
              disabled={isAuditing}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-opacity hover:opacity-90 shrink-0 disabled:opacity-50"
              style={{ backgroundColor: accentAmberBg, borderColor: accentAmberBorder, color: accentAmber }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isAuditing ? "animate-spin" : ""}`} />
              {isAuditing ? "Scanning Code..." : "Run Live Code Audit"}
            </button>
          </div>

          <div className="overflow-x-auto border rounded-xl" style={{ borderColor: "var(--border-primary)" }}>
            <table className="w-full text-left text-xs">
              <thead style={{ backgroundColor: "var(--bg-card-sub)", color: "var(--text-secondary)" }}>
                <tr className="border-b" style={{ borderColor: "var(--border-primary)" }}>
                  <th className="py-2.5 px-3 font-semibold">Module / File</th>
                  <th className="py-2.5 px-3 font-semibold">Finding / Layer</th>
                  <th className="py-2.5 px-3 font-semibold">Classification</th>
                  <th className="py-2.5 px-3 font-semibold">Details</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: "var(--border-primary)", color: "var(--text-primary)" }}>
                {(auditData?.codeAudit || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 px-3 text-center" style={{ color: "var(--text-muted)" }}>
                      {isAuditing ? "Scanning codebase..." : "Click Run Live Code Audit to inspect repository symbols."}
                    </td>
                  </tr>
                )}
                {(auditData?.codeAudit || []).map((item: any, idx: number) => {
                  const isSafe = Boolean(item.safeToRemove);
                  const isCandidate = String(item.status || "").toLowerCase().includes("candidate");
                  return (
                    <tr key={item.id || idx} style={{ borderColor: "var(--border-primary)" }}>
                      <td className="py-2.5 px-3 font-mono text-[11px] font-medium" style={{ color: accentAmber }}>
                        {item.file || "—"}
                      </td>
                      <td className="py-2.5 px-3 font-semibold">{item.name || "—"}</td>
                      <td className="py-2.5 px-3">
                        <span
                          className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                          style={
                            isCandidate
                              ? { backgroundColor: accentAmberBg, borderColor: accentAmberBorder, color: accentAmber }
                              : { backgroundColor: accentEmeraldBg, borderColor: accentEmeraldBorder, color: accentEmerald }
                          }
                        >
                          {item.status || "Audited"}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[11px] max-w-xs" style={{ color: "var(--text-secondary)" }}>
                        {item.details || "—"}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {item.preview && (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewModal({
                                  isOpen: true,
                                  title: `Preview: ${item.name}`,
                                  subtitle: item.file,
                                  snippet: item.preview,
                                  details: item.details,
                                  actionLabel: isSafe ? "Proceed to Review" : undefined,
                                  onExecute: isSafe
                                    ? () => {
                                        setPreviewModal(null);
                                        setConfirmModal({
                                          isOpen: true,
                                          title: `Review ${item.name}?`,
                                          description: "Record approval action for repository review.",
                                          action: () => executeCleanupMutation.mutate({ action: "clean_code_stubs", targetId: item.id }),
                                        });
                                      }
                                    : undefined,
                                })
                              }
                              className="px-2 py-1 border rounded-lg text-[11px] flex items-center gap-1"
                              style={{
                                backgroundColor: "var(--bg-card-sub)",
                                borderColor: "var(--border-secondary)",
                                color: "var(--text-primary)",
                              }}
                            >
                              <Eye className="w-3 h-3" style={{ color: accentAmber }} />
                              Preview
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: DEPENDENCY AUDIT */}
      {activeTab === "dependencies" && (
        <div className="space-y-4">
          <div className="rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3" style={subCardStyle}>
            <div>
              <h4 className="text-sm font-semibold flex items-center gap-2 mb-1" style={{ color: "var(--text-primary)" }}>
                <PackageCheck className="w-4 h-4" style={{ color: accentAmber }} />
                Package &amp; Dependency Audit (Read-Only Scan)
              </h4>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                Checks root, backend, and frontend manifests dynamically against source import graphs.
              </p>
            </div>
            <button
              type="button"
              onClick={() => refetchAudit()}
              disabled={isAuditing}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-opacity hover:opacity-90 shrink-0 disabled:opacity-50"
              style={{ backgroundColor: accentAmberBg, borderColor: accentAmberBorder, color: accentAmber }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isAuditing ? "animate-spin" : ""}`} />
              {isAuditing ? "Auditing Packages..." : "Run Package Audit"}
            </button>
          </div>

          <div className="overflow-x-auto border rounded-xl" style={{ borderColor: "var(--border-primary)" }}>
            <table className="w-full text-left text-xs">
              <thead style={{ backgroundColor: "var(--bg-card-sub)", color: "var(--text-secondary)" }}>
                <tr className="border-b" style={{ borderColor: "var(--border-primary)" }}>
                  <th className="py-2.5 px-3 font-semibold">Package</th>
                  <th className="py-2.5 px-3 font-semibold">Manifest</th>
                  <th className="py-2.5 px-3 font-semibold">Classification</th>
                  <th className="py-2.5 px-3 font-semibold">Notes</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: "var(--border-primary)", color: "var(--text-primary)" }}>
                {(auditData?.dependencyAudit || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 px-3 text-center" style={{ color: "var(--text-muted)" }}>
                      {isAuditing ? "Scanning workspace packages..." : "Run Package Audit to inspect dependencies."}
                    </td>
                  </tr>
                )}
                {(auditData?.dependencyAudit || []).map((item: any, idx: number) => {
                  const isUnused =
                    String(item.classification || "").toLowerCase().includes("unused") ||
                    String(item.classification || "").toLowerCase().includes("candidate");
                  return (
                    <tr key={item.id || idx} style={{ borderColor: "var(--border-primary)" }}>
                      <td className="py-2.5 px-3 font-mono font-semibold" style={{ color: accentAmber }}>
                        {item.package}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {item.location}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                          style={
                            isUnused
                              ? { backgroundColor: accentAmberBg, borderColor: accentAmberBorder, color: accentAmber }
                              : { backgroundColor: accentEmeraldBg, borderColor: accentEmeraldBorder, color: accentEmerald }
                          }
                        >
                          {item.classification}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[11px] max-w-sm" style={{ color: "var(--text-secondary)" }}>
                        {item.details}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {item.preview && (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewModal({
                                isOpen: true,
                                title: `Package Review: ${item.package}`,
                                subtitle: `Location: ${item.location}`,
                                snippet: item.preview,
                                details: `${item.details}\nUninstall candidates require explicit confirmation in terminal.`,
                              })
                            }
                            className="px-2 py-1 border rounded-lg text-[11px] inline-flex items-center gap-1"
                            style={{
                              backgroundColor: "var(--bg-card-sub)",
                              borderColor: "var(--border-secondary)",
                              color: "var(--text-primary)",
                            }}
                          >
                            <Eye className="w-3 h-3" style={{ color: accentAmber }} />
                            Preview
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: SQL & DB AUDIT */}
      {activeTab === "sql" && (
        <div className="space-y-4">
          <div className="rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3" style={subCardStyle}>
            <div>
              <h4 className="text-sm font-semibold flex items-center gap-2 mb-1" style={{ color: "var(--text-primary)" }}>
                <Database className="w-4 h-4" style={{ color: accentAmber }} />
                PostgreSQL &amp; Supabase Schema Audit (Read-Only)
              </h4>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                Verifies active schema tables, B-Tree indexes, and PL/pgSQL functions/triggers without reading credentials.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setPreviewModal({
                    isOpen: true,
                    title: "Supabase Schema Verification Query",
                    subtitle: "Read-Only PostgreSQL Inspection",
                    snippet: `-- Reference schema tables: ${auditData?.summary?.tablesTracked ?? "scanned on audit"}\n-- Active B-Tree indexes: ${auditData?.summary?.indexesActive ?? "scanned on audit"}\nSELECT tablename FROM pg_tables WHERE schemaname = 'public';`,
                    details:
                      "Read-only schema inspection query. No database objects are altered or dropped automatically.",
                  })
                }
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors shrink-0"
                style={{
                  backgroundColor: "var(--bg-card)",
                  borderColor: "var(--border-secondary)",
                  color: "var(--text-primary)",
                }}
              >
                <Code className="w-3.5 h-3.5" style={{ color: accentAmber }} />
                Preview Verification SQL
              </button>
              <button
                type="button"
                onClick={() => refetchAudit()}
                disabled={isAuditing}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-opacity hover:opacity-90 shrink-0 disabled:opacity-50"
                style={{ backgroundColor: accentAmberBg, borderColor: accentAmberBorder, color: accentAmber }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isAuditing ? "animate-spin" : ""}`} />
                {isAuditing ? "Auditing DB..." : "Run Database Audit"}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border rounded-xl" style={{ borderColor: "var(--border-primary)" }}>
            <table className="w-full text-left text-xs">
              <thead style={{ backgroundColor: "var(--bg-card-sub)", color: "var(--text-secondary)" }}>
                <tr className="border-b" style={{ borderColor: "var(--border-primary)" }}>
                  <th className="py-2.5 px-3 font-semibold">Database Object</th>
                  <th className="py-2.5 px-3 font-semibold">Type</th>
                  <th className="py-2.5 px-3 font-semibold">Schema</th>
                  <th className="py-2.5 px-3 font-semibold">Classification</th>
                  <th className="py-2.5 px-3 font-semibold">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: "var(--border-primary)", color: "var(--text-primary)" }}>
                {(auditData?.sqlAudit || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 px-3 text-center" style={{ color: "var(--text-muted)" }}>
                      {isAuditing ? "Auditing schema..." : "Run Database Audit to inspect Supabase schema parity."}
                    </td>
                  </tr>
                )}
                {(auditData?.sqlAudit || []).map((item: any, idx: number) => (
                  <tr key={item.id || idx} style={{ borderColor: "var(--border-primary)" }}>
                    <td className="py-2.5 px-3 font-mono font-semibold" style={{ color: accentEmerald }}>
                      {item.object}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {item.type}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {item.schema || "public"}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                        style={{
                          backgroundColor: accentEmeraldBg,
                          borderColor: accentEmeraldBorder,
                          color: accentEmerald,
                        }}
                      >
                        {item.classification}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {item.details}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: PERSISTED CLEANUP HISTORY */}
      {activeTab === "history" && (
        <div className="space-y-4">
          <div className="rounded-xl border p-4 flex items-center justify-between gap-3" style={subCardStyle}>
            <div>
              <h4 className="text-sm font-semibold flex items-center gap-2 mb-1" style={{ color: "var(--text-primary)" }}>
                <History className="w-4 h-4" style={{ color: accentAmber }} />
                Audit &amp; Cleanup History Log
              </h4>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                Persisted record of audits, cache purges, memory compactions, and settings changes.
              </p>
            </div>
            <button
              type="button"
              onClick={() => clearHistoryMutation.mutate()}
              disabled={clearHistoryMutation.isPending || cleanupLogs.length === 0}
              className="text-xs transition-opacity hover:opacity-80 disabled:opacity-40"
              style={{ color: "var(--text-muted)" }}
            >
              Clear Log
            </button>
          </div>

          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {isHistoryFetching && cleanupLogs.length === 0 ? (
              <p className="text-xs text-center py-6" style={{ color: "var(--text-muted)" }}>
                Loading history...
              </p>
            ) : cleanupLogs.length === 0 ? (
              <p className="text-xs text-center py-6" style={{ color: "var(--text-muted)" }}>
                No cleanup or audit events logged yet. Run an audit or cache operation to record activity.
              </p>
            ) : (
              cleanupLogs.map((log) => (
                <div
                  key={log.id}
                  className="border rounded-xl p-3 flex items-start gap-3 text-xs"
                  style={subCardStyle}
                >
                  <div className="mt-0.5 shrink-0">
                    {log.status === "success" ? (
                      <CheckCircle2 className="w-4 h-4" style={{ color: accentEmerald }} />
                    ) : log.status === "warning" ? (
                      <AlertCircle className="w-4 h-4" style={{ color: accentAmber }} />
                    ) : (
                      <Info className="w-4 h-4" style={{ color: accentSky }} />
                    )}
                  </div>
                  <div className="flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                        {log.action}
                      </span>
                      <span className="font-mono text-[10px] shrink-0" style={{ color: "var(--text-muted)" }}>
                        {formatTimestamp(log.timestamp)}
                      </span>
                    </div>
                    <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {log.detail}
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Preview Modal */}
      <AnimatePresence>
        {previewModal && previewModal.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="border rounded-2xl p-5 max-w-lg w-full space-y-4 shadow-2xl"
              style={cardSurfaceStyle}
            >
              <div
                className="flex items-center justify-between border-b pb-3"
                style={{ borderColor: "var(--border-primary)" }}
              >
                <div className="flex items-center gap-2.5">
                  <Eye className="w-5 h-5 shrink-0" style={{ color: accentAmber }} />
                  <div>
                    <h4 className="font-bold text-sm sm:text-base" style={{ color: "var(--text-primary)" }}>
                      {previewModal.title}
                    </h4>
                    {previewModal.subtitle && (
                      <p className="text-[11px] font-mono" style={{ color: "var(--text-muted)" }}>
                        {previewModal.subtitle}
                      </p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewModal(null)}
                  className="text-xs px-2 py-1 rounded-lg hover:opacity-80"
                  style={{ color: "var(--text-muted)" }}
                >
                  ✕
                </button>
              </div>

              {previewModal.snippet && (
                <div
                  className="border rounded-xl p-3 font-mono text-xs overflow-x-auto max-h-48 whitespace-pre"
                  style={{
                    backgroundColor: "var(--bg-card-sub)",
                    borderColor: "var(--border-primary)",
                    color: accentAmber,
                  }}
                >
                  {previewModal.snippet}
                </div>
              )}

              <p className="text-xs leading-relaxed whitespace-pre-line" style={{ color: "var(--text-secondary)" }}>
                {previewModal.details}
              </p>

              <div
                className="flex justify-end gap-2 pt-2 border-t"
                style={{ borderColor: "var(--border-primary)" }}
              >
                <button
                  type="button"
                  onClick={() => setPreviewModal(null)}
                  className="px-4 py-2 border rounded-xl text-xs font-semibold"
                  style={{
                    backgroundColor: "var(--bg-subtle)",
                    borderColor: "var(--border-secondary)",
                    color: "var(--text-primary)",
                  }}
                >
                  Close Preview
                </button>
                {previewModal.onExecute && previewModal.actionLabel && (
                  <button
                    type="button"
                    onClick={() => previewModal.onExecute!()}
                    className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-black rounded-xl text-xs font-semibold transition-colors"
                  >
                    {previewModal.actionLabel}
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Confirmation Modal */}
      <AnimatePresence>
        {confirmModal && confirmModal.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="border rounded-2xl p-5 max-w-md w-full space-y-4 shadow-2xl"
              style={cardSurfaceStyle}
            >
              <div className="flex items-center gap-3" style={{ color: accentDanger }}>
                <AlertCircle className="w-6 h-6 shrink-0" />
                <h4 className="font-bold text-base" style={{ color: "var(--text-primary)" }}>
                  {confirmModal.title}
                </h4>
              </div>
              <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {confirmModal.description}
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setConfirmModal(null)}
                  className="px-4 py-2 border rounded-xl text-xs font-semibold"
                  style={{
                    backgroundColor: "var(--bg-subtle)",
                    borderColor: "var(--border-secondary)",
                    color: "var(--text-primary)",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => confirmModal.action()}
                  disabled={clearMutation.isPending || executeCleanupMutation.isPending}
                  className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-semibold transition-colors disabled:opacity-50"
                >
                  {clearMutation.isPending || executeCleanupMutation.isPending ? "Processing..." : "Confirm"}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
