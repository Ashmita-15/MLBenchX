/** Signing in, creating an account, and getting back in without a password. */

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, api, type PendingCode } from "../api";
import { CODE_LENGTH, CodeField, TextField } from "../account/fields";
import { signedIn, useSession } from "../account/session";
import { Alert, Button, Spinner } from "../components/ui";
import { navigate, type AccountPage } from "../lib/router";
import { Field, FieldHeader } from "../shell/AppShell";

const PASSWORD_HINT = "At least 10 characters. A few unrelated words work well.";
const LINK = "font-semibold text-accent underline decoration-2 underline-offset-4 hover:text-accent-hover";
const message = (caught: unknown) => (caught instanceof Error ? caught.message : "That did not work. Try again.");

/** A code that was asked for survives a reload, because leaving to read the email often
 *  causes one. The ticket is useless without the code. */
const pendingKey = (purpose: string) => `mlbenchx.pending.${purpose}`;
function usePending(purpose: "verify" | "reset") {
  const [pending, setPending] = useState<PendingCode | null>(() => {
    try {
      return JSON.parse(window.sessionStorage.getItem(pendingKey(purpose)) ?? "null") as PendingCode | null;
    } catch {
      return null;
    }
  });
  return [
    pending,
    (next: PendingCode | null) => {
      setPending(next);
      try {
        if (next) window.sessionStorage.setItem(pendingKey(purpose), JSON.stringify(next));
        else window.sessionStorage.removeItem(pendingKey(purpose));
      } catch {
        // Storage can be blocked. The code still works until the page is reloaded.
      }
    },
  ] as const;
}

function Frame({ title, headline, description, children }: { title: string; headline?: string; description: ReactNode; children: ReactNode }) {
  useEffect(() => {
    const before = document.title;
    document.title = `${title} | ML-BenchX`;
    return () => {
      document.title = before;
    };
  }, [title]);
  return (
    <main className="flex min-h-screen flex-col bg-field">
      <FieldHeader />
      <Field
        title={title}
        headline={headline}
        description={description}
        fill
        visual={<div className="off-field w-full max-w-[480px] rounded-panel bg-white p-6 md:p-9 lg:ml-auto">{children}</div>}
      />
    </main>
  );
}

/** Runs a form's request, holding the button and the error while it does. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : new ApiError(message(caught), 0));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/** After signing in: the page that was asked for, or the datasets if this was the page. */
function arrive() {
  if (/^#\/?(sign-in|sign-up|forgot-password)/.test(window.location.hash)) navigate("#/datasets");
}

function SentTo({ pending, purpose, onSent, onBack }: { pending: PendingCode; purpose: "verify" | "reset"; onSent: (next: PendingCode) => void; onBack: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-3 border-t border-line pt-5 text-table text-muted">
      <p className="flex flex-wrap gap-x-5 gap-y-2">
        <button
          type="button"
          className={LINK}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setNote(null);
            try {
              onSent(await api.resendCode(pending.ticket, purpose));
              setNote("Another code is on its way. The earlier one no longer works.");
            } catch (caught) {
              setNote(message(caught));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Sending" : "Send another code"}
        </button>
        <button type="button" className={LINK} onClick={onBack}>Use a different address</button>
      </p>
      <p role="status">{note}</p>
    </div>
  );
}

function ConsoleNotice({ pending }: { pending: PendingCode }) {
  if (pending.delivery !== "console") return null;
  return (
    <Alert tone="info" title="This server has no email set up">
      The code is printed in the terminal the server runs in.
    </Alert>
  );
}

function SignIn() {
  const { expired } = useSession();
  const { busy, error, run } = useSubmit();
  return (
    <Frame title="Sign in" description="Your datasets, runs and models are as you left them.">
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void run(async () => {
            const { user } = await api.signIn(String(form.get("email")), String(form.get("password")));
            arrive();
            signedIn(user);
          });
        }}
      >
        {expired && !error ? <Alert tone="info">You were signed out. Sign in to carry on from here.</Alert> : null}
        <TextField label="Email" name="email" type="email" autoComplete="username" required autoFocus />
        <TextField label="Password" name="password" type="password" autoComplete="current-password" required />
        {error ? <Alert tone="danger">{error.message}</Alert> : null}
        <Button variant="primary" type="submit" disabled={busy} className="w-full">{busy ? <Spinner /> : null} Sign in</Button>
        <p className="flex flex-wrap justify-between gap-x-5 gap-y-2 text-table">
          <a className={LINK} href="#/sign-up">Create an account</a>
          <a className={LINK} href="#/forgot-password">Forgot your password?</a>
        </p>
      </form>
    </Frame>
  );
}

