import { useCallback, useEffect, useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import {
  clearPwaInstallPrompt,
  getPwaInstallPrompt,
  isPwaInstalled,
  subscribeToPwaInstall,
} from "@/lib/pwa-install";

export function PwaInstallButton() {
  const [installed, setInstalled] = useState(() => isPwaInstalled());

  const refreshState = useCallback(() => {
    setInstalled(isPwaInstalled());
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeToPwaInstall(refreshState);
    const onAppInstalled = () => {
      setInstalled(true);
      clearPwaInstallPrompt();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshState();
    };
    const media = window.matchMedia("(display-mode: standalone)");
    media.addEventListener?.("change", refreshState);
    window.addEventListener("appinstalled", onAppInstalled);
    window.addEventListener("pageshow", refreshState);
    document.addEventListener("visibilitychange", onVisibilityChange);
    refreshState();

    return () => {
      unsubscribe();
      media.removeEventListener?.("change", refreshState);
      window.removeEventListener("appinstalled", onAppInstalled);
      window.removeEventListener("pageshow", refreshState);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshState]);

  const handleInstall = async () => {
    const promptEvent = getPwaInstallPrompt();
    if (promptEvent) {
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        clearPwaInstallPrompt();
        if (choice.outcome === "accepted") setInstalled(true);
      } catch {
        toast.error("تعذر فتح نافذة التثبيت. جرّب من قائمة المتصفح.");
      }
      return;
    }

    const isAppleMobile = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
    toast.info(
      isAppleMobile
        ? "لتثبيت VAR HR: اضغط مشاركة في Safari ثم اختر «إضافة إلى الشاشة الرئيسية»."
        : "لتثبيت VAR HR: افتح قائمة المتصفح واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».",
      { duration: 7000 },
    );
  };

  if (installed) return null;

  return (
    <button
      type="button"
      onClick={handleInstall}
      aria-label="تثبيت تطبيق VAR HR"
      title="تثبيت التطبيق"
      className="fixed bottom-24 left-4 z-[25] inline-flex min-h-10 items-center gap-2 rounded-full border border-amber-300/40 bg-[#071a33] px-3 py-2 text-sm font-semibold text-white shadow-xl transition hover:bg-[#102b4d] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 md:bottom-5 md:left-5 md:z-[90] md:px-4 md:py-3"
    >
      <Download className="h-4 w-4 text-amber-300" />
      <span>تثبيت التطبيق</span>
    </button>
  );
}
