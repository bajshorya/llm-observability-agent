"use client";

/**
 * The hero's background: a planet's limb drawn as a dot matrix, with sonar rings
 * crossing it (the brand mark, made large). Every few rings, one is an incident
 * and goes red. Canvas 2D, no WebGL, so it runs everywhere and costs nothing
 * when the tab is hidden or the hero is off screen. With reduced motion it
 * draws one still frame.
 */

import { useEffect, useRef } from "react";

const GAP = 11; // px between dots
const FPS = 24;
const MINT: [number, number, number] = [110, 231, 200];
const ALARM: [number, number, number] = [255, 90, 71];
const LEVELS = 7;

type Ring = { x: number; y: number; born: number; alarm: boolean };

export function HeroField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let w = 0;
    let h = 0;
    let raf = 0;
    let visible = true;
    let last = 0;
    const rings: Ring[] = [];
    let nextRing = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    /** The planet: a disc in the hero's upper right, partly off the top edge. */
    const disc = () => {
      const R = Math.max(Math.min(w * 0.36, 560), 300);
      return { R, cx: w > 900 ? w * 0.78 : w * 0.62, cy: Math.min(h * 0.3, 430) };
    };

    const frame = (now: number) => {
      const t = now / 1000;
      if (t >= nextRing) {
        const n = rings.length;
        const g = disc();
        const a = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * g.R * 0.8;
        rings.push({ x: g.cx + Math.cos(a) * r, y: g.cy + Math.sin(a) * r, born: t, alarm: n % 4 === 3 });
        if (rings.length > 4) rings.shift();
        nextRing = t + 3.2;
      }

      ctx.clearRect(0, 0, w, h);
      const { R, cx, cy } = disc();

      const buckets: Array<Array<[number, number]>> = Array.from({ length: LEVELS }, () => []);
      const alarmBuckets: Array<Array<[number, number]>> = Array.from({ length: LEVELS }, () => []);

      for (let y = GAP / 2; y < h; y += GAP) {
        for (let x = GAP / 2; x < w; x += GAP) {
          const dist = Math.hypot(x - cx, y - cy);
          const depth = R - dist; // > 0 inside the disc
          if (depth < -3) continue;
          // A sphere lit from the upper left, with a bright rim and a little surface texture.
          let v = 0;
          if (depth > 0) {
            const nx = (x - cx) / R;
            const ny = (y - cy) / R;
            const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
            const shade = Math.max(0, -0.45 * nx - 0.5 * ny + 0.75 * nz);
            const grain = Math.sin(x * 0.021 + t * 0.12) * Math.sin(y * 0.027 - t * 0.09) * Math.sin((x + y) * 0.013);
            v = 0.2 + shade * 0.8 + grain * 0.14 + 0.6 * Math.exp(-depth / 30);
          } else {
            v = 0.18;
          }
          let alarm = false;
          for (const ring of rings) {
            const age = t - ring.born;
            const radius = age * 150;
            const d = Math.abs(Math.hypot(x - ring.x, y - ring.y) - radius);
            if (d < 26) {
              const lift = (1 - d / 26) * Math.max(0, 1 - age / 5) * 0.95;
              if (lift > 0.05 && depth > 0) {
                v += lift;
                if (ring.alarm) alarm = true;
              }
            }
          }
          const lvl = Math.min(LEVELS - 1, Math.floor(v * LEVELS));
          if (lvl <= 0) continue;
          (alarm ? alarmBuckets : buckets)[lvl]!.push([x, y]);
        }
      }

      for (const [list, color] of [[buckets, MINT], [alarmBuckets, ALARM]] as const) {
        for (let l = 1; l < LEVELS; l++) {
          const dots = list[l]!;
          if (dots.length === 0) continue;
          const a = 0.12 + (l / LEVELS) * 0.8;
          ctx.fillStyle = `rgba(${color[0]},${color[1]},${color[2]},${a.toFixed(3)})`;
          ctx.beginPath();
          const s = 1.4 + (l / LEVELS) * 2;
          for (const [x, y] of dots) ctx.rect(x - s / 2, y - s / 2, s, s);
          ctx.fill();
        }
      }
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden || now - last < 1000 / FPS) return;
      last = now;
      frame(now);
    };

    resize();
    if (reduced) {
      { const g = disc(); rings.push({ x: g.cx, y: g.cy, born: 0, alarm: false }); }
      frame(2200);
    } else {
      raf = requestAnimationFrame(loop);
    }
    const ro = new ResizeObserver(() => {
      resize();
      if (reduced) frame(2200);
    });
    ro.observe(canvas);
    const io = new IntersectionObserver(([entry]) => { visible = entry?.isIntersecting ?? true; });
    io.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  return <canvas ref={ref} className="field" aria-hidden="true" />;
}
