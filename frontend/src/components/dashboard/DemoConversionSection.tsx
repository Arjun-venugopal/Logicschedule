"use client";

import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/axios";
import { useTheme } from "@/context/ThemeContext";
import dynamic from "next/dynamic";
import { Calendar, Sparkles, Brain, Code2 } from "lucide-react";
import type { CourseConversionItem, MonthlyTrendItem } from "./DemoConversionCharts";

const CourseConversionBarChart = dynamic(
  () => import("./DemoConversionCharts").then((m) => m.CourseConversionBarChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full flex items-center justify-center">
        <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    ),
  }
);

const MonthlyConversionTrendChart = dynamic(
  () => import("./DemoConversionCharts").then((m) => m.MonthlyConversionTrendChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full flex items-center justify-center">
        <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    ),
  }
);

const MONTH_OPTIONS = [
  { value: 1, label: "January" },
  { value: 2, label: "February" },
  { value: 3, label: "March" },
  { value: 4, label: "April" },
  { value: 5, label: "May" },
  { value: 6, label: "June" },
  { value: 7, label: "July" },
  { value: 8, label: "August" },
  { value: 9, label: "September" },
  { value: 10, label: "October" },
  { value: 11, label: "November" },
  { value: 12, label: "December" },
];

function getInitialKolkataMonthYear() {
  const str = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const [y, m] = str.split("-").map(Number);
  return {
    year: y || new Date().getFullYear(),
    month: m || new Date().getMonth() + 1,
  };
}

