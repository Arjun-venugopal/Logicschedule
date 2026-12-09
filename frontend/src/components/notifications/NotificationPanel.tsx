"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/axios";
import { motion, AnimatePresence } from "framer-motion";
import {
  Bell,
  BellOff,
  BellRing,
  Clock,
  CheckCircle,
  CreditCard,
  X,
  CalendarClock,
  ExternalLink,
  Send,
} from "lucide-react";
import { RecordPaymentModal } from "../payments/RecordPaymentModal";
import { usePermissions } from "@/hooks/usePermissions";
import { useAuthStore } from "@/store/authStore";
import { usePushStore } from "@/store/pushStore";
import { formatTime12h } from "@/lib/utils";

interface DemoReminderItem {
  id: string;
  demoSessionId: string;
  recipientUserId: string;
  recipientName: string;
  recipientRole: "Teacher" | "Sales Person";
  teacherName: string;
  salesExecutive: string;
  studentName: string;
  subject: string;
  demoDate: string;
  demoStartTime: string;
  demoEndTime?: string;
  scheduledFor: string;
  status: "Pending" | "Sent" | "Failed" | "Cancelled";
  lastError?: string;
  sentAt?: string;
  cancelledAt?: string;
  cancelReason?: string;
}

const REMINDER_STATUS_BADGE: Record<DemoReminderItem["status"], string> = {
  Pending: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  Sent: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  Failed: "bg-red-500/15 text-red-300 border-red-500/30",
  Cancelled: "bg-neutral-800 text-neutral-400 border-neutral-700",
};

