import { createFileRoute, redirect } from "@tanstack/react-router";

/** The Rate Catalogue is retired; its old address opens the Price Book. */
export const Route = createFileRoute("/_protected/rate-catalogue")({
  beforeLoad: () => {
    throw redirect({
      to: "/price-book",
      search: { retired: "rate-catalogue" },
    });
  },
});
