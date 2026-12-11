"use client";

import { useState, useMemo, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuthStore } from "@/store/authStore";
import { useSearchStore } from "@/store/searchStore";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/axios";
import { usePermissions } from "@/hooks/usePermissions";
import { useTheme } from "@/context/ThemeContext";
import { DemoConversionSection } from "@/components/dashboard/DemoConversionSection";
import Link from "next/link";
import {
  Users,
  BookOpen,
  Clock,
  AlertCircle,
  Calendar,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  ArrowRight,
  Sparkles,
  Code2,
  Bot,
  Brain,
  Terminal,
  Smartphone,
} from "lucide-react";
import dynamic from "next/dynamic";

const ActiveBatchesAnalyticsModal = dynamic(
  () => import("@/components/batches/ActiveBatchesAnalyticsModal").then((mod) => mod.ActiveBatchesAnalyticsModal || mod.default),
  { ssr: false, loading: () => null }
);

const WeeklyClassesChart = dynamic(
  () => import("@/components/dashboard/WeeklyClassesChart"),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full flex items-center justify-center">
        <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    ),
  }
);

export default function DashboardPage() {
  const { user } = useAuthStore();
  const { setSearchQuery } = useSearchStore();
  const queryClient = useQueryClient();
  const { isAdmin, isSubAdmin, canRead } = usePermissions();
  const { isDark } = useTheme();
  const router = useRouter();

  useEffect(() => {
    if (user?.role === "Sales Person") {
      router.replace("/dashboard/demo-sessions");
    }
  }, [user, router]);

  const canViewDemoConversion = isAdmin || (isSubAdmin && canRead("demoSessions"));
  const [showAllLiveTeachers, setShowAllLiveTeachers] = useState(false);
  const [showActiveAnalyticsModal, setShowActiveAnalyticsModal] = useState(false);

  const { data: stats, isLoading, refetch, isRefetching } = useQuery({
    queryKey: ["dashboard-stats"],
    queryFn: async () => (await api.get("/stats")).data,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchInterval: false,
  });

  const handleCourseFilterClick = (searchFilter: string) => {
    setSearchQuery(searchFilter);
    router.push("/dashboard/students");
  };

  const courseCards = useMemo(() => {
    const cd = stats?.courseDistribution;
    if (!cd) return [];
    const total = cd.totalStudents || 1;

    return [
      {
        key: "earlyLogic",
        title: "EarlyLogic",
        badge: "Age 4–7",
        count: cd.earlyLogic?.count ?? 0,
        activeCount: cd.earlyLogic?.activeCount ?? 0,
        pct: Math.round(((cd.earlyLogic?.count ?? 0) / total) * 100),
        icon: Sparkles,
        searchFilter: "Early",
        desc: "Logic & Scratch Jr",
      },
      {
        key: "scratch",
        title: "Scratch",
        badge: "Age 8–15",
        count: cd.scratch?.count ?? 0,
        activeCount: cd.scratch?.activeCount ?? 0,
        pct: Math.round(((cd.scratch?.count ?? 0) / total) * 100),
        icon: Code2,
        searchFilter: "Scratch",
        desc: "Blocks & Game Design",
      },
      {
        key: "robotics",
        title: "Robotics",
        badge: "Hardware",
        count: cd.robotics?.count ?? 0,
        activeCount: cd.robotics?.activeCount ?? 0,
        pct: Math.round(((cd.robotics?.count ?? 0) / total) * 100),
        icon: Bot,
        searchFilter: "Robotics",
        desc: "Circuits, IoT & Sensors",
      },
      {
        key: "aiCoding",
        title: "AI Coding",
        badge: "AI & ML",
        count: cd.aiCoding?.count ?? 0,
        activeCount: cd.aiCoding?.activeCount ?? 0,
        pct: Math.round(((cd.aiCoding?.count ?? 0) / total) * 100),
        icon: Brain,
        searchFilter: "AI",
        desc: "Machine Learning",
      },
      {
        key: "python",
        title: "Python",
        badge: "Coding",
        count: cd.python?.count ?? 0,
        activeCount: cd.python?.activeCount ?? 0,
        pct: Math.round(((cd.python?.count ?? 0) / total) * 100),
        icon: Terminal,
        searchFilter: "Python",
        desc: "Algorithms & Scripting",
      },
      {
        key: "appDevelopment",
        title: "App Dev",
        badge: "Mobile",
        count: cd.appDevelopment?.count ?? 0,
        activeCount: cd.appDevelopment?.activeCount ?? 0,
        pct: Math.round(((cd.appDevelopment?.count ?? 0) / total) * 100),
        icon: Smartphone,
        searchFilter: "App",
        desc: "Mobile UI & Apps",
      },
    ];
  }, [stats?.courseDistribution]);

  const statCards = useMemo(
    () => [
      ...(isAdmin
        ? [
            {
              label: "Total Teachers",
              value: stats?.totalTeachers ?? "—",
              icon: Users,
              isAlert: false,
              isPositive: false,
            },
          ]
        : []),
      {
        label: "Active Batches",
        value: stats?.activeBatches ?? "—",
        sub: stats?.totalBatches != null ? `of ${stats.totalBatches} total` : "",
        icon: BookOpen,
        isAlert: false,
        isPositive: false,
      },
      {
        label: "Hours This Week",
        value: stats?.hoursScheduled ?? "—",
        sub: stats?.todayClasses != null ? `${stats.todayClasses} classes today` : "",
        icon: Clock,
        isAlert: false,
        isPositive: false,
      },
      ...(isAdmin
        ? [
            {
              label: "Conflicts",
              value: stats?.conflicts ?? "—",
              icon: AlertCircle,
              isAlert: (stats?.conflicts ?? 0) > 0,
              isPositive: stats?.conflicts === 0,
            },
          ]
        : []),
    ],
    [isAdmin, stats]
  );

  const weekData = useMemo(
    () =>
      stats?.weekData ?? [
        { day: "Mon", classes: 0 },
        { day: "Tue", classes: 0 },
        { day: "Wed", classes: 0 },
        { day: "Thu", classes: 0 },
        { day: "Fri", classes: 0 },
        { day: "Sat", classes: 0 },
        { day: "Sun", classes: 0 },
      ],
    [stats?.weekData]
  );

  const liveTeachers = useMemo(() => stats?.liveTeachers ?? [], [stats?.liveTeachers]);

  const cardSurfaceStyle = {
    backgroundColor: "var(--bg-card)",
    borderColor: "var(--border-primary)",
    boxShadow: isDark ? "none" : "0 1px 3px 0 rgba(15, 23, 42, 0.04)",
  };

  return (
    <div className="space-y-5 sm:space-y-6 w-full min-w-0">
      {/* Minimal Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight" style={{ color: "var(--text-primary)" }}>
            Dashboard
          </h1>
          <p className="text-xs sm:text-sm mt-0.5" style={{ color: "var(--text-muted)" }}>
            {new Date().toLocaleDateString("en-US", {
              weekday: "long",
              year: "numeric",
              month: "long",
              day: "numeric",
            })}
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <div
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium"
            style={{
              backgroundColor: isDark ? "rgba(16, 185, 129, 0.08)" : "#ECFDF5",
              borderColor: isDark ? "rgba(16, 185, 129, 0.2)" : "#A7F3D0",
              color: isDark ? "#34D399" : "#047857",
            }}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Live
          </div>
          <button
            type="button"
            onClick={() => {
              refetch();
              queryClient.invalidateQueries({ queryKey: ["demo-conversion"] });
            }}
            disabled={isRefetching}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-primary)",
              color: "var(--text-secondary)",
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefetching ? "animate-spin" : ""}`} />
            {isRefetching ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {statCards.map((stat, i) => {
          const isActiveBatchesCard = stat.label === "Active Batches";
          const IconComp = stat.icon;
          const valueColor = stat.isAlert
            ? isDark
              ? "#F87171"
              : "#B91C1C"
            : stat.isPositive
            ? isDark
              ? "#34D399"
              : "#047857"
            : "var(--text-primary)";

          return (
            <div
              key={i}
              onClick={() => {
                if (isActiveBatchesCard) setShowActiveAnalyticsModal(true);
              }}
              className={`p-4 sm:p-5 rounded-2xl border transition-colors ${
                isActiveBatchesCard ? "cursor-pointer group" : ""
              }`}
              style={cardSurfaceStyle}
            >
              <div className="flex items-center justify-between gap-2 mb-3">
                <span className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>
                  {stat.label}
                </span>
                <div
                  className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: "var(--bg-card-sub)",
                    borderColor: "var(--border-primary)",
                    color: stat.isAlert
                      ? isDark
                        ? "#F87171"
                        : "#B91C1C"
                      : isDark
                      ? "#FBBF24"
                      : "#B45309",
                  }}
                >
                  <IconComp className="w-4 h-4" />
                </div>
              </div>

              <div className="text-2xl sm:text-3xl font-bold tabular-nums tracking-tight" style={{ color: valueColor }}>
                {isLoading ? "—" : stat.value}
              </div>

              <div className="mt-1.5 flex items-center justify-between gap-2 min-h-[16px]">
                {stat.sub ? (
                  <span className="text-[11px] truncate" style={{ color: "var(--text-muted)" }}>
                    {stat.sub}
                  </span>
                ) : (
                  <span />
                )}
                {isActiveBatchesCard && (
                  <span
                    className="text-[11px] font-medium group-hover:underline shrink-0"
                    style={{ color: isDark ? "#FBBF24" : "#B45309" }}
                  >
                    Analytics →
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Demo Conversion Rate & Admission Analytics */}
      {canViewDemoConversion && <DemoConversionSection />}

      {/* Student Enrollment by Course */}
      {isAdmin && (
        <section className="rounded-2xl border p-4 sm:p-6 space-y-4" style={cardSurfaceStyle}>
          <div
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-4 border-b"
            style={{ borderColor: "var(--border-primary)" }}
          >
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-semibold tracking-tight" style={{ color: "var(--text-primary)" }}>
                  Student Enrollment by Course
                </h2>
                {stats?.courseDistribution && (
                  <>
                    <span
                      className="text-[11px] font-medium px-2 py-0.5 rounded-md border tabular-nums"
                      style={{
                        backgroundColor: "var(--bg-card-sub)",
                        borderColor: "var(--border-primary)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {stats.courseDistribution.totalStudents} enrolled
                    </span>
                    <span
                      className="text-[11px] font-medium px-2 py-0.5 rounded-md border tabular-nums"
                      style={{
                        backgroundColor: isDark ? "rgba(16, 185, 129, 0.08)" : "#ECFDF5",
                        borderColor: isDark ? "rgba(16, 185, 129, 0.25)" : "#A7F3D0",
                        color: isDark ? "#34D399" : "#047857",
                      }}
                    >
                      {stats.courseDistribution.totalActiveStudents} active
                    </span>
                  </>
                )}
              </div>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
                Select a learning track to filter students
              </p>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap self-start sm:self-auto">
              {stats?.courseDistribution?.other?.count > 0 && (
                <button
                  type="button"
                  onClick={() => handleCourseFilterClick("")}
                  className="text-xs font-medium px-2.5 py-1 rounded-lg border transition-colors cursor-pointer"
                  style={{
                    backgroundColor: "var(--bg-card-sub)",
                    borderColor: "var(--border-primary)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {stats.courseDistribution.other.count} unassigned
                </button>
              )}
              <Link
                href="/dashboard/students"
                className="text-xs font-medium flex items-center gap-1 hover:underline"
                style={{ color: isDark ? "#FBBF24" : "#B45309" }}
              >
                <span>All Students</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {isLoading
              ? Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-xl border animate-pulse h-28"
                    style={{ backgroundColor: "var(--bg-card-sub)", borderColor: "var(--border-primary)" }}
                  />
                ))
              : courseCards.map((card) => {
                  const IconComponent = card.icon;
                  return (
                    <button
                      type="button"
                      key={card.key}
                      onClick={() => handleCourseFilterClick(card.searchFilter)}
                      className="text-left p-3.5 rounded-xl border transition-colors cursor-pointer group flex flex-col justify-between gap-2.5"
                      style={{
                        backgroundColor: "var(--bg-card-sub)",
                        borderColor: "var(--border-primary)",
                      }}
                    >
                      <div className="w-full space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div
                            className="w-7 h-7 rounded-lg border flex items-center justify-center shrink-0"
                            style={{
                              backgroundColor: "var(--bg-card)",
                              borderColor: "var(--border-primary)",
                              color: isDark ? "#FBBF24" : "#B45309",
                            }}
                          >
                            <IconComponent className="w-3.5 h-3.5" />
                          </div>
                          <span
                            className="text-[10px] font-medium px-1.5 py-0.5 rounded border"
                            style={{
                              backgroundColor: "var(--bg-card)",
                              borderColor: "var(--border-primary)",
                              color: "var(--text-muted)",
                            }}
                          >
                            {card.badge}
                          </span>
                        </div>

                        <div>
                          <h3 className="text-xs font-semibold truncate" style={{ color: "var(--text-primary)" }}>
                            {card.title}
                          </h3>
                          <p className="text-[10px] truncate mt-0.5" style={{ color: "var(--text-muted)" }}>
                            {card.desc}
                          </p>
                        </div>
                      </div>

                      <div
                        className="w-full space-y-1.5 pt-2 border-t"
                        style={{ borderColor: "var(--border-primary)" }}
                      >
                        <div className="flex items-baseline justify-between">
                          <span className="text-xl font-bold tabular-nums" style={{ color: "var(--text-primary)" }}>
                            {card.count}
                          </span>
                          <span
                            className="text-[10px] font-medium tabular-nums"
                            style={{ color: isDark ? "#34D399" : "#047857" }}
                          >
                            {card.activeCount} active
                          </span>
                        </div>
                        <div
                          className="w-full h-1 rounded-full overflow-hidden"
                          style={{ backgroundColor: "var(--bg-subtle)" }}
                        >
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{
                              width: `${Math.max(4, card.pct)}%`,
                              backgroundColor: isDark ? "#F59E0B" : "#D97706",
                            }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10px]" style={{ color: "var(--text-muted)" }}>
                          <span className="tabular-nums">{card.pct}% share</span>
                          <span className="opacity-0 group-hover:opacity-100 transition-opacity font-medium">→</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
          </div>
        </section>
      )}

      {/* Operations Row: Weekly Schedule + Live Teacher Status */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5 min-w-0">
        {/* Weekly Chart */}
        <div
          className={`${isAdmin ? "lg:col-span-2" : "lg:col-span-3"} rounded-2xl border p-4 sm:p-6 min-w-0`}
          style={cardSurfaceStyle}
        >
          <div className="flex items-center justify-between mb-4 sm:mb-5">
            <div>
              <h3 className="font-semibold text-sm sm:text-base" style={{ color: "var(--text-primary)" }}>
                Weekly Classes
              </h3>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                Scheduled sessions for the current week
              </p>
            </div>
            <div
              className="flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg border"
              style={{
                backgroundColor: "var(--bg-card-sub)",
                borderColor: "var(--border-primary)",
                color: isDark ? "#FBBF24" : "#B45309",
              }}
            >
              <Calendar className="w-3.5 h-3.5" />
              This Week
            </div>
          </div>
          <div className="h-52 sm:h-60 w-full min-w-0">
            {isLoading ? (
              <div className="h-full flex items-center justify-center">
                <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : (
              <WeeklyClassesChart weekData={weekData} />
            )}
          </div>
        </div>

        {/* Live Teacher Status */}
        {isAdmin && (
          <div className="rounded-2xl border p-4 sm:p-6 flex flex-col min-w-0" style={cardSurfaceStyle}>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="font-semibold text-sm sm:text-base" style={{ color: "var(--text-primary)" }}>
                  Live Teachers
                </h3>
                <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                  Current session availability
                </p>
              </div>
              <Link
                href="/dashboard/teachers"
                className="text-xs font-medium px-2.5 py-1 rounded-lg border transition-colors"
                style={{
                  backgroundColor: "var(--bg-card-sub)",
                  borderColor: "var(--border-primary)",
                  color: isDark ? "#FBBF24" : "#B45309",
                }}
              >
                Timings →
              </Link>
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto">
              {isLoading ? (
                <div className="py-10 text-center">
                  <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                  <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                    Loading teachers…
                  </p>
                </div>
              ) : liveTeachers.length === 0 ? (
                <div className="py-10 text-center">
                  <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                    No teachers found
                  </p>
                </div>
              ) : (
                <>
                  {(showAllLiveTeachers ? liveTeachers : liveTeachers.slice(0, 4)).map((t: any, i: number) => {
                    const statusColor =
                      t.status === "In Class" || t.status === "Class Starting Soon"
                        ? isDark
                          ? "#FBBF24"
                          : "#B45309"
                        : t.status === "Available"
                        ? isDark
                          ? "#34D399"
                          : "#047857"
                        : "var(--text-muted)";

                    const dotBg =
                      t.status === "In Class" || t.status === "Class Starting Soon"
                        ? "#F59E0B"
                        : t.status === "Available"
                        ? "#10B981"
                        : isDark
                        ? "#525252"
                        : "#9CA3AF";

                    return (
                      <div
                        key={t._id || i}
                        className="flex items-center justify-between py-2.5 px-3 rounded-xl border transition-colors"
                        style={{
                          backgroundColor: "var(--bg-card-sub)",
                          borderColor: "var(--border-primary)",
                        }}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className="w-7 h-7 rounded-full border flex items-center justify-center text-xs font-semibold shrink-0"
                            style={{
                              backgroundColor: isDark ? "rgba(245, 158, 11, 0.14)" : "#FFF7E6",
                              borderColor: isDark ? "rgba(245, 158, 11, 0.3)" : "#FDE68A",
                              color: isDark ? "#FBBF24" : "#B45309",
                            }}
                          >
                            {t.name.charAt(0)}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-medium truncate" style={{ color: "var(--text-primary)" }}>
                              {t.name}
                            </p>
                            <p className="text-[10px] truncate" style={{ color: "var(--text-muted)" }}>
                              {t.subject}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-0.5 shrink-0 ml-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                t.status === "In Class" ? "animate-pulse" : ""
                              }`}
                              style={{ backgroundColor: dotBg }}
                            />
                            <span className="text-[11px] font-medium whitespace-nowrap" style={{ color: statusColor }}>
                              {t.status}
                            </span>
                          </div>
                          {t.status === "In Class" && t.minutesLeft != null ? (
                            <span className="text-[10px] font-mono tabular-nums" style={{ color: statusColor }}>
                              {t.minutesLeft}m left
                            </span>
                          ) : t.startsInMinutes != null && t.startsInMinutes <= 60 ? (
                            <span className="text-[10px] font-mono tabular-nums" style={{ color: statusColor }}>
                              in {t.startsInMinutes}m
                            </span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}

                  {liveTeachers.length > 4 && (
                    <button
                      type="button"
                      onClick={() => setShowAllLiveTeachers(!showAllLiveTeachers)}
                      className="w-full mt-2 py-2 text-center text-xs font-medium rounded-xl border transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                      style={{
                        backgroundColor: "var(--bg-card-sub)",
                        borderColor: "var(--border-primary)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {showAllLiveTeachers ? (
                        <>
                          Show less <ChevronUp className="w-3.5 h-3.5" />
                        </>
                      ) : (
                        <>
                          Show all ({liveTeachers.length - 4} more) <ChevronDown className="w-3.5 h-3.5" />
                        </>
                      )}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {showActiveAnalyticsModal && (
        <ActiveBatchesAnalyticsModal onClose={() => setShowActiveAnalyticsModal(false)} />
      )}
    </div>
  );
}
