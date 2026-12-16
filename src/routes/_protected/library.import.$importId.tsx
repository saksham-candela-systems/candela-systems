import { createFileRoute } from "@tanstack/react-router";
import { ImportReview } from "@/components/library/import-review";

export const Route = createFileRoute("/_protected/library/import/$importId")({
  component: ImportReviewRoute,
});

function ImportReviewRoute() {
  const { importId } = Route.useParams();
  return <ImportReview importId={Number(importId)} />;
}
