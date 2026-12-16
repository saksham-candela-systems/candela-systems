/**
 * src/components/sign-in-form.tsx
 *
 * The sign-in form.
 *
 * ## It signs you in to your AiSquared workspace, and that is the whole model
 *
 * This app briefly owned sign-in itself — passwords stored against a local
 * `app_users` row, a session table, self-service access requests. That is all
 * gone. The form posts the credentials to the platform (`POST /api/v1/login`
 * via the base tRPC `auth.signIn`), which sets the workspace token cookie.
 * Anybody who is a member of the workspace can sign in; there is nothing else
 * to be on a list for, and no second password to forget.
 *
 * ## A refusal is shown in the form, not as a toast
 *
 * A toast for "that password is wrong" disappears while the person is still
 * reading it and leaves the form looking untouched. The reason sits above the
 * fields until they change something.
 *
 * ## How the platform actually reports a bad credential — measured, not assumed
 *
 * `POST https://api.squared.ai/api/v1/login` answers **HTTP 401** with
 * `{"errors":[{"detail":"Invalid login credentials, please try again"}]}`.
 * It is deliberately incurious: an address with no account and a real address
 * with the wrong password get the byte-identical response, so this form can
 * never say which of the two happened.
 *
 * That 401 reaches us through the base tRPC layer as a `TRPCClientError` whose
 * message is the generic `"AIS API request failed with status 401"` — the
 * platform's own `errors[].detail` is dropped on the way, because the base
 * helper only looks for a top-level `message` key. This code used to sniff
 * that string for the words "invalid"/"credential"/"password", none of which
 * appear in it, so **every wrong password was reported as "we couldn't sign
 * you in just now, try again in a moment"** — a transient-glitch message for a
 * permanent condition, which invites somebody to retype the same password
 * forever instead of going and resetting it. The status code is matched now,
 * not the wording.
 */

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { IconAlertTriangle, IconEye, IconEyeOff } from "@tabler/icons-react";

import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { useRouter } from "@tanstack/react-router";
import { safeReturnPath } from "@/lib/returnPath";
import { isEmbedded } from "@/lib/auth-bridge";
import { useSignIn } from "@/hooks/useAuth";
import { VIEWER_QUERY_KEY } from "@/hooks/useViewer";
import { TRPCClientError } from "@trpc/client";
import { WORKSPACE_APP_URL } from "@/lib/constants";

/** Shown with the "wrong credentials" refusal — the two things worth trying. */
const CREDENTIALS_REFUSED =
  "That email and password didn't match. The workspace didn't recognise this combination.";

/**
 * Was this refusal the platform saying "no", or something going wrong?
 *
 * Matched on the HTTP status rather than the message text: the message is the
 * base layer's own generic string and has been reworded before now, whereas
 * 401 is what the platform actually returns for a bad credential.
 */
