// The hero: listed positions drawn as vesting schedules on one shared time
// axis. Each lane is a grant; the filled part has unlocked; small tokens move
// along the part that is still unlocking. With no listings it draws a fixed
// set of example lanes and is hidden from assistive tech.

import { useEffect, useRef } from "react";

import type { Schedule } from "../chain";

type Lane = { start: number; end: number; recovery: number };

/** Example lanes (relative times) shown before anything is listed. */
const EXAMPLE: Lane[] = [
  { start: 0.05, end: 0.55, recovery: 0.9 },
  { start: 0.18, end: 0.62, recovery: 0.95 },
  { start: 0.3, end: 0.88, recovery: 1 },
  { start: 0.1, end: 0.38, recovery: 0.8 },
  { start: 0.42, end: 0.92, recovery: 1 },
  { start: 0.24, end: 0.74, recovery: 0.97 },
  { start: 0.36, end: 0.58, recovery: 0.85 },
];
const EXAMPLE_NOW = 0.47;

export type Window = { from: number; to: number };

/**
 * Map real schedules onto 0…1 of a shared window (pure; tested). `window`
 * is the real time span the axis covers, or null for the example lanes.
 */
export function lanesFor(schedules: Schedule[], now: number): { lanes: Lane[]; now: number; window: Window | null } {
  if (schedules.length === 0) return { lanes: EXAMPLE, now: EXAMPLE_NOW, window: null };
  const lo = Math.min(now, ...schedules.map((s) => s.start));
  const hi = Math.max(now, ...schedules.map((s) => s.end));
  const pad = (hi - lo) * 0.08 || 1;
  const a = lo - pad;
  const span = hi + pad - a;
  const at = (x: number) => (x - a) / span;
  return {
    lanes: schedules.map((s) => ({ start: at(s.start), end: at(s.end), recovery: Math.min(1, at(s.recovery)) })),
    now: at(now),
    window: { from: a, to: a + span },
  };
}

/**
 * Which axis labels fit (pure; tested): "Today" under the now line always,
 * and the window's start and end dates when they do not collide with it.
 * Positions are in pixels along the axis; `widths` are measured label widths.
 */
export function axisLabelsFit(axis: { left: number; right: number; now: number }, widths: { start: number; end: number; now: number }, gap = 12) {
  const nowLeft = axis.now - widths.now / 2;
  const nowRight = axis.now + widths.now / 2;
  return {
    start: axis.left + widths.start + gap <= nowLeft,
    end: axis.right - widths.end - gap >= nowRight,
  };
}

/** Axis label size in CSS pixels; matches the --small type step. */
const labelPx = 12;

