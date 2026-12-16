/**
 * src/routes/sign-in.tsx
 *
 * Sign in with an AiSquared workspace account.
 *
 * ## One authentication layer, so one screen
 *
 * This page used to carry a whole denial vocabulary — pending access request,
 * declined request, deactivated member, "you authenticated but you're not on
 * this app's team". None of those states exist any more: membership of the
 * workspace *is* access to the app, so the only outcomes are "signed in" and
 * "those credentials didn't match", and the second is shown inside the form.
 *
 * ## The search params are validated, and that is load-bearing
 *
 * TanStack Router's default serializer JSON-encodes a value that would
 * otherwise parse as JSON, so reading the raw query string by hand silently
 * mismatches (a `"1"` arrives as `%221%22`, quotes and all). `validateSearch`
 * hands the decoding back to the router; everything is optional and
 * `.catch(undefined)`, because a mangled parameter must cost the redirect, not
 * the form.
 */

import SignInForm from "@/components/sign-in-form";
import { IconHexagon3d, IconShieldOff } from "@tabler/icons-react";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { APP_NAME } from "@/lib/constants";

const signInSearch = z.object({
  /** Where they were headed before the guard sent them here. */
  redirect: z.string().optional().catch(undefined),
  /** Set when a session expired mid-visit, so the trip here is explained. */
  expired: z.coerce.boolean().optional().catch(undefined),
});

export const Route = createFileRoute("/sign-in")({
  validateSearch: signInSearch,
  component: RouteComponent,
});

function RouteComponent() {
  const { redirect, expired } = Route.useSearch();

  return (
    <div className="flex min-h-svh h-full w-full flex-col items-center justify-between p-4">
      <div className="mb-8 flex items-center gap-2.5">
        <div className="flex size-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <IconHexagon3d className="size-4" />
        </div>
        <span className="text-base font-semibold tracking-tight">
          {APP_NAME}
        </span>
      </div>
      <div className="flex w-full items-center justify-center bg-background p-6 md:p-10 lg:w-1/2">
        <div className="w-full max-w-sm space-y-4">
          {expired === true && (
            <div className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3">
              <IconShieldOff className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-destructive">
                  Your session has ended
                </p>
                <p className="text-xs text-destructive/80">
                  Sign in again with your workspace account to carry on.
                </p>
              </div>
            </div>
          )}
          <SignInForm redirectTo={redirect ?? "/"} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        &copy; {new Date().getFullYear()} {APP_NAME}. All rights reserved.
      </p>
    </div>
  );
}
