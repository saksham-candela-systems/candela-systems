import { Link, useRouterState } from "@tanstack/react-router";
import { IconLogout, IconBolt, IconLoader2 } from "@tabler/icons-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useNavigate } from "@tanstack/react-router";
import { APP_NAME, APP_DESCRIPTION, APP_VERSION } from "@/lib/constants";
import { navGroups } from ".";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { checkPromptAdminAccess } from "@/services/db/promptConfigService";
import { getPricingSettings } from "@/services/db/pricingService";
import { signOut } from "@/services/viewerService";
import { useViewer } from "@/hooks/useViewer";
import { useCapabilities } from "@/hooks/useCapabilities";
import { PRICING_SETTINGS_KEY } from "@/hooks/useDocumentSettings";
import { canSeeManagerView } from "@/lib/managerReport";

function getInitials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

export function AppSidebar() {
  const routerState = useRouterState();
  const currentPath = routerState.location.pathname;
  const { open } = useSidebar();
  const navigate = useNavigate();
  const qc = useQueryClient();

  /**
   * The signed-in workspace member.
   *
   * Deliberately not `useGetUser()` (the platform's `/users/me` over tRPC):
   * any 401 from that — including one with nothing to do with the session —
   * hits the global `UNAUTHORIZED` handler in `src/router.tsx`, and with this
   * mounted on every page that was the reported "I got logged out at random".
   * `getViewer` answers the same question and never fails in a way that can
   * sign anybody out.
   */
  const { data: viewer } = useViewer();

  const signOutMut = useMutation({
    mutationFn: () => signOut(),
    onSettled: () => {
      qc.clear();
      void navigate({ to: "/sign-in" });
    },
  });
  const signingOut = signOutMut.isPending;

  const handleSignOut = () => signOutMut.mutate();

  const userName = viewer?.name ?? "User";
  const userEmail = viewer?.email ?? "";
  const initials = getInitials(userName);
  /**
   * Whether to show the restricted "Prompt Config" entry.
   *
   * Asks the server the same question the route guard and the server
   * functions ask, rather than guessing from the email. Cosmetic: the real
   * gate is server-side, so a wrong answer hides or shows a link and nothing
   * more.
   */
  const { data: promptAccess } = useQuery({
    queryKey: ["prompt-admin-access"],
    queryFn: () => checkPromptAdminAccess(),
    staleTime: 5 * 60 * 1000,
  });
  const canSeeRestricted = promptAccess?.allowed === true;

  /**
   * Whether to show the "Manager View" entry.
   *
   * Reads the workspace settings through the key `useDocumentSettings`
   * already uses, so this is the same cached row the Settings page fetches
   * and costs no extra request. Flipping the switch invalidates that key,
   * which is what makes the link appear or disappear without a reload.
   *
   * While the query is loading — and if it fails, and if there is no
   * database — `data` is undefined and `canSeeManagerView` answers false, so
   * the entry arrives a beat late rather than appearing and then vanishing.
   * Cosmetic either way: the route guard and `getManagerReport` are the
   * enforcement.
   */
  const { data: caps } = useCapabilities();
  const { data: workspaceSettings } = useQuery({
    queryKey: PRICING_SETTINGS_KEY,
    queryFn: () => getPricingSettings(),
    enabled: caps?.databaseEnabled === true,
  });
  const managerViewEnabled = canSeeManagerView(workspaceSettings);

  return (
    <Sidebar variant="sidebar" collapsible="icon">
      {/* ── Header ─────────────────────────────────────────── */}
      <SidebarHeader className="border-b">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" tooltip={APP_NAME}>
              <div className="flex items-center gap-2.5">
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                  <IconBolt className="size-4" />
                </div>
                {open && (
                  <div className="flex flex-col leading-none">
                    <span className="font-bold tracking-tight text-sm">
                      {APP_NAME}
                    </span>
                    <span className="text-[10px] text-muted-foreground font-medium tracking-wide uppercase">
                      {APP_DESCRIPTION}
                    </span>
                  </div>
                )}
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      {/* ── Content ─────────────────────────────────────────── */}
      <SidebarContent>
        {navGroups.map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel className="group-data-[collapsible=icon]:pointer-events-none">
              {group.label}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items
                  .filter(
                    (item) =>
                      (!item.internalOnly || canSeeRestricted) &&
                      (!item.requiresManagerView || managerViewEnabled),
                  )
                  .map(({ title, url, icon: Icon }) => (
                    <SidebarMenuItem key={title}>
                      <SidebarMenuButton
                        isActive={currentPath === url}
                        tooltip={title}
                        render={<Link to={url} />}
                      >
                        <Icon className="size-4" />
                        <span>{title}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      {/* ── Footer / User block ─────────────────────────────── */}
      <SidebarFooter className="border-t gap-0">
        <div className="flex items-center gap-2 px-1 pt-1.5 pb-1">
          {/* Clicking the avatar / name goes to profile */}
          <button
            type="button"
            onClick={() => navigate({ to: "/profile" })}
            className="flex items-center gap-2 flex-1 min-w-0 rounded-md hover:bg-muted transition-colors px-0.5 py-0.5 text-left"
            title="My profile"
          >
            <Avatar className="size-7 shrink-0 rounded-md">
              <AvatarFallback className="rounded-md bg-muted text-[11px] font-semibold text-muted-foreground">
                {initials}
              </AvatarFallback>
            </Avatar>
            {open && (
              <div className="flex flex-1 flex-col leading-none min-w-0">
                <span className="text-[12px] font-semibold text-foreground truncate">
                  {userName}
                </span>
                <span className="text-[10px] text-muted-foreground truncate">
                  {userEmail}
                </span>
              </div>
            )}
          </button>
          {open && (
            <Button
              size="icon"
              variant="ghost"
              className="size-7 shrink-0"
              aria-label="Sign out"
              onClick={handleSignOut}
              disabled={signingOut}
            >
              {signingOut ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconLogout className="size-3.5" />
              )}
            </Button>
          )}
        </div>
        {open && (
          <div className="flex items-center justify-between px-1.5 pb-1.5 pt-0.5">
            <span className="text-[10px] text-muted-foreground/60 truncate">
              {APP_NAME}
            </span>
            <span className="text-[10px] text-muted-foreground/60 font-medium tabular-nums shrink-0">
              {APP_VERSION}
            </span>
          </div>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
