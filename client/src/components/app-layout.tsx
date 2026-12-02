import { useLocation } from "wouter";
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { Separator } from "@/components/ui/separator";
import { SynkDexWidget } from "@/components/synkdex-widget";
import { TimeClockWidget } from "@/components/time-clock-widget";
import { PwaInstallPrompt } from "@/components/pwa-install-prompt";
import { OvertimeAlertWatcher } from "@/components/overtime-alert-watcher";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

function getShortcutLabel() {
  if (typeof navigator === "undefined") return "Ctrl + B";
  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  return isMac ? "⌘ B" : "Ctrl + B";
}

export function AppLayout({ children }: { children: React.ReactNode }) {
  const shortcut = getShortcutLabel();
  const [location] = useLocation();
  // The dashboard already renders the full status card, so the floating widget
  // would be redundant there.
  const showTimeClockWidget = location !== "/";
  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-4">
          <TooltipProvider delayDuration={150}>
            <Tooltip>
              <TooltipTrigger asChild>
                <SidebarTrigger data-testid="button-sidebar-trigger" className="-ml-1" />
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <div className="flex items-center gap-2">
                  <span>Toggle sidebar</span>
                  <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium">
                    {shortcut}
                  </kbd>
                </div>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <Separator orientation="vertical" className="h-4" />
          <span className="text-xs font-medium text-muted-foreground tracking-wide uppercase">
            Ahava Medical Center
          </span>
          <div className="ml-auto flex items-center">
            <PwaInstallPrompt />
          </div>
        </header>
        <main className="flex-1 overflow-auto p-6" data-testid="main-content">
          {children}
        </main>
      </SidebarInset>
      {showTimeClockWidget && <TimeClockWidget />}
      <OvertimeAlertWatcher />
      <SynkDexWidget />
    </SidebarProvider>
  );
}
