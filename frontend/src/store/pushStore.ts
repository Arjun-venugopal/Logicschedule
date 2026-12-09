import { create } from "zustand";
import { api } from "@/lib/axios";
import { useAuthStore } from "@/store/authStore";

export type PushPermissionState = NotificationPermission | "unsupported";

interface PushState {
  isSupported: boolean;
  unsupportedReason: string | null;
  permission: PushPermissionState;
  isSubscribed: boolean;
  subscriptionCount: number;
  currentEndpoint: string | null;
  isLoading: boolean;
  error: string | null;
  successMessage: string | null;
  syncState: () => Promise<void>;
  subscribe: () => Promise<boolean>;
  unsubscribe: () => Promise<boolean>;
  sendTestNotification: () => Promise<boolean>;
  clearFeedback: () => void;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function doesSubscriptionMatchVapidKey(
  sub: PushSubscription,
  expectedKey: Uint8Array<ArrayBuffer>
): boolean | null {
  const existingAppServerKey = sub.options?.applicationServerKey;
  if (!existingAppServerKey) return null;
  const existingBytes = new Uint8Array(existingAppServerKey);
  return (
    existingBytes.length === expectedKey.length &&
    existingBytes.every((val, idx) => val === expectedKey[idx])
  );
}

function checkBrowserSupport(): { supported: boolean; reason: string | null } {
  if (typeof window === "undefined") {
    return { supported: false, reason: "Push notifications are only available in the browser." };
  }
  if (!window.isSecureContext) {
    return {
      supported: false,
      reason: "Browser push requires HTTPS (or localhost). Open the app over HTTPS to enable notifications.",
    };
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return {
      supported: false,
      reason: "This browser or device mode does not support Web Push notifications.",
    };
  }
  return { supported: true, reason: null };
}

async function getReadyServiceWorker(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (!existing) {
    await navigator.serviceWorker.register("/sw.js");
  }
  return await navigator.serviceWorker.ready;
}

function detectDeviceLabel(): string {
  if (typeof navigator === "undefined") return "Browser";
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "Android PWA / Browser";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iOS / iPadOS PWA";
  if (/Edg/i.test(ua)) return "Microsoft Edge";
  if (/Firefox/i.test(ua)) return "Mozilla Firefox";
  if (/Chrome/i.test(ua)) return "Google Chrome";
  if (/Safari/i.test(ua)) return "Apple Safari";
  return "Desktop Browser";
}

export const usePushStore = create<PushState>((set, get) => ({
  isSupported: false,
  unsupportedReason: null,
  permission: "default",
  isSubscribed: false,
  subscriptionCount: 0,
  currentEndpoint: null,
  isLoading: false,
  error: null,
  successMessage: null,

  clearFeedback: () => set({ error: null, successMessage: null }),

  syncState: async () => {
    const support = checkBrowserSupport();
    if (!support.supported) {
      set({
        isSupported: false,
        unsupportedReason: support.reason,
        permission: "unsupported",
        isSubscribed: false,
        currentEndpoint: null,
      });
      return;
    }

    const permission = Notification.permission;
    const token = useAuthStore.getState().token;

    try {
      const reg = await getReadyServiceWorker();
      let browserSub = await reg.pushManager.getSubscription();
      let endpoint = browserSub?.endpoint || null;

      let subscriptionCount = browserSub ? 1 : 0;
      if (token) {
        try {
          const { data } = await api.get("/notifications/push/status");
          subscriptionCount = Number(data?.subscriptionCount || 0);
          const serverVapidKey: string | undefined = data?.vapidPublicKey;

          // Ensure active browser subscription matches server VAPID key & stays linked to current user
          if (permission === "granted" && browserSub && serverVapidKey) {
            const expectedKey = urlBase64ToUint8Array(serverVapidKey);
            const keyMatch = doesSubscriptionMatchVapidKey(browserSub, expectedKey);
            const linkedEndpoints: string[] = Array.isArray(data?.endpoints) ? data.endpoints : [];
            const isLinkedOnServer = linkedEndpoints.includes(browserSub.endpoint);

            if (keyMatch === false || (keyMatch === null && !isLinkedOnServer)) {
              // Browser subscription used an obsolete/rotated VAPID key; silently refresh it
              await browserSub.unsubscribe();
              browserSub = await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: expectedKey,
              });
              endpoint = browserSub.endpoint;
              const res = await api.post("/notifications/push/subscribe", {
                subscription: browserSub.toJSON(),
                deviceLabel: detectDeviceLabel(),
              });
              subscriptionCount = Number(res.data?.totalSubscriptions || 1);
            } else if (!isLinkedOnServer) {
              const res = await api.post("/notifications/push/subscribe", {
                subscription: browserSub.toJSON(),
                deviceLabel: detectDeviceLabel(),
              });
              subscriptionCount = Number(res.data?.totalSubscriptions || 1);
            }
          }
        } catch {
          // Keep local status cleanly if offline or unauthenticated
        }
      }

      set({
        isSupported: true,
        unsupportedReason: null,
        permission,
        isSubscribed: Boolean(browserSub) && permission === "granted",
        subscriptionCount,
        currentEndpoint: endpoint,
      });
    } catch (err: any) {
      set({
        isSupported: true,
        unsupportedReason: null,
        permission,
        error: err?.message || null,
      });
    }
  },

  subscribe: async () => {
    const support = checkBrowserSupport();
    if (!support.supported) {
      set({
        isSupported: false,
        unsupportedReason: support.reason,
        permission: "unsupported",
        error: support.reason,
        successMessage: null,
      });
      return false;
    }

    set({ isLoading: true, error: null, successMessage: null });
    try {
      const resultPermission = await Notification.requestPermission();
      set({ permission: resultPermission });

      if (resultPermission !== "granted") {
        const deniedMsg =
          resultPermission === "denied"
            ? "Notification permission is blocked in browser settings. Allow notifications for this site to receive demo reminders."
            : "Notification permission prompt was dismissed.";
        set({ isLoading: false, isSubscribed: false, error: deniedMsg });
        return false;
      }

      const reg = await getReadyServiceWorker();
      const { data: keyData } = await api.get("/notifications/push/vapid-public-key");
      const vapidPublicKey = keyData?.publicKey;
      if (!vapidPublicKey) {
        throw new Error("Server VAPID public key is unavailable.");
      }

      const expectedKey = urlBase64ToUint8Array(vapidPublicKey);
      let browserSub = await reg.pushManager.getSubscription();

      // If existing subscription used a rotated VAPID key, resubscribe cleanly
      if (browserSub) {
        const keyMatch = doesSubscriptionMatchVapidKey(browserSub, expectedKey);
        if (keyMatch === false || keyMatch === null) {
          await browserSub.unsubscribe();
          browserSub = null;
        }
      }

      if (!browserSub) {
        browserSub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKey,
        });
      }

      const { data: saveRes } = await api.post("/notifications/push/subscribe", {
        subscription: browserSub.toJSON(),
        deviceLabel: detectDeviceLabel(),
      });

      set({
        isSupported: true,
        permission: "granted",
        isSubscribed: true,
        currentEndpoint: browserSub.endpoint,
        subscriptionCount: Number(saveRes?.totalSubscriptions || 1),
        isLoading: false,
        error: null,
        successMessage: "Push notifications enabled on this device.",
      });
      return true;
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        "Failed to enable browser push notifications.";
      set({
        isLoading: false,
        isSubscribed: false,
        error: msg,
        successMessage: null,
      });
      await get().syncState();
      return false;
    }
  },

  unsubscribe: async () => {
    set({ isLoading: true, error: null, successMessage: null });
    try {
      let endpoint = get().currentEndpoint;
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = await reg?.pushManager.getSubscription();
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe();
        }
      }

      const { data } = await api.post("/notifications/push/unsubscribe", { endpoint });

      set({
        isSubscribed: false,
        currentEndpoint: null,
        subscriptionCount: Number(data?.totalSubscriptions || 0),
        isLoading: false,
        error: null,
        successMessage: "Push notifications disabled for this browser.",
      });
      return true;
    } catch (err: any) {
      set({
        isLoading: false,
        error: err?.response?.data?.message || err?.message || "Failed to disable notifications.",
        successMessage: null,
      });
      return false;
    }
  },

  sendTestNotification: async () => {
    set({ isLoading: true, error: null, successMessage: null });
    try {
      await api.post("/notifications/push/test");
      set({
        isLoading: false,
        error: null,
        successMessage: "Test push notification dispatched! Check your system notification tray.",
      });
      return true;
    } catch (err: any) {
      const errMsg = String(err?.response?.data?.message || err?.message || "");
      const needsResync =
        errMsg.toLowerCase().includes("vapid") ||
        errMsg.toLowerCase().includes("no active") ||
        errMsg.toLowerCase().includes("re-sync");

      if (needsResync) {
        try {
          await get().syncState();
          await api.post("/notifications/push/test");
          set({
            isLoading: false,
            error: null,
            successMessage: "Refreshed push keys & dispatched test notification! Check your system tray.",
          });
          return true;
        } catch (retryErr: any) {
          set({
            isLoading: false,
            error:
              retryErr?.response?.data?.message ||
              retryErr?.message ||
              "Could not send test push notification.",
            successMessage: null,
          });
          return false;
        }
      }

      set({
        isLoading: false,
        error: errMsg || "Could not send test push notification.",
        successMessage: null,
      });
      return false;
    }
  },
}));
