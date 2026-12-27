/** Where a signed-in person can go from any page, and what they can do with their account. */

import { ChevronDown, UserRound } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import { Alert, Button, Dialog, Spinner } from "../components/ui";
import { navigate } from "../lib/router";
import { TextField } from "./fields";
import { signedOut, useSession } from "./session";

const message = (caught: unknown) => (caught instanceof Error ? caught.message : "That did not work. Try again.");

function ChangePassword({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(String(form.get("current")), String(form.get("password")));
      setDone(true);
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Change your password">
      {done ? (
        <div className="space-y-5 pb-2">
          <p className="text-body text-text">Your password is changed. Every other browser that was signed in has been signed out.</p>
          <Button variant="primary" onClick={onClose}>Close</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5 pb-2">
          {/* Lets a password manager know whose password this is. */}
          <input type="email" autoComplete="username" value={user?.email ?? ""} readOnly hidden />
          <TextField label="Current password" name="current" type="password" autoComplete="current-password" required />
          <TextField label="New password" name="password" type="password" autoComplete="new-password" minLength={10} required hint="At least 10 characters. A few unrelated words work well." />
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : null} Change password</Button>
        </form>
      )}
    </Dialog>
  );
}

function DeleteAccount({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password"));
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount(password);
      navigate("#/");
      signedOut();
    } catch (caught) {
      setError(message(caught));
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Delete your account?">
      <form onSubmit={submit} className="space-y-5 pb-2">
        <p className="text-body text-text">
          This deletes the account for <span className="font-semibold">{user?.email}</span> with every dataset, plan, run and
          saved model in it. It cannot be undone. Models you have already downloaded keep working.
        </p>
        <input type="email" autoComplete="username" value={user?.email ?? ""} readOnly hidden />
        <TextField label="Your password, to confirm" name="password" type="password" autoComplete="current-password" required />
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <div className="flex flex-wrap gap-2.5">
          <Button type="button" disabled={busy} onClick={onClose}>Keep my account</Button>
          <Button variant="danger" type="submit" disabled={busy}>{busy ? <Spinner /> : null} Delete everything</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function AccountMenu() {
  const { user } = useSession();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<"password" | "delete" | null>(null);
  const [leaving, setLeaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Stable, because a dialog takes focus again whenever this changes.
  const close = useCallback(() => setDialog(null), []);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!user) return null;
  const item = "block w-full rounded-[6px] px-3 py-2 text-left text-table font-medium hover:bg-subtle";
  const choose = (next: "password" | "delete") => () => {
    setOpen(false);
    setDialog(next);
  };

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls="account-menu"
        onClick={() => setOpen(!open)}
        className="flex h-9 items-center gap-1.5 rounded-control px-2 font-medium text-white hover:bg-white/15"
      >
        <UserRound size={18} aria-hidden />
        <span className="max-w-48 truncate max-lg:sr-only">{user.email}</span>
        <ChevronDown size={15} aria-hidden className={`max-sm:hidden ${open ? "rotate-180" : ""}`} />
      </button>
      {/* The ring keeps the white menu apart from the landing page's white headline. */}
      {open ? (
        <div id="account-menu" className="off-field absolute right-0 z-40 mt-2 w-64 max-w-[calc(100vw-2.5rem)] rounded-panel bg-white p-2 shadow-lg [.field_&]:ring-[5px] [.field_&]:ring-field">
          <p className="truncate px-3 pt-1.5 pb-2 text-label text-muted" title={user.email}>Signed in as {user.email}</p>
          <button type="button" className={item} onClick={choose("password")}>Change password</button>
          <button
            type="button"
            className={item}
            disabled={leaving}
            onClick={async () => {
              setLeaving(true);
              // The cookie is the server's to clear. If it can't be reached, saying
              // "signed out" would be untrue, so the menu stays as it is.
              try {
                await api.signOut();
                navigate("#/");
                signedOut();
              } catch {
                setLeaving(false);
              }
            }}
          >
            {leaving ? "Signing out" : "Sign out"}
          </button>
          <button type="button" className={`${item} text-danger`} onClick={choose("delete")}>Delete account</button>
        </div>
      ) : null}
      <ChangePassword key={`password-${dialog === "password"}`} open={dialog === "password"} onClose={close} />
      <DeleteAccount key={`delete-${dialog === "delete"}`} open={dialog === "delete"} onClose={close} />
    </div>
  );
}

/** The links every signed-in page has in its header. */
export function AccountNav({ here }: { here?: "datasets" | "models" }) {
  const { user, status } = useSession();
  const link = "shrink-0 font-medium text-white underline decoration-2 underline-offset-[6px] hover:decoration-white";
  const at = (page: "datasets" | "models") => ({
    "aria-current": here === page ? ("page" as const) : undefined,
    className: `${link} ${here === page ? "decoration-gold" : "decoration-white/40"}`,
  });
  return (
    <nav aria-label="Main" className="flex items-center gap-x-4 text-[15px] sm:gap-x-6">
      {user ? (
        <>
          <a href="#/datasets" {...at("datasets")}>Datasets</a>
          <a href="#/models" {...at("models")}>Models</a>
          <AccountMenu />
        </>
      ) : status === "loading" ? null : (
        <a href="#/sign-in" className={`${link} decoration-white/40`}>Sign in</a>
      )}
    </nav>
  );
}
