/** `inverse` is for a page whose background is already the brand colour. */
export function Brand({ href = "#/", inverse = false }: { href?: string; inverse?: boolean }) {
  return (
    <a href={href} className={`inline-flex items-center gap-2 rounded-[4px] font-semibold ${inverse ? "text-[17px] text-white" : "text-section text-text"}`}>
      <svg viewBox="0 0 32 32" className="h-5 w-5" aria-hidden>
        <rect width="32" height="32" rx="6" fill={inverse ? "white" : "var(--color-accent)"} />
        <path d="M8 23V15M16 23V9M24 23v-5" stroke={inverse ? "var(--color-field)" : "white"} strokeWidth="3.5" strokeLinecap="round" />
      </svg>
      ML-BenchX
    </a>
  );
}