function isCredentialRefusal(error: unknown): boolean {
  if (error instanceof TRPCClientError) {
    const data = error.data as
      | { httpStatus?: number; code?: string }
      | undefined;
    if (data?.httpStatus === 401 || data?.code === "UNAUTHORIZED") return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthor|invalid|credential|password/i.test(message);
}

const signInFormSchema = z.object({
  email: z.email({ message: "Invalid email address" }),
  /**
   * Only "did you type anything" here, deliberately. A length rule belongs
   * where a password is *set* — which is the workspace, not this app.
   */
  password: z.string().min(1, { error: "Enter your password" }),
});

export default function SignInForm({
  className,
  /** Prefilled when they arrived from a screen that already knew the address. */
  defaultEmail = "",
  /** Where to land after signing in. */
  redirectTo = "/",
  ...props
}: React.ComponentProps<"div"> & {
  defaultEmail?: string;
  redirectTo?: string;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const attempt = useSignIn({
    onSuccess: (result) => {
      // A bad credential arrives as a 401 and lands in onError, not here (see
      // the header). This is the belt-and-braces path: some platform
      // deployments answer 200 with an `errors` array instead, and a "success"
      // carrying no token must never send anybody onward to a page that will
      // immediately bounce them back.
      const failure = result.errors?.[0] ?? result.data?.errors?.[0];
      if (failure) {
        setProblem(failure.detail ?? failure.title ?? CREDENTIALS_REFUSED);
        return;
      }
      if (!result.data?.attributes.token) {
        setProblem(CREDENTIALS_REFUSED);
        return;
      }
      // Every screen reads the signed-in person from this key, so it must not
      // be served from a cache belonging to whoever was signed in before.
      void qc.invalidateQueries({ queryKey: VIEWER_QUERY_KEY });
      toast.success("Signed in");
      // `redirect` is a full path with its query string (e.g.
      // `/new-quote?draft=4`); `navigate({ to })` treats it as a route path, so
      // hand it to the router's history as-is.
      router.history.push(safeReturnPath(redirectTo));
    },
    onError: (err: Error) =>
      setProblem(
        isCredentialRefusal(err)
          ? CREDENTIALS_REFUSED
          : "We couldn't reach your workspace just now. Try again in a moment.",
      ),
  });

  /**
   * Only shown for a refusal, never for a connection problem — "go and reset
   * your password" is unhelpful advice when the request never arrived.
   */
  const refused = problem === CREDENTIALS_REFUSED;

  const form = useForm({
    defaultValues: { email: defaultEmail, password: "" },
    validators: { onSubmit: signInFormSchema },
    onSubmit: async (values) => {
      setProblem(null);
      attempt.mutate({ ...values.value, embedded: isEmbedded() });
    },
  });

  const clearProblem = () => {
    if (problem) setProblem(null);
  };

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card>
        <CardHeader className="text-center">
          <CardTitle className="text-lg font-semibold">
            Sign in to your account
          </CardTitle>
          <CardDescription>
            Use your AiSquared workspace email and password.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {problem && (
            <Alert variant="destructive" className="mb-4">
              <IconAlertTriangle />
              <AlertDescription>
                <span className="block">{problem}</span>
                {refused && (
                  <span className="mt-2 block text-xs opacity-90">
                    This form needs an email and password. If you normally open
                    your workspace with Google or single sign-on, there may be
                    no password set on your account yet. Set or reset one at{" "}
                    <a
                      href={WORKSPACE_APP_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium underline underline-offset-2"
                    >
                      app.squared.ai
                    </a>
                    , then sign in here with it.
                  </span>
                )}
              </AlertDescription>
            </Alert>
          )}

          <form
            id="sign-in-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              form.handleSubmit();
            }}
          >
            <FieldGroup>
              <form.Field
                name="email"
                // biome-ignore lint/correctness/noChildrenProp: a function child is how we read isInvalid
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;

                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>Email</FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => {
                          field.handleChange(e.target.value);
                          clearProblem();
                        }}
                        aria-invalid={isInvalid}
                        type="email"
                        placeholder="you@company.com"
                        autoComplete="email"
                      />
                      {isInvalid && (
                        <FieldError errors={field.state.meta.errors} />
                      )}
                    </Field>
                  );
                }}
              />
              <form.Field
                name="password"
                // biome-ignore lint/correctness/noChildrenProp: a function child is how we read isInvalid
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;

                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>Password</FieldLabel>
                      <div className="relative">
                        <Input
                          id={field.name}
                          name={field.name}
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => {
                            field.handleChange(e.target.value);
                            clearProblem();
                          }}
                          aria-invalid={isInvalid}
                          type={showPassword ? "text" : "password"}
                          placeholder="••••••••"
                          autoComplete="current-password"
                          className="pr-9"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={
                            showPassword ? "Hide password" : "Show password"
                          }
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                          tabIndex={-1}
                        >
                          {showPassword ? (
                            <IconEyeOff className="size-4" />
                          ) : (
                            <IconEye className="size-4" />
                          )}
                        </button>
                      </div>
                      {isInvalid && (
                        <FieldError errors={field.state.meta.errors} />
                      )}
                    </Field>
                  );
                }}
              />
              <Field>
                <Button
                  type="submit"
                  size="lg"
                  form="sign-in-form"
                  disabled={attempt.isPending}
                >
                  {attempt.isPending ? <Spinner /> : "Sign in"}
                </Button>
                <FieldDescription className="text-center">
                  Accounts and passwords are managed in your AiSquared
                  workspace.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
