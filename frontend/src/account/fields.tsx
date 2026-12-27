/** The parts account forms are made of. */

import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";

export const INPUT = `h-12 w-full rounded-control border border-line-strong bg-white px-3.5 text-body text-text
  placeholder:text-faint hover:border-faint aria-invalid:border-danger`;

export function TextField({
  label,
  hint,
  error,
  ...rest
}: { label: string; hint?: ReactNode; error?: string | null } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const secret = rest.type === "password";
  const about = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ");
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-table font-semibold text-text">{label}</label>
      <div className="relative">
        <input
          id={id}
          {...rest}
          type={secret && shown ? "text" : rest.type}
          aria-invalid={error ? true : undefined}
          aria-describedby={about || undefined}
          className={`${INPUT} ${secret ? "pr-16" : ""}`}
        />
        {secret ? (
          <button
            type="button"
            aria-pressed={shown}
            aria-label={`Show ${label.toLowerCase()}`}
            onClick={() => setShown(!shown)}
            className="absolute inset-y-1 right-1 rounded-[6px] px-3 text-label font-semibold text-accent hover:bg-subtle"
          >
            {shown ? "Hide" : "Show"}
          </button>
        ) : null}
      </div>
      {hint ? <p id={`${id}-hint`} className="mt-1.5 text-label text-muted">{hint}</p> : null}
      {error ? <p id={`${id}-error`} role="alert" className="mt-1.5 text-table text-danger">{error}</p> : null}
    </div>
  );
}

export const CODE_LENGTH = 6;

/**
 * The emailed code, one dot for each digit. It is a single input underneath, so pasting,
 * autofill and screen readers all work as they do anywhere else.
 */
export function CodeField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (next: string) => void;
  error?: string | null;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-table font-semibold text-text">Six-digit code</label>
      <div className="relative rounded-control focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-accent">
        <div aria-hidden className="flex justify-between gap-1.5">
          {Array.from({ length: CODE_LENGTH }, (_, index) => {
            const digit = value[index];
            return (
              <span
                key={index}
                className={`tnum flex aspect-square w-full max-w-14 items-center justify-center rounded-full font-display text-[24px] font-semibold ${
                  digit ? "bg-gold text-text" : index === value.length ? "border-[3px] border-accent" : "border-[3px] border-line-strong/60"
                }`}
              >
                {digit}
              </span>
            );
          })}
        </div>
        <input
          id={id}
          value={value}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
          pattern="\d{6}"
          title="The six digits from the email"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH))}
          className="absolute inset-0 h-full w-full cursor-text opacity-0"
        />
      </div>
      {error ? <p id={`${id}-error`} role="alert" className="mt-3 text-table text-danger">{error}</p> : null}
    </div>
  );
}