function cssVar(el: Element, name: string) {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

export function VestingField(props: {
  schedules: Schedule[];
  now: number;
  label: string;
  axis: { today: string; date: (ms: number) => string };
  /** A picked time drawn as a second line (the hero's date slider), or null. */
  probe?: number | null;
}) {
  const { schedules, now, label } = props;
  const { today, date } = props.axis;
  const ref = useRef<HTMLCanvasElement>(null);
  // The probe moves without restarting the intro: draw() reads it from a ref.
  const probeRef = useRef<number | null>(props.probe ?? null);
  const redrawRef = useRef<(() => void) | null>(null);
  const real = schedules.length > 0;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { lanes, now: nowAt, window: span } = lanesFor(schedules, now);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let raf = 0;
    let w = 0;
    let h = 0;

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const box = canvas.getBoundingClientRect();
      w = box.width;
      h = box.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (tick: number) => {
      const ink = cssVar(canvas, "--ink");
      const accent = cssVar(canvas, "--accent");
      const soft = cssVar(canvas, "--accent-soft");
      const rule = cssVar(canvas, "--rule");
      const muted = cssVar(canvas, "--muted");
      ctx.clearRect(0, 0, w, h);
      const padX = 16;
      const top = 16;
      const axisH = 30;
      const laneH = (h - top - axisH) / lanes.length;
      const x = (u: number) => padX + u * (w - padX * 2);
      const intro = reduce ? 1 : Math.min(1, tick / 70);

      // now line
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(x(nowAt), 8);
      ctx.lineTo(x(nowAt), h - axisH + 4);
      ctx.stroke();
      ctx.setLineDash([]);

      // the slider's picked day, solid, so it reads apart from today
      const probe = probeRef.current;
      if (probe !== null && span) {
        const xp = x((probe - span.from) / (span.to - span.from));
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(xp, 8);
        ctx.lineTo(xp, h - axisH + 4);
        ctx.stroke();
        ctx.fillStyle = ink;
        ctx.beginPath();
        ctx.arc(xp, 8, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      // time axis: "Today" under the now line, the window's dates at the ends
      const yAxis = h - axisH + 0.5;
      ctx.strokeStyle = rule;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x(0), yAxis);
      ctx.lineTo(x(1), yAxis);
      ctx.stroke();
      ctx.font = `600 ${labelPx}px ${cssVar(canvas, "--font")}`;
      ctx.textBaseline = "alphabetic";
      const yText = h - 10;
      const startText = span ? date(span.from) : "";
      const endText = span ? date(span.to) : "";
      const fit = axisLabelsFit(
        { left: x(0), right: x(1), now: x(nowAt) },
        { start: ctx.measureText(startText).width, end: ctx.measureText(endText).width, now: ctx.measureText(today).width },
      );
      ctx.fillStyle = muted;
      if (span && fit.start) {
        ctx.textAlign = "left";
        ctx.fillText(startText, x(0), yText);
      }
      if (span && fit.end) {
        ctx.textAlign = "right";
        ctx.fillText(endText, x(1), yText);
      }
      ctx.fillStyle = accent;
      ctx.textAlign = "center";
      const half = ctx.measureText(today).width / 2;
      ctx.fillText(today, Math.min(x(1) - half, Math.max(x(0) + half, x(nowAt))), yText);

      lanes.forEach((lane, i) => {
        const yLow = top + laneH * (i + 1) - laneH * 0.18;
        const yHigh = yLow - laneH * 0.62;
        const grow = Math.min(1, Math.max(0, intro * 1.6 - i * 0.08));
        const xs = x(lane.start);
        const xe = x(lane.end);
        const xr = x(lane.recovery);
        const share = Math.min(1, Math.max(0, (nowAt - lane.start) / (lane.end - lane.start || 1)));
        const xn = xs + (xe - xs) * share;
        const yn = yLow - (yLow - yHigh) * share;

        // baseline
        ctx.strokeStyle = rule;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x(0), yLow + 0.5);
        ctx.lineTo(x(0) + (x(1) - x(0)) * grow, yLow + 0.5);
        ctx.stroke();

        // unlocked area
        if (share > 0 && grow > 0) {
          ctx.fillStyle = soft;
          ctx.beginPath();
          ctx.moveTo(xs, yLow);
          ctx.lineTo(xs + (xn - xs) * grow, yLow - (yLow - yn) * grow);
          ctx.lineTo(xs + (xn - xs) * grow, yLow);
          ctx.closePath();
          ctx.fill();
        }

        // schedule line, drawn left to right during the intro
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, x(0) + (xr - x(0)) * grow, h);
        ctx.clip();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2;
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(x(0), yLow);
        ctx.lineTo(xs, yLow);
        ctx.lineTo(xe, yHigh);
        ctx.lineTo(xr, yHigh);
        ctx.stroke();
        ctx.restore();

        // tokens moving up the part still unlocking
        if (grow >= 1 && share < 1) {
          ctx.fillStyle = accent;
          const n = 3;
          for (let k = 0; k < n; k++) {
            const phase = reduce ? (k + 0.5) / n : ((tick / 240 + k / n + i * 0.13) % 1);
            const u = share + (1 - share) * phase;
            ctx.beginPath();
            ctx.arc(xs + (xe - xs) * u, yLow - (yLow - yHigh) * u, 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // where this grant stands now
        if (grow >= 1 && nowAt >= lane.start) {
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.arc(xn, yn, 3.6, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    };

    const loop = () => {
      frame += 1;
      draw(frame);
      if (!reduce && !document.hidden) raf = requestAnimationFrame(loop);
    };
    const onVisible = () => {
      if (!document.hidden && !reduce) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(loop);
      }
    };
    const ro = new ResizeObserver(() => {
      resize();
      draw(reduce ? 1e6 : frame);
    });
    ro.observe(canvas);
    redrawRef.current = () => {
      if (reduce || document.hidden) draw(reduce ? 1e6 : frame);
    };
    resize();
    if (reduce) draw(1e6);
    else raf = requestAnimationFrame(loop);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVisible);
      redrawRef.current = null;
    };
  }, [schedules, now, today, date]);

  useEffect(() => {
    probeRef.current = props.probe ?? null;
    redrawRef.current?.();
  }, [props.probe]);

  return real ? (
    <canvas ref={ref} className="field" role="img" aria-label={label} />
  ) : (
    <canvas ref={ref} className="field" aria-hidden="true" />
  );
}
