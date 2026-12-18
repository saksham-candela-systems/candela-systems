import {
  IconGridDots,
  IconFileDescription,
  IconFiles,
  IconClipboardCheck,
  IconSettings,
  IconBrain,
  IconListCheck,
  IconUserCircle,
  IconPrompt,
  IconChartBar,
  IconArrowsExchange,
  IconCurrencyDollar,
  IconClockHour4,
  IconBook2,
  IconTruckDelivery,
  type Icon,
} from "@tabler/icons-react";

export * from "./app-layout";
export * from "./app-sidebar";
export * from "./app-header";

export type NavItem = {
  title: string;
  url: string;
  icon: Icon;
  group: "main" | "tools";
  /**
   * Restricted entry: only rendered for someone the server says may open it
   * (AiSquared staff). Cosmetic — real enforcement lives server-side, in the
   * route's `beforeLoad` and in every server function behind it.
   *
   * This is the only entry gated on WHO you are. Everything else is offered
   * to every signed-in workspace member, because that is the app's only
   * access level: there are no roles and no per-page permissions to hide a
   * link behind.
   */
  internalOnly?: boolean;
  /**
   * Entry for a page the workspace can switch off in Settings. Rendered only
   * when `canSeeManagerView` (`@/lib/managerReport`) says so — the same
   * function the route's `beforeLoad` and `getManagerReport` ask.
   *
   * Cosmetic, like `internalOnly`: hiding the link is not access control,
   * because anyone who has ever been on the page still has the URL.
   */
  requiresManagerView?: boolean;
};

export type NavGroup = {
  label: string;
  items: NavItem[];
};

export const navGroups: NavGroup[] = [
  {
    label: "Navigation",
    items: [
      { title: "Projects", url: "/", icon: IconGridDots, group: "main" },
      /**
       * Directly under Projects because it is the same population seen from
       * above — and NOT marked `internalOnly`: this build has no roles, so
       * every signed-in workspace member sees it, or nobody does. Which of
       * the two is one workspace switch, read through `canSeeManagerView` in
       * `@/lib/managerReport`.
       */
      {
        title: "Manager View",
        url: "/manager",
        icon: IconChartBar,
        group: "main",
        requiresManagerView: true,
      },
      {
        title: "Drafts",
        url: "/drafts",
        icon: IconFileDescription,
        group: "main",
      },
      {
        title: "Audits & Files",
        url: "/audits",
        icon: IconFiles,
        group: "main",
      },
      {
        title: "Equipment & Material Prices",
        url: "/library/prices",
        icon: IconCurrencyDollar,
        group: "main",
      },
      {
        title: "Installation Time",
        url: "/library/installation-time",
        icon: IconClockHour4,
        group: "main",
      },
      {
        title: "Vendors & Packages",
        url: "/vendors",
        icon: IconTruckDelivery,
        group: "main",
      },
      {
        title: "Approvals",
        url: "/approvals",
        icon: IconClipboardCheck,
        group: "main",
      },
      {
        title: "Settings",
        url: "/settings",
        icon: IconSettings,
        group: "main",
      },
      {
        title: "Prompt Config",
        url: "/prompt-configs",
        icon: IconPrompt,
        group: "main",
        internalOnly: true,
      },
      /**
       * Same audience and same server-side rule as Prompt Config (a verified
       * @aisquared.ai account): `internalOnly` hides it from everyone else,
       * and the route + every log server function enforce it.
       */
      {
        title: "HTTP Logs",
        url: "/http-logs",
        icon: IconArrowsExchange,
        group: "main",
        internalOnly: true,
      },
      {
        title: "Profile",
        url: "/profile",
        icon: IconUserCircle,
        group: "main",
      },
    ],
  },
  {
    label: "Tools",
    items: [
      { title: "Lumen AI", url: "/lumen-ai", icon: IconBrain, group: "tools" },
      {
        title: "Background jobs",
        url: "/jobs",
        icon: IconListCheck,
        group: "tools",
      },
      {
        title: "Rate Catalogue",
        url: "/rate-catalogue",
        icon: IconBook2,
        group: "tools",
      },
      {
        title: "Cost Books",
        url: "/cost-books",
        icon: IconBook2,
        group: "tools",
      },
    ],
  },
];

// Flat list kept for breadcrumb lookup in app-header.tsx
export const routes: NavItem[] = navGroups.flatMap((g) => g.items);
