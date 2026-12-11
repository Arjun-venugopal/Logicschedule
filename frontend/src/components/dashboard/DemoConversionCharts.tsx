"use client";

import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { useTheme } from "@/context/ThemeContext";

export interface CourseConversionItem {
  course: string;
  totalDemos: number;
  completedDemos?: number;
  totalAdmissions: number;
  notConverted: number;
  conversionRate: number;
}

export interface MonthlyTrendItem {
  monthKey: string;
  monthLabel: string;
  totalDemos: number;
  completedDemos?: number;
  totalAdmissions: number;
  notConverted: number;
  conversionRate: number;
  isSelected: boolean;
}

function getTooltipContainerStyle(isDark: boolean) {
  return {
    backgroundColor: isDark ? "#171717" : "#FFFFFF",
    borderColor: isDark ? "#292929" : "#E5E7EB",
    color: isDark ? "#F5F5F5" : "#171717",
    boxShadow: isDark
      ? "0 10px 25px -5px rgba(0, 0, 0, 0.45)"
      : "0 10px 25px -5px rgba(15, 23, 42, 0.08)",
  };
}

function CourseChartTooltip({ active, payload, label, isDark }: any) {
  if (!active || !payload || payload.length === 0) return null;
  const row: CourseConversionItem = payload[0]?.payload;
  const mutedColor = isDark ? "#9CA3AF" : "#6B7280";
  const borderColor = isDark ? "#292929" : "#E5E7EB";

  return (
    <div
      className="rounded-xl p-3 text-xs border space-y-1.5 min-w-[172px]"
      style={getTooltipContainerStyle(isDark)}
    >
      <p className="font-semibold text-[13px]">{label}</p>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: mutedColor }}>Total Demos</span>
          <span className="font-semibold tabular-nums" style={{ color: isDark ? "#FBBF24" : "#B45309" }}>
            {row?.totalDemos ?? 0}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: mutedColor }}>Completed</span>
          <span className="font-semibold tabular-nums" style={{ color: isDark ? "#38BDF8" : "#0369A1" }}>
            {row?.completedDemos ?? 0}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: mutedColor }}>Admissions</span>
          <span className="font-semibold tabular-nums" style={{ color: isDark ? "#34D399" : "#047857" }}>
            {row?.totalAdmissions ?? 0}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: mutedColor }}>Not Converted</span>
          <span className="font-medium tabular-nums" style={{ color: mutedColor }}>
            {row?.notConverted ?? 0}
          </span>
        </div>
        <div className="pt-1.5 mt-1 border-t flex items-center justify-between gap-4" style={{ borderColor }}>
          <span className="font-medium" style={{ color: mutedColor }}>Conversion</span>
          <span className="font-bold tabular-nums" style={{ color: isDark ? "#34D399" : "#047857" }}>
            {row?.conversionRate ?? 0}%
          </span>
        </div>
      </div>
    </div>
  );
}

function TrendChartTooltip({ active, payload, label, isDark }: any) {
  if (!active || !payload || payload.length === 0) return null;
  const row: MonthlyTrendItem = payload[0]?.payload;
  const mutedColor = isDark ? "#9CA3AF" : "#6B7280";
  const borderColor = isDark ? "#292929" : "#E5E7EB";

  return (
    <div
      className="rounded-xl p-3 text-xs border space-y-1.5 min-w-[172px]"
      style={getTooltipContainerStyle(isDark)}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold text-[13px]">{label}</p>
        {row?.isSelected && (
          <span
            className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
            style={{
              backgroundColor: isDark ? "rgba(245, 158, 11, 0.16)" : "#FEF3C7",
              color: isDark ? "#FBBF24" : "#B45309",
            }}
          >
            Selected
          </span>
        )}
      </div>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: mutedColor }}>Total Demos</span>
          <span className="font-semibold tabular-nums">{row?.totalDemos ?? 0}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: mutedColor }}>Completed</span>
          <span className="font-semibold tabular-nums" style={{ color: isDark ? "#38BDF8" : "#0369A1" }}>
            {row?.completedDemos ?? 0}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: mutedColor }}>Admissions</span>
          <span className="font-semibold tabular-nums" style={{ color: isDark ? "#34D399" : "#047857" }}>
            {row?.totalAdmissions ?? 0}
          </span>
        </div>
        <div className="pt-1.5 mt-1 border-t flex items-center justify-between gap-4" style={{ borderColor }}>
          <span className="font-medium" style={{ color: mutedColor }}>Conversion</span>
          <span className="font-bold tabular-nums" style={{ color: isDark ? "#34D399" : "#047857" }}>
            {row?.conversionRate ?? 0}%
          </span>
        </div>
      </div>
    </div>
  );
}

