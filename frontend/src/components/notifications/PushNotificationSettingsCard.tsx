"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, BellRing, CheckCircle2, AlertCircle, Send } from "lucide-react";
import { usePushStore } from "@/store/pushStore";

export default function PushNotificationSettingsCard() {
  const queryClient = useQueryClient();
  const {
    isSupported,
    unsupportedReason,
    permission,
    isSubscribed,
    subscriptionCount,
    isLoading,
    error,
    successMessage,
    syncState,
    subscribe,
    unsubscribe,
    sendTestNotification,
  } = usePushStore();

  useEffect(() => {
    syncState();
  }, [syncState]);

  const statusBadge = !isSupported
    ? { label: "Unsupported", cls: "bg-neutral-800 text-neutral-400 border-neutral-700" }
    : permission === "denied"
    ? { label: "Blocked in Browser", cls: "bg-red-500/10 text-red-400 border-red-500/30" }
    : isSubscribed
    ? { label: "Active on This Device", cls: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" }
    : { label: "Not Enabled", cls: "bg-amber-500/10 text-amber-400 border-amber-500/30" };

  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-4 sm:p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="font-semibold text-white mb-1 flex items-center gap-2 text-base sm:text-lg">
            <BellRing className="w-5 h-5 text-amber-500 shrink-0" />
            Demo Reminder Push Notifications
          </h3>
          <p className="text-xs text-neutral-400">
            Receive an automatic Web Push alert 1 hour before scheduled demo sessions (Asia/Kolkata), even when the PWA is closed.
          </p>
        </div>
        <span
          className={`self-start sm:self-auto px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${statusBadge.cls}`}
        >
          {statusBadge.label}
        </span>
      </div>

      {!isSupported ? (
        <div className="bg-neutral-800/60 border border-neutral-700/80 rounded-xl p-3 text-xs text-neutral-300 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <span>{unsupportedReason || "Push notifications are not supported in this browser."}</span>
        </div>
      ) : (
        <div className="space-y-3">
          {error && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 flex items-start gap-2 text-red-400 text-xs">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successMessage && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 flex items-start gap-2 text-emerald-400 text-xs">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{successMessage}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            {!isSubscribed ? (
              <button
                type="button"
                onClick={async () => {
                  const ok = await subscribe();
                  if (ok) {
                    queryClient.invalidateQueries({ queryKey: ["demo-reminder-notifications"] });
                  }
                }}
                disabled={isLoading || permission === "denied"}
                className="px-4 py-2.5 brand-gradient text-black font-semibold rounded-xl text-sm hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center gap-2 min-h-[42px]"
              >
                {isLoading ? (
                  <div className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
                ) : (
                  <Bell className="w-4 h-4" />
                )}
                Enable Demo Reminders
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => sendTestNotification()}
                  disabled={isLoading}
                  className="px-4 py-2.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-400 border border-amber-500/30 font-semibold rounded-xl text-sm transition-colors disabled:opacity-50 flex items-center gap-2 min-h-[42px]"
                >
                  {isLoading ? (
                    <div className="w-4 h-4 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                  Send Test Push
                </button>
                <button
                  type="button"
                  onClick={() => unsubscribe()}
                  disabled={isLoading}
                  className="px-4 py-2.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border border-neutral-700 font-semibold rounded-xl text-sm transition-colors disabled:opacity-50 flex items-center gap-2 min-h-[42px]"
                >
                  <BellOff className="w-4 h-4" />
                  Disable on This Device
                </button>
              </>
            )}

            {subscriptionCount > 0 && (
              <span className="text-xs text-neutral-400">
                Linked devices: <span className="text-white font-semibold">{subscriptionCount}</span>
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
