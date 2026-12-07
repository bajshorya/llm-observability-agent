"use client";

/**
 * The hero's product window: it replays one incident from the built-in demo.
 * Log lines stream in, three of them are errors, the window is flagged and a
 * new row lands at the top of the queue, then the three verdict lines arrive
 * one after another. It plays once, when scrolled into view; with reduced
 * motion it simply shows the finished state. Nothing here is live data, and the
 * window says so.
 */

import { AnimatePresence, motion, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";

const LOGS: Array<{ t: string; lv: "info" | "error"; msg: string }> = [
  { t: "18:58:41", lv: "info", msg: "GET /orders/2181 200 38ms" },
  { t: "18:58:52", lv: "info", msg: "POST /orders 201 64ms" },
  { t: "18:59:03", lv: "info", msg: "GET /orders/2204 200 41ms" },
  { t: "19:00:14", lv: "error", msg: "TypeError: Cannot read properties of null (reading 'toFixed')" },
  { t: "19:00:14", lv: "error", msg: "TypeError: Cannot read properties of null (reading 'toFixed')" },
  { t: "19:00:15", lv: "error", msg: "POST /orders 500 12ms" },
];

/** Milliseconds after the window scrolls into view. */
const AT = { log: [300, 900, 1500, 2600, 3000, 3300], queue: 4000, spotted: 4700, judged: 5700, explained: 6900 } as const;

const DISMISSED = ["Deploy restart", "Nightly batch job", "Rate-limit storm"];

export function HeroWindow() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.25 });
  const reduced = useReducedMotion();
  const [logs, setLogs] = useState(0);
  const [stage, setStage] = useState(0); // 0 none, 1 queue, 2 spotted, 3 judged, 4 explained

  useEffect(() => {
    if (reduced) {
      setLogs(LOGS.length);
      setStage(4);
      return;
    }
    if (!inView) return;
    const timers = [
      ...AT.log.map((ms, i) => setTimeout(() => setLogs(i + 1), ms)),
      setTimeout(() => setStage(1), AT.queue),
      setTimeout(() => setStage(2), AT.spotted),
      setTimeout(() => setStage(3), AT.judged),
      setTimeout(() => setStage(4), AT.explained),
    ];
    return () => timers.forEach(clearTimeout);
  }, [inView, reduced]);

  const block = { initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4, ease: "easeOut" as const } };

  return (
    <div ref={ref} className="win-wrap">
      <div className="win" role="img" aria-label="Example from the built-in demo: logs from orders-api stream in, a repeated TypeError is flagged, judged a real high-severity incident, and traced to commit 0c701a0.">
        <div className="win-bar">
          <span className="win-crumb"><i className="dot" />orders-api<em>production</em></span>
          <span className="win-tag">example from the demo, not your data</span>
        </div>
        <div className="win-body">
          <aside className="win-queue">
            <p className="win-h">Flagged windows</p>
            <ul>
              <AnimatePresence initial={false}>
                {stage >= 1 && (
                  <motion.li
                    key="new"
                    className="q real"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    transition={{ duration: 0.45, ease: "easeOut" }}
                  >
                    <span><b className="sev">High</b><span className="svc">orders-api</span></span>
                    <span className="q-t">New error: TypeError on POST /orders</span>
                  </motion.li>
                )}
              </AnimatePresence>
              {DISMISSED.map((name) => (
                <li key={name} className="q off">
                  <span><b className="sev quiet">Dismissed</b></span>
                  <span className="q-t">{name}</span>
                </li>
              ))}
            </ul>
          </aside>
          <section className="win-main">
            <p className="win-h">orders-api, last 5 minutes</p>
            <ol className="win-logs">
              {LOGS.slice(0, logs).map((l, i) => (
                <motion.li
                  key={i}
                  className={l.lv === "error" ? "err" : undefined}
                  initial={reduced ? false : { opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.25 }}
                >
                  <span className="t">{l.t}</span>
                  <span className="lv">{l.lv}</span>
                  <span className="m">{l.msg}</span>
                </motion.li>
              ))}
            </ol>
            <div className="win-verdict">
              {stage >= 2 && (
                <motion.div {...block} className="v">
                  <b>Spotted</b>
                  <span>A new error that was not in the last hour. Error rate went from 0.2% to 31%.</span>
                </motion.div>
              )}
              {stage >= 3 && (
                <motion.div {...block} className="v">
                  <b>Judged</b>
                  <span><em className="sev">Real incident, high.</em> A new failure that starts all at once is not routine noise.</span>
                </motion.div>
              )}
              {stage >= 4 && (
                <motion.div {...block} className="v">
                  <b>Explained</b>
                  <span>Most likely commit <code>0c701a0</code>, &ldquo;show the promotional total on order responses&rdquo;. Suggested fix: handle a null price before formatting it.</span>
                </motion.div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
