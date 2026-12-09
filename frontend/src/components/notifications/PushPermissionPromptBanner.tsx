"use client";

import { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BellRing, X, AlertCircle } from "lucide-react";
import { usePermissions } from "@/hooks/usePermissions";
import { usePushStore } from "@/store/pushStore";

const DISMISS_SESSION_KEY = "logicbox_push_prompt_dismissed";

export default function PushPermissionPromptBanner() {
  const queryClient = useQueryClient();
  const { isTeacher, isSalesPerson } = usePermissions();
  const { isSupported, permission, isSubscribed, isLoading, error, syncState, subscribe } =
    usePushStore();
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    syncState();
    if (typeof window !== "undefined") {
      setDismissed(sessionStorage.getItem(DISMISS_SESSION_KEY) === "1");
    }
  }, [syncState]);

  if (!isTeacher && !isSalesPerson) return null;
  if (!isSupported || isSubscribed || permission !== "default" || dismissed) {
    return null;
  }

  const handleEnable = async () => {
    const ok = await subscribe();
    if (ok) {
      queryClient.invalidateQueries({ queryKey: ["demo-reminder-notifications"] });
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    if (typeof window !== "undefined") {
      sessionStorage.setItem(DISMISS_SESSION_KEY, "1");
    }
  };

  return (
    <div className="mb-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="flex items-start sm:items-center gap-3 min-w-0">
        <div className="p-2 rounded-xl bg-amber-500/20 text-amber-400 shrink-0">
          <BellRing className="w-4 h-4" />
        </div>
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-semibold text-white">
            Enable Demo Reminder Push Notifications
          </p>
          <p className="text-[11px] sm:text-xs text-neutral-300">
            Receive an alert 1 hour before each assigned demo session, even when LogicBox is closed.
          </p>
          {error && (
            <p className="text-[11px] text-red-400 mt-1 flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {error}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={handleEnable}
          disabled={isLoading}
          className="px-3.5 py-2 rounded-xl text-xs font-bold brand-gradient text-black hover:opacity-90 transition-opacity disabled:opacity-50 whitespace-nowrap"
        >
          {isLoading ? "Enabling..." : "Enable Notifications"}
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-800/70 transition-colors"
          title="Dismiss for this session"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
