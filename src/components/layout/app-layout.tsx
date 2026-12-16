import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { AppHeader } from "@/components/layout/app-header";
import { useAnalysisQueueRunner } from "@/hooks/useAnalysisQueue";

interface AppLayoutProps {
  children: React.ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  /**
   * Drains the document-analysis queue.
   *
   * Mounted here, once, rather than in the pages that show the panel: a read
   * takes up to a minute, and someone who queues a document and then navigates
   * away should still have it finish. Claiming is atomic, so several open tabs
   * are safe. See `analysisJobService.ts` for why the work is driven from the
   * browser at all.
   */
  useAnalysisQueueRunner();

  return (
    <SidebarProvider defaultOpen={false}>
      {/* Sidebar is hidden when printing — the quote document should fill the page */}
      <div className="print:hidden contents">
        <AppSidebar />
      </div>
      {/* min-w-0 overrides SidebarInset's flex default (min-width: auto), which otherwise lets any
          wide descendant (e.g. a horizontally-scrollable table) stretch the whole app shell instead
          of scrolling within its own container. */}
      <SidebarInset className="min-w-0">
        {/* Fixed-height scroll container; for print let height be natural */}
        <div className="max-h-screen h-[calc(100vh-48px)] w-full print:max-h-none print:h-auto print:overflow-visible">
          <AppHeader />
          <main className="flex-1 overflow-auto has-[>[data-flush]]:overflow-hidden h-full w-full print:overflow-visible print:max-h-none print:h-auto">
            <div className="h-full w-full p-3 pb-24 sm:p-6 sm:pb-24 has-[>[data-flush]]:p-0 print:p-0 print:h-auto">
              {children}
            </div>
          </main>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
