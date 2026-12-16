import { createFileRoute } from "@tanstack/react-router";
import { LibraryPage } from "@/components/library/library-page";

export const Route = createFileRoute("/_protected/library/installation-time")({
  component: () => <LibraryPage view="labor" />,
});
