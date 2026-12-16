import { useRouterState, useNavigate } from "@tanstack/react-router";
import { IconSearch } from "@tabler/icons-react";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import { Input } from "@/components/ui/input";
import { useState, type KeyboardEvent } from "react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { APP_NAME } from "@/lib/constants";
import { routes } from ".";

// Sub-page titles for routes not in the nav
const SUB_PAGE_TITLES: Record<string, string> = {
  "/new-quote": "New Project",
};

function resolveDynamicTitle(path: string): string | undefined {
  if (path.startsWith("/quote/")) return "Quote";
  if (path.startsWith("/takeoff/")) return "Drawing Takeoff";
  return undefined;
}

export function AppHeader() {
  const routerState = useRouterState();
  const currentPath = routerState.location.pathname;
  const navigate = useNavigate();
  const [search, setSearch] = useState("");

  const pageTitle =
    routes.find((r) => r.url === currentPath)?.title ??
    SUB_PAGE_TITLES[currentPath] ??
    resolveDynamicTitle(currentPath) ??
    "Page";

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-card px-4">
      {/* Left: sidebar trigger + breadcrumb */}
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <SidebarTrigger className="shrink-0" />
        <Separator orientation="vertical" className="h-4 shrink-0" />
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem className="hidden sm:flex">
              <span className="text-xs text-muted-foreground">{APP_NAME}</span>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="hidden sm:flex" />
            <BreadcrumbItem>
              <BreadcrumbPage className="text-xs font-medium">
                {pageTitle}
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>

      {/* Right: search — hidden on mobile, shown sm+ */}
      <div className="relative w-56 shrink-0 hidden sm:block">
        <IconSearch className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
        <Input
          placeholder="Search projects…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
            if (e.key === "Enter" && search.trim()) {
              void navigate({ to: "/", search: { q: search.trim() } });
            }
          }}
          className="h-8 pl-8 text-xs bg-muted border-transparent focus-visible:border-border focus-visible:bg-card"
        />
      </div>
    </header>
  );
}