function SignUp() {
  const [pending, setPending] = usePending("verify");
  const [code, setCode] = useState("");
  const { busy, error, setError, run } = useSubmit();

  if (pending) {
    const enter = (event: FormEvent) => {
      event.preventDefault();
      void run(async () => {
        const { user } = await api.verifyEmail(pending.ticket, code).catch((caught: unknown) => {
          // A full field takes no more digits, so a refused code is cleared for the next.
          setCode("");
          throw caught;
        });
        setPending(null);
        arrive();
        signedIn(user);
      });
    };
    return (
      <Frame
        title={pending.delivery === "email" ? "Check your email" : "Enter your code"}
        description={<>{pending.delivery === "email" ? "We sent a code to" : "Enter the code for"} <span className="font-semibold text-white">{pending.email}</span>. It works for {pending.minutes} minutes, in this browser.</>}
      >
        <form className="space-y-6" onSubmit={enter}>
          <ConsoleNotice pending={pending} />
          <CodeField value={code} onChange={setCode} error={error?.message} />
          <Button variant="primary" type="submit" disabled={busy || code.length < CODE_LENGTH} className="w-full">{busy ? <Spinner /> : null} Create account</Button>
          <SentTo pending={pending} purpose="verify" onSent={(next) => { setPending(next); setCode(""); setError(null); }} onBack={() => { setPending(null); setCode(""); setError(null); }} />
        </form>
      </Frame>
    );
  }

  return (
    <Frame
      title="Create your account"
      description="Only your account can open your datasets and models. We email a code to check that the address is yours."
    >
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          void run(async () => setPending(await api.signUp(String(data.get("email")), String(data.get("password")))));
        }}
      >
        <TextField label="Email" name="email" type="email" autoComplete="username" required autoFocus />
        <TextField label="Password" name="password" type="password" autoComplete="new-password" minLength={10} required hint={PASSWORD_HINT} />
        {error ? <Alert tone="danger">{error.message}</Alert> : null}
        <Button variant="primary" type="submit" disabled={busy} className="w-full">{busy ? <Spinner /> : null} Email me a code</Button>
        <p className="text-table text-muted">Already have an account? <a className={LINK} href="#/sign-in">Sign in</a></p>
      </form>
    </Frame>
  );
}

function Forgot() {
  const [pending, setPending] = usePending("reset");
  const [code, setCode] = useState("");
  const { busy, error, setError, run } = useSubmit();

  if (pending) {
    return (
      <Frame
        title="Choose a new password"
        description={<>If <span className="font-semibold text-white">{pending.email}</span> has an account, a code is on its way there. It works for {pending.minutes} minutes, in this browser.</>}
      >
        <form
          className="space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            const password = String(new FormData(event.currentTarget).get("password"));
            void run(async () => {
              const { user } = await api.resetPassword(pending.ticket, code, password);
              setPending(null);
              arrive();
              signedIn(user);
            });
          }}
        >
          <ConsoleNotice pending={pending} />
          <CodeField value={code} onChange={setCode} />
          <input type="email" autoComplete="username" value={pending.email} readOnly hidden />
          <TextField label="New password" name="password" type="password" autoComplete="new-password" minLength={10} required hint={PASSWORD_HINT} />
          {error ? <Alert tone="danger">{error.message}</Alert> : null}
          <Button variant="primary" type="submit" disabled={busy || code.length < CODE_LENGTH} className="w-full">{busy ? <Spinner /> : null} Save password and sign in</Button>
          <SentTo pending={pending} purpose="reset" onSent={(next) => { setPending(next); setCode(""); setError(null); }} onBack={() => { setPending(null); setCode(""); setError(null); }} />
        </form>
      </Frame>
    );
  }

  return (
    <Frame title="Forgot your password?" description="Enter the address you signed up with. We email a code that lets you choose a new one.">
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          const email = String(new FormData(event.currentTarget).get("email"));
          void run(async () => setPending(await api.forgotPassword(email)));
        }}
      >
        <TextField label="Email" name="email" type="email" autoComplete="username" required autoFocus />
        {error ? <Alert tone="danger">{error.message}</Alert> : null}
        <Button variant="primary" type="submit" disabled={busy} className="w-full">{busy ? <Spinner /> : null} Email me a code</Button>
        <p className="text-table text-muted">Remembered it? <a className={LINK} href="#/sign-in">Sign in</a></p>
      </form>
    </Frame>
  );
}

const PAGES: Record<AccountPage, () => ReactNode> = { "sign-in": SignIn, "sign-up": SignUp, "forgot-password": Forgot };

export function Account({ page }: { page: AccountPage }) {
  const Page = PAGES[page];
  return <Page key={page} />;
}
