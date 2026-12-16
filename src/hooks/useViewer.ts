/**
 * src/hooks/useViewer.ts
 *
 * One hook for "who is signed in", used by the sidebar, the profile page and
 * anything that stamps the current person's name onto a form.
 *
 * ## There is nothing else to ask
 *
 * This hook used to answer "and what may they do", backed by a roles table
 * and a ten-entry permission catalogue. Both are gone: authentication is the
 * AiSquared workspace's, and every signed-in workspace member uses the whole
 * app. A control is therefore never hidden or disabled because of who is
 * looking — which also removes the class of bug where the UI and the server
 * disagreed about that.
 *
 * The server function behind this never throws and never redirects, so a
 * platform hiccup degrades the name in the sidebar rather than signing
 * anybody out.
 */

import { useQuery } from "@tanstack/react-query";
import { getViewer } from "@/services/viewerService";

export const VIEWER_QUERY_KEY = ["viewer"] as const;

/**
 * The signed-in person.
 *
 * Cached for fifteen minutes: it is read on every page, it changes only at
 * sign-in and sign-out, and both of those invalidate this key explicitly.
 */
export function useViewer() {
  return useQuery({
    queryKey: VIEWER_QUERY_KEY,
    queryFn: () => getViewer(),
    staleTime: 15 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
    /**
     * No retry. This question has a definite answer and a failure already
     * resolves to the anonymous viewer server-side.
     */
    retry: false,
  });
}
