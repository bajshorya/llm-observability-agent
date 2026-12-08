"use client";

/** Fills the clipboard with a brief for a coding assistant. Changes nothing on the server. */

import { useState } from "react";

export function CopyPrompt({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed"); // clipboard needs HTTPS or localhost
    }
    setTimeout(() => setState("idle"), 2500);
  }

  return (
    <button type="button" className="copy-prompt" onClick={copy} aria-live="polite">
      {state === "copied" ? "Copied" : state === "failed" ? "Copy failed: select the text below" : "Copy as prompt"}
    </button>
  );
}
