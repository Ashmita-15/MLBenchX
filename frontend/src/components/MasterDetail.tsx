/**
 * A list beside a persistent inspector.
 *
 * From 1024px the two sit side by side and the inspector stays in view while the list
 * scrolls. Below that there is no room for both, so choosing a row replaces the list
 * with the full inspector and a way back, rather than squeezing either.
 */

import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "./ui";

export function MasterDetail({
  master,
  detail,
  detailOpen,
  onBack,
  detailLabel,
  wide = false,
}: {
  master: ReactNode;
  detail: ReactNode;
  /** Small screens only: whether the reader has chosen a row. */
  detailOpen: boolean;
  onBack: () => void;
  detailLabel: string;
  wide?: boolean;
}) {
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!detailOpen || window.matchMedia("(min-width: 1024px)").matches) return;
    detailRef.current?.scrollIntoView({ block: "start" });
  }, [detailOpen]);

  return (
    <div
      className={`grid min-w-0 items-start gap-x-10 gap-y-5 ${
        wide ? "lg:grid-cols-[minmax(0,1fr)_420px]" : "lg:grid-cols-[minmax(0,1fr)_360px]"
      } ${wide ? "2xl:grid-cols-[minmax(0,1fr)_460px]" : "2xl:grid-cols-[minmax(0,1fr)_400px]"}`}
    >
      <div className={`min-w-0 ${detailOpen ? "max-lg:hidden" : ""}`}>{master}</div>
      <aside
        ref={detailRef}
        aria-label={detailLabel}
        className={`min-w-0 scroll-mt-20 lg:sticky lg:top-20 ${detailOpen ? "" : "max-lg:hidden"}`}
      >
        <Button variant="ghost" size="sm" onClick={onBack} className="mb-2 lg:hidden">
          <ArrowLeft size={14} aria-hidden /> Back to list
        </Button>
        <div
          data-scroll
          tabIndex={0}
          role="region"
          aria-label={detailLabel}
          className="panel lg:max-h-[calc(100vh-104px)] lg:overflow-y-auto"
        >
          {detail}
        </div>
      </aside>
    </div>
  );
}
