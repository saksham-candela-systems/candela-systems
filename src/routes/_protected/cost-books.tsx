import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_protected/cost-books")({
  beforeLoad: () => {
    throw redirect({ to: "/price-book" });
  },
});