export function CourseConversionBarChart({ data }: { data: CourseConversionItem[] }) {
  const { isDark } = useTheme();
  const axisStroke = isDark ? "#737373" : "#6B7280";
  const gridStroke = isDark ? "#262626" : "#E5E7EB";

  return (
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: -18, bottom: 2 }} barGap={6}>
        <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
        <XAxis
          dataKey="course"
          stroke={axisStroke}
          fontSize={11}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          stroke={axisStroke}
          fontSize={11}
          tickLine={false}
          axisLine={false}
          allowDecimals={false}
        />
        <Tooltip
          cursor={{ fill: isDark ? "rgba(255,255,255,0.03)" : "rgba(15,23,42,0.03)" }}
          content={<CourseChartTooltip isDark={isDark} />}
        />
        <Legend
          wrapperStyle={{ fontSize: "11px", paddingTop: "8px", color: axisStroke }}
          iconType="circle"
          iconSize={8}
        />
        <Bar
          dataKey="totalDemos"
          name="Total Demos"
          fill="#f59e0b"
          radius={[5, 5, 0, 0]}
          maxBarSize={28}
        />
        <Bar
          dataKey="completedDemos"
          name="Completed"
          fill="#38bdf8"
          radius={[5, 5, 0, 0]}
          maxBarSize={28}
        />
        <Bar
          dataKey="totalAdmissions"
          name="Admissions"
          fill="#10b981"
          radius={[5, 5, 0, 0]}
          maxBarSize={28}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function MonthlyConversionTrendChart({ data }: { data: MonthlyTrendItem[] }) {
  const { isDark } = useTheme();
  const axisStroke = isDark ? "#737373" : "#6B7280";
  const gridStroke = isDark ? "#262626" : "#E5E7EB";

  return (
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <LineChart data={data} margin={{ top: 8, right: 12, left: -14, bottom: 2 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
        <XAxis
          dataKey="monthLabel"
          stroke={axisStroke}
          fontSize={11}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          domain={[0, (dataMax: number) => Math.max(100, Math.ceil(dataMax || 0))]}
          unit="%"
          stroke={axisStroke}
          fontSize={11}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip content={<TrendChartTooltip isDark={isDark} />} />
        <Line
          type="monotone"
          dataKey="conversionRate"
          name="Conversion Rate (%)"
          stroke="#f59e0b"
          strokeWidth={2}
          dot={(props: any) => {
            const { cx, cy, payload } = props;
            if (cx == null || cy == null) return <g key={`dot-empty-${props.index}`} />;
            if (payload?.isSelected) {
              return (
                <circle
                  key={`dot-sel-${payload.monthKey}`}
                  cx={cx}
                  cy={cy}
                  r={5.5}
                  fill="#10b981"
                  stroke={isDark ? "#171717" : "#FFFFFF"}
                  strokeWidth={2}
                />
              );
            }
            return (
              <circle
                key={`dot-${payload.monthKey || props.index}`}
                cx={cx}
                cy={cy}
                r={3.5}
                fill="#f59e0b"
                stroke={isDark ? "#171717" : "#FFFFFF"}
                strokeWidth={1.5}
              />
            );
          }}
          activeDot={{ r: 6, fill: "#10b981" }}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