export function NotificationDropdown() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((s) => s.user);
  const [isOpen, setIsOpen] = useState(false);
  const { isTeacher, isAdmin, isSalesPerson } = usePermissions();
  const canPollPayments = isAdmin || isSalesPerson;
  const [activeTab, setActiveTab] = useState<"all" | "demos" | "due" | "upcoming">(canPollPayments ? "all" : "demos");
  const [selectedPaymentForRecord, setSelectedPaymentForRecord] = useState<any>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const {
    isSupported: pushSupported,
    permission: pushPermission,
    isSubscribed: pushSubscribed,
    isLoading: pushLoading,
    error: pushError,
    successMessage: pushSuccess,
    syncState: syncPushState,
    subscribe: subscribePush,
    sendTestNotification,
    clearFeedback: clearPushFeedback,
  } = usePushStore();

  useEffect(() => {
    syncPushState();
  }, [syncPushState]);

  const { data: paymentData, isLoading: isLoadingPayments } = useQuery({
    queryKey: ["payment-notifications", currentUser?._id, currentUser?.role],
    queryFn: async () => (await api.get("/payments/notifications")).data,
    enabled: canPollPayments && Boolean(currentUser?._id),
    staleTime: 25_000,
    refetchInterval: canPollPayments && Boolean(currentUser?._id) ? 30_000 : false,
  });

  const { data: reminderData, isLoading: isLoadingReminders } = useQuery<{ reminders: DemoReminderItem[] }>({
    queryKey: ["demo-reminder-notifications", currentUser?._id],
    queryFn: async () => (await api.get("/notifications/demo-reminders")).data,
    enabled: Boolean(currentUser?._id),
    staleTime: 15_000,
    refetchInterval: Boolean(currentUser?._id) ? 30_000 : false,
  });

  const paymentNotifications = canPollPayments ? paymentData?.notifications || [] : [];
  const dueNotifications = paymentNotifications.filter((n: any) => n.type === "due");
  const upcomingNotifications = paymentNotifications.filter((n: any) => n.type === "upcoming");

  const demoReminders: DemoReminderItem[] = reminderData?.reminders || [];
  const pendingDemoCount = demoReminders.filter((r) => r.status === "Pending").length;

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  const handleOpenDemoDetails = (demoSessionId: string) => {
    setIsOpen(false);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("logicbox:open-demo-details", { detail: { demoId: demoSessionId } })
      );
    }
    router.push(`/dashboard/demo-sessions?demoId=${encodeURIComponent(demoSessionId)}`);
  };

  const hasDue = dueNotifications.length > 0;
  const totalPaymentCount = paymentNotifications.length;
  const badgeCount = totalPaymentCount + pendingDemoCount;
  const isLoading = (canPollPayments && isLoadingPayments) || isLoadingReminders;

  const showDemos = !canPollPayments || activeTab === "all" || activeTab === "demos";
  const shownPayments = !canPollPayments
    ? []
    : activeTab === "due"
    ? dueNotifications
    : activeTab === "upcoming"
    ? upcomingNotifications
    : activeTab === "all"
    ? paymentNotifications
    : [];

  return (
    <div className="relative" ref={dropdownRef}>
      {/* Bell Trigger Button */}
      <button
        onClick={() => {
          setIsOpen(!isOpen);
          clearPushFeedback();
        }}
        className={`relative p-2 rounded-lg transition-colors ${
          isOpen ? "bg-neutral-800 text-white" : "hover:bg-neutral-800 text-neutral-400 hover:text-white"
        }`}
        title="Notifications & Demo Reminders"
      >
        <Bell className="w-5 h-5" />
        {badgeCount > 0 && (
          <span
            className={`absolute top-1.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold flex items-center justify-center ${
              hasDue ? "bg-red-500 animate-pulse text-white" : "bg-amber-500 text-black"
            }`}
          >
            {badgeCount}
          </span>
        )}
      </button>

      {/* Dropdown Panel */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.95 }}
            className="absolute right-0 top-full mt-2 w-80 sm:w-96 bg-neutral-900 border border-neutral-800 rounded-2xl shadow-2xl z-50 overflow-hidden flex flex-col max-h-[85vh]"
          >
            {/* Header */}
            <div className="p-4 border-b border-neutral-800 bg-neutral-900/90 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-amber-400" />
                <h3 className="text-sm font-bold text-white">
                  {isTeacher ? "Demo Reminder Alerts" : "System Notifications"}
                </h3>
                {badgeCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-400 border border-amber-500/20">
                    {badgeCount} Active
                  </span>
                )}
              </div>
              <button
                onClick={() => setIsOpen(false)}
                className="text-neutral-500 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Web Push Subscription Banner */}
            <div className="px-3.5 py-2.5 border-b border-neutral-800/80 bg-neutral-950/70 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {pushSubscribed ? (
                    <BellRing className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <BellOff className="w-4 h-4 text-amber-400 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white truncate">
                      {!pushSupported
                        ? "Push unsupported on this browser"
                        : pushPermission === "denied"
                        ? "Push blocked in browser settings"
                        : pushSubscribed
                        ? "Browser Push Reminders On"
                        : "Enable 1-Hour Demo Push Alerts"}
                    </p>
                    <p className="text-[10px] text-neutral-400 truncate">
                      {pushSubscribed
                        ? "Works even when PWA window is closed"
                        : "Get alerted 1 hr before demo sessions"}
                    </p>
                  </div>
                </div>

                {pushSupported && pushPermission !== "denied" && (
                  !pushSubscribed ? (
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await subscribePush();
                        if (ok) {
                          queryClient.invalidateQueries({ queryKey: ["demo-reminder-notifications"] });
                        }
                      }}
                      disabled={pushLoading}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-amber-500 hover:bg-amber-400 text-black transition-colors disabled:opacity-50 shrink-0"
                    >
                      {pushLoading ? "..." : "Enable"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => sendTestNotification()}
                      disabled={pushLoading}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-neutral-800 hover:bg-neutral-700 text-amber-400 border border-neutral-700 transition-colors disabled:opacity-50 flex items-center gap-1 shrink-0"
                      title="Send a test push notification to this device"
                    >
                      <Send className="w-3 h-3" /> Test
                    </button>
                  )
                )}
              </div>
              {pushError && <p className="text-[10px] text-red-400 mt-1">{pushError}</p>}
              {pushSuccess && <p className="text-[10px] text-emerald-400 mt-1">{pushSuccess}</p>}
            </div>

            {/* Filter Tabs */}
            {canPollPayments && (
              <div className="flex border-b border-neutral-800 bg-neutral-950/60 p-1.5 gap-1 shrink-0 text-[11px]">
                <button
                  onClick={() => setActiveTab("all")}
                  className={`flex-1 py-1 px-1.5 rounded-lg font-semibold transition-colors ${
                    activeTab === "all" ? "bg-neutral-800 text-white" : "text-neutral-400 hover:text-white"
                  }`}
                >
                  All ({totalPaymentCount + demoReminders.length})
                </button>
                <button
                  onClick={() => setActiveTab("demos")}
                  className={`flex-1 py-1 px-1.5 rounded-lg font-semibold transition-colors ${
                    activeTab === "demos"
                      ? "bg-sky-500/15 text-sky-300 font-bold border border-sky-500/30"
                      : "text-neutral-400 hover:text-white"
                  }`}
                >
                  Demos ({demoReminders.length})
                </button>
                <button
                  onClick={() => setActiveTab("due")}
                  className={`flex-1 py-1 px-1.5 rounded-lg font-semibold transition-colors flex items-center justify-center gap-1 ${
                    activeTab === "due"
                      ? "bg-red-500/10 text-red-400 font-bold border border-red-500/20"
                      : "text-neutral-400 hover:text-white"
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-red-400" /> Due ({dueNotifications.length})
                </button>
                <button
                  onClick={() => setActiveTab("upcoming")}
                  className={`flex-1 py-1 px-1.5 rounded-lg font-semibold transition-colors flex items-center justify-center gap-1 ${
                    activeTab === "upcoming"
                      ? "bg-amber-500/10 text-amber-400 font-bold border border-amber-500/20"
                      : "text-neutral-400 hover:text-white"
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400" /> Fees ({upcomingNotifications.length})
                </button>
              </div>
            )}

            {/* Notification List */}
            <div className="overflow-y-auto p-3 space-y-2.5 flex-1 custom-scrollbar">
              {isLoading ? (
                <div className="py-8 text-center text-xs text-neutral-500">
                  <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                  Loading notifications...
                </div>
              ) : (showDemos ? demoReminders.length : 0) === 0 && shownPayments.length === 0 ? (
                <div className="py-8 text-center text-neutral-500">
                  <CheckCircle className="w-8 h-8 mx-auto mb-2 text-neutral-600" />
                  <p className="text-xs font-semibold text-neutral-400">All caught up!</p>
                  <p className="text-[11px] text-neutral-600 mt-0.5">
                    {isTeacher
                      ? "No demo reminders scheduled or recorded yet."
                      : "No demo reminders or pending fee notifications right now."}
                  </p>
                </div>
              ) : (
                <>
                  {/* Demo Reminder Notifications */}
                  {showDemos &&
                    demoReminders.map((rem) => (
                      <div
                        key={rem.id}
                        onClick={() => handleOpenDemoDetails(rem.demoSessionId)}
                        className="p-3.5 rounded-xl border bg-sky-500/5 border-sky-500/20 hover:border-sky-400/50 transition-all cursor-pointer group"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <CalendarClock className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                            <span className="text-xs font-bold text-sky-300 truncate">
                              Demo Reminder (1h Prior)
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${
                              REMINDER_STATUS_BADGE[rem.status] || REMINDER_STATUS_BADGE.Pending
                            }`}
                          >
                            {rem.status}
                          </span>
                        </div>

                        <div className="mt-2 space-y-1 text-xs">
                          <p className="text-white font-semibold">
                            Student: <span className="text-amber-400 font-bold">{rem.studentName}</span>
                          </p>
                          <p className="text-neutral-300 text-[11px]">
                            Teacher: <span className="text-white">{rem.teacherName}</span> • Topic:{" "}
                            <span className="text-white">{rem.subject}</span>
                          </p>
                          <p className="text-neutral-400 text-[11px]">
                            Demo Time: <span className="text-white font-medium">{rem.demoDate} at {formatTime12h(rem.demoStartTime)} IST</span>
                          </p>
                          <p className="text-[11px] text-sky-200/90 mt-1">
                            You have an upcoming demo session in one hour. Please be ready.
                          </p>
                          {rem.status === "Failed" && rem.lastError && (
                            <div className="mt-1 space-y-1.5">
                              <p className="text-[10px] text-red-400">Delivery issue: {rem.lastError}</p>
                              {!pushSubscribed &&
                                pushSupported &&
                                pushPermission !== "denied" &&
                                rem.lastError.includes("No active browser push subscription") &&
                                currentUser?._id &&
                                String(rem.recipientUserId) === String(currentUser._id) && (
                                  <button
                                    type="button"
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      const ok = await subscribePush();
                                      if (ok) {
                                        queryClient.invalidateQueries({ queryKey: ["demo-reminder-notifications"] });
                                      }
                                    }}
                                    disabled={pushLoading}
                                    className="px-2.5 py-1 rounded-md text-[10px] font-bold bg-amber-500 hover:bg-amber-400 text-black transition-colors disabled:opacity-50"
                                  >
                                    {pushLoading ? "Enabling..." : "Enable & Deliver Now"}
                                  </button>
                                )}
                            </div>
                          )}
                          {rem.status === "Cancelled" && rem.cancelReason && (
                            <p className="text-[10px] text-neutral-500 mt-1">{rem.cancelReason}</p>
                          )}
                        </div>

                        <div className="mt-2.5 pt-2 border-t border-neutral-800/80 flex items-center justify-between text-[10px] text-neutral-400">
                          <span>Recipient: {rem.recipientRole}</span>
                          <span className="text-amber-400 group-hover:underline flex items-center gap-1 font-semibold">
                            Open Demo <ExternalLink className="w-3 h-3" />
                          </span>
                        </div>
                      </div>
                    ))}

                  {/* Payment Notifications */}
                  {shownPayments.map((item: any) => {
                    const isDue = item.type === "due";
                    return (
                      <div
                        key={item.id}
                        className={`p-3.5 rounded-xl border transition-all ${
                          isDue
                            ? "bg-red-500/5 border-red-500/20 hover:border-red-500/40"
                            : "bg-amber-500/5 border-amber-500/20 hover:border-amber-500/40"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {isDue ? (
                              <span className="w-2 h-2 rounded-full bg-red-400 shrink-0 animate-ping" />
                            ) : (
                              <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            )}
                            <span
                              className={`text-xs font-bold ${
                                isDue ? "text-red-400" : "text-amber-400"
                              }`}
                            >
                              🔔 {item.title}
                            </span>
                          </div>
                          <span className="text-[11px] font-bold text-white bg-neutral-800 px-2 py-0.5 rounded-md">
                            ₹{Number(item.outstandingAmount).toLocaleString("en-IN")}
                          </span>
                        </div>

                        <div className="mt-2 space-y-1 text-xs">
                          <p className="text-white font-semibold">
                            Student: <span className="text-amber-400 font-bold">{item.studentName}</span>
                          </p>
                          <p className="text-neutral-400 text-[11px]">
                            Course: <span className="text-white">{item.courseName}</span>
                          </p>
                          {item.salesExecutive && (
                            <p className="text-neutral-400 text-[11px]">
                              Salesperson: <span className="text-white">{item.salesExecutive}</span>
                            </p>
                          )}
                          <p className="text-neutral-400 text-[11px]">
                            Classes Completed: <span className="text-white font-semibold">{item.classesCompleted} / {item.assignedClasses}</span>
                          </p>
                          <p className={`text-[11px] font-semibold mt-1.5 ${isDue ? "text-red-300" : "text-amber-300/90"}`}>
                            {isDue ? "Payment is now due." : `Due after ${item.dueAfterClasses} completed classes.`}
                          </p>
                        </div>

                        <div className="mt-3 pt-2.5 border-t border-neutral-800/80 flex items-center justify-between gap-2">
                          <span className="text-[10px] text-neutral-500">
                            Due Trigger: {item.dueAfterClasses} Classes
                          </span>
                          <button
                            onClick={() => {
                              setSelectedPaymentForRecord({
                                _id: item.paymentId,
                                student: { _id: item.studentId, name: item.studentName },
                                courseName: item.courseName,
                                amountPaid: 0,
                                totalFee: item.outstandingAmount,
                              });
                              setIsOpen(false);
                            }}
                            className="px-2.5 py-1 text-xs font-bold text-black bg-amber-500 hover:bg-amber-400 rounded-lg flex items-center gap-1 transition-colors"
                          >
                            <CreditCard className="w-3 h-3" /> Record Payment
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Record Payment Modal if triggered from notification */}
      {selectedPaymentForRecord && (
        <RecordPaymentModal
          isOpen={true}
          onClose={() => setSelectedPaymentForRecord(null)}
          payment={selectedPaymentForRecord}
        />
      )}
    </div>
  );
}