export function DemoConversionSection() {
  const { isDark } = useTheme();
  const initial = useMemo(() => getInitialKolkataMonthYear(), []);

  const [filterMode, setFilterMode] = useState<"month" | "all">("month");
  const [selectedMonth, setSelectedMonth] = useState<number>(initial.month);
  const [selectedYear, setSelectedYear] = useState<number>(initial.year);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["demo-conversion", filterMode, selectedMonth, selectedYear],
    queryFn: async () => {
      const params =
        filterMode === "all"
          ? { mode: "all" }
          : { mode: "month", month: selectedMonth, year: selectedYear };
      const res = await api.get("/stats/demo-conversion", { params });
      return res.data;
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const yearOptions = useMemo(() => {
    const set = new Set<number>([initial.year - 1, initial.year, initial.year + 1]);
    if (Array.isArray(data?.availableYears)) {
      data.availableYears.forEach((y: number) => {
        if (y > 2000) set.add(y);
      });
    }
    return Array.from(set).sort((a, b) => b - a);
  }, [data?.availableYears, initial.year]);

  const overview = data?.overview || {
    totalDemos: 0,
    completedDemos: 0,
    totalAdmissions: 0,
    notConverted: 0,
    conversionRate: 0,
  };

  const courses: CourseConversionItem[] = useMemo(
    () =>
      data?.courses || [
        { course: "Earlylogic", totalDemos: 0, completedDemos: 0, totalAdmissions: 0, notConverted: 0, conversionRate: 0 },
        { course: "AI Coding", totalDemos: 0, completedDemos: 0, totalAdmissions: 0, notConverted: 0, conversionRate: 0 },
        { course: "Scratch + AI", totalDemos: 0, completedDemos: 0, totalAdmissions: 0, notConverted: 0, conversionRate: 0 },
      ],
    [data?.courses]
  );

  const monthlyTrend: MonthlyTrendItem[] = useMemo(() => data?.monthlyTrend || [], [data?.monthlyTrend]);
  const otherCourses = data?.otherCourses;

  const getCourseIcon = (course: string) => {
    if (course === "Earlylogic") return Sparkles;
    if (course === "AI Coding") return Brain;
    return Code2;
  };

  const overviewCards: Array<{
    label: string;
    value: string | number;
    hint?: string;
    valueStyle: React.CSSProperties;
    progressPct?: number;
  }> = [
    {
      label: "Total Demos",
      value: overview.totalDemos,
      hint: "Non-cancelled sessions",
      valueStyle: { color: "var(--text-primary)" },
    },
    {
      label: "Demo Completed",
      value: overview.completedDemos ?? 0,
      hint: "Status: Completed",
      valueStyle: { color: isDark ? "#38BDF8" : "#0369A1" },
    },
    {
      label: "Total Admissions",
      value: overview.totalAdmissions,
      hint: "Confirmed enrollments",
      valueStyle: { color: isDark ? "#34D399" : "#047857" },
    },
    {
      label: "Not Converted",
      value: overview.notConverted,
      hint: "Pending or declined",
      valueStyle: { color: "var(--text-secondary)" },
    },
    {
      label: "Conversion Rate",
      value: `${overview.conversionRate}%`,
      valueStyle: { color: isDark ? "#FBBF24" : "#B45309" },
      progressPct: Math.min(100, Math.max(0, overview.conversionRate || 0)),
    },
  ];

  return (
    <section
      className="rounded-2xl border p-4 sm:p-6 space-y-6 transition-colors"
      style={{
        backgroundColor: "var(--bg-card)",
        borderColor: "var(--border-primary)",
        boxShadow: isDark ? "none" : "0 1px 3px 0 rgba(15, 23, 42, 0.04)",
      }}
    >
      {/* Header & Month-wise Filter */}
      <div
        className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b"
        style={{ borderColor: "var(--border-primary)" }}
      >
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-base font-semibold tracking-tight" style={{ color: "var(--text-primary)" }}>
              Demo Conversion Rate
            </h2>
            <span
              className="text-[11px] font-medium px-2 py-0.5 rounded-md border"
              style={{
                backgroundColor: isDark ? "rgba(245, 158, 11, 0.1)" : "#FFF7E6",
                borderColor: isDark ? "rgba(245, 158, 11, 0.25)" : "#FDE68A",
                color: isDark ? "#FBBF24" : "#B45309",
              }}
            >
              {data?.filter?.label ||
                (filterMode === "all"
                  ? "All Time"
                  : `${MONTH_OPTIONS[selectedMonth - 1]?.label || ""} ${selectedYear}`)}
            </span>
            {isFetching && !isLoading && (
              <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Updating…
              </span>
            )}
          </div>
          <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
            Admission success rate across Earlylogic, AI Coding, and Scratch + AI
          </p>
        </div>

        {/* Clean Filter Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex items-center rounded-xl p-0.5 border text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-card-sub)",
              borderColor: "var(--border-primary)",
            }}
          >
            <button
              type="button"
              onClick={() => setFilterMode("month")}
              className="px-3 py-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5"
              style={
                filterMode === "month"
                  ? { backgroundColor: "#F59E0B", color: "#111827", fontWeight: 600 }
                  : { color: "var(--text-secondary)" }
              }
            >
              <Calendar className="w-3.5 h-3.5" />
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setFilterMode("all")}
              className="px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
              style={
                filterMode === "all"
                  ? { backgroundColor: "#F59E0B", color: "#111827", fontWeight: 600 }
                  : { color: "var(--text-secondary)" }
              }
            >
              All Time
            </button>
          </div>

          {filterMode === "month" && (
            <>
              <select
                aria-label="Select Month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="rounded-xl px-3 py-1.5 text-xs font-medium border outline-none transition-colors"
                style={{
                  backgroundColor: "var(--bg-card-sub)",
                  borderColor: "var(--border-primary)",
                  color: "var(--text-primary)",
                }}
              >
                {MONTH_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Select Year"
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="rounded-xl px-3 py-1.5 text-xs font-medium border outline-none transition-colors"
                style={{
                  backgroundColor: "var(--bg-card-sub)",
                  borderColor: "var(--border-primary)",
                  color: "var(--text-primary)",
                }}
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>

              {(selectedMonth !== initial.month || selectedYear !== initial.year) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMonth(initial.month);
                    setSelectedYear(initial.year);
                  }}
                  className="px-2.5 py-1.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: "var(--bg-card-sub)",
                    borderColor: "var(--border-primary)",
                    color: "var(--text-secondary)",
                  }}
                >
                  Current Month
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Overview KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
        {overviewCards.map((card) => (
          <div
            key={card.label}
            className="p-4 rounded-xl border transition-colors"
            style={{
              backgroundColor: "var(--bg-card-sub)",
              borderColor: "var(--border-primary)",
            }}
          >
            <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>
              {card.label}
            </p>
            <div className="text-2xl sm:text-3xl font-bold tabular-nums mt-1.5" style={card.valueStyle}>
              {isLoading ? "—" : card.value}
            </div>
            {card.progressPct !== undefined && (
              <div
                className="w-full h-1 rounded-full overflow-hidden mt-2.5"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${card.progressPct}%`,
                    backgroundColor: isDark ? "#F59E0B" : "#D97706",
                  }}
                />
              </div>
            )}
            {card.hint && (
              <p className="text-[11px] mt-1.5" style={{ color: "var(--text-muted)" }}>
                {card.hint}
              </p>
            )}
          </div>
        ))}
      </div>

      {/* Course-wise Tracking */}
      <div className="space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
            Course Breakdown
          </h3>
          {otherCourses && otherCourses.totalDemos > 0 && (
            <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              Other subjects ({otherCourses.subjects.map((s: any) => s.subject).join(", ")}):{" "}
              <strong style={{ color: "var(--text-primary)" }}>{otherCourses.totalDemos}</strong> demos ·{" "}
              <strong style={{ color: isDark ? "#38BDF8" : "#0369A1" }}>{otherCourses.completedDemos ?? 0}</strong>{" "}
              completed ·{" "}
              <strong style={{ color: isDark ? "#34D399" : "#047857" }}>{otherCourses.totalAdmissions}</strong>{" "}
              admitted ({otherCourses.conversionRate}%)
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
          {courses.map((item) => {
            const Icon = getCourseIcon(item.course);
            return (
              <div
                key={item.course}
                className="p-4 rounded-xl border space-y-3"
                style={{
                  backgroundColor: "var(--bg-card-sub)",
                  borderColor: "var(--border-primary)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: "var(--bg-card)",
                        borderColor: "var(--border-primary)",
                        color: isDark ? "#FBBF24" : "#B45309",
                      }}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-sm font-semibold truncate" style={{ color: "var(--text-primary)" }}>
                        {item.course}
                      </h4>
                      {item.course === "Scratch + AI" && (
                        <p className="text-[10px] truncate" style={{ color: "var(--text-muted)" }}>
                          Scratch &amp; Scratch + AI
                        </p>
                      )}
                    </div>
                  </div>
                  <span
                    className="text-xs font-bold tabular-nums px-2 py-0.5 rounded-md border shrink-0"
                    style={{
                      backgroundColor: isDark ? "rgba(16, 185, 129, 0.1)" : "#ECFDF5",
                      borderColor: isDark ? "rgba(16, 185, 129, 0.25)" : "#A7F3D0",
                      color: isDark ? "#34D399" : "#047857",
                    }}
                  >
                    {item.conversionRate}%
                  </span>
                </div>

                <div
                  className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center pt-2 border-t"
                  style={{ borderColor: "var(--border-primary)" }}
                >
                  <div>
                    <span className="text-[10px] block" style={{ color: "var(--text-muted)" }}>
                      Demos
                    </span>
                    <span className="text-sm font-semibold tabular-nums" style={{ color: "var(--text-primary)" }}>
                      {isLoading ? "—" : item.totalDemos}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] block" style={{ color: "var(--text-muted)" }}>
                      Completed
                    </span>
                    <span
                      className="text-sm font-semibold tabular-nums"
                      style={{ color: isDark ? "#38BDF8" : "#0369A1" }}
                    >
                      {isLoading ? "—" : (item.completedDemos ?? 0)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] block" style={{ color: "var(--text-muted)" }}>
                      Admitted
                    </span>
                    <span
                      className="text-sm font-semibold tabular-nums"
                      style={{ color: isDark ? "#34D399" : "#047857" }}
                    >
                      {isLoading ? "—" : item.totalAdmissions}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] block" style={{ color: "var(--text-muted)" }}>
                      Not Conv.
                    </span>
                    <span className="text-sm font-medium tabular-nums" style={{ color: "var(--text-secondary)" }}>
                      {isLoading ? "—" : item.notConverted}
                    </span>
                  </div>
                </div>

                <div
                  className="w-full h-1 rounded-full overflow-hidden"
                  style={{ backgroundColor: "var(--bg-subtle)" }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${Math.min(100, Math.max(0, item.conversionRate))}%`,
                      backgroundColor: "#10B981",
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 sm:gap-5 min-w-0">
        <div
          className="rounded-xl border p-4 sm:p-5 flex flex-col min-w-0"
          style={{
            backgroundColor: "var(--bg-card-sub)",
            borderColor: "var(--border-primary)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                Course-wise Conversion
              </h3>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Demos vs. admissions by course
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {courses.map((c) => (
                <span
                  key={c.course}
                  className="text-[10px] font-medium px-2 py-0.5 rounded border tabular-nums"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    borderColor: "var(--border-primary)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {c.course}:{" "}
                  <strong style={{ color: isDark ? "#34D399" : "#047857" }}>{c.conversionRate}%</strong>
                </span>
              ))}
            </div>
          </div>
          <div className="h-60 w-full min-w-0">
            {isLoading ? (
              <div className="h-full flex items-center justify-center">
                <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : (
              <CourseConversionBarChart data={courses} />
            )}
          </div>
        </div>

        <div
          className="rounded-xl border p-4 sm:p-5 flex flex-col min-w-0"
          style={{
            backgroundColor: "var(--bg-card-sub)",
            borderColor: "var(--border-primary)",
          }}
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                Monthly Conversion Trend
              </h3>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Conversion rate (%) per month
              </p>
            </div>
          </div>
          <div className="h-60 w-full min-w-0">
            {isLoading ? (
              <div className="h-full flex items-center justify-center">
                <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : monthlyTrend.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs" style={{ color: "var(--text-muted)" }}>
                No demo records available
              </div>
            ) : (
              <MonthlyConversionTrendChart data={monthlyTrend} />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
