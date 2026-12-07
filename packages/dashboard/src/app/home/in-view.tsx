"use client";

/**
 * Sets data-in="true" once its content has scrolled into view, and leaves it
 * set. The panels' own animations key off that attribute in CSS, so the server
 * renders them whole and only the entrance needs JavaScript.
 */

import { useInView } from "motion/react";
import { useRef, type ReactNode } from "react";

export function InView({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, margin: "0px 0px -18% 0px" });
  return (
    <div ref={ref} className={className} data-in={seen}>
      {children}
    </div>
  );
}
