// One grant's schedule as a ramp: flat while locked, rising linearly from
// start to end, flat once vested. The part already unlocked is filled.

import type { Schedule } from "../chain";

const W = 160;
const H = 56;
const PAD = 4;

export function rampPoints(pad = PAD, w = W, h = H) {
  // locked → start (25 %), unlocking → end (80 %), vested → right edge
  const x0 = pad;
  const xs = pad + (w - 2 * pad) * 0.25;
  const xe = pad + (w - 2 * pad) * 0.8;
  const x1 = w - pad;
  const yLow = h - pad;
  const yHigh = pad + 6;
  return { x0, xs, xe, x1, yLow, yHigh };
}

export function Ramp({ schedule, label }: { schedule: Schedule | null; label: string }) {
  const { x0, xs, xe, x1, yLow, yHigh } = rampPoints();
  const v = schedule?.vested ?? 0;
  const xNow = xs + (xe - xs) * v;
  const yNow = yLow - (yLow - yHigh) * v;
  const line = `M${x0} ${yLow}H${xs}L${xe} ${yHigh}H${x1}`;
  const filled = `M${xs} ${yLow}L${xNow} ${yNow}V${yLow}Z`;
  return (
    <svg className="ramp" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <line className="ramp-base" x1={x0} y1={yLow + 0.5} x2={x1} y2={yLow + 0.5} />
      {schedule && v > 0 && <path className="ramp-fill" d={filled} />}
      <path className={schedule ? "ramp-line" : "ramp-line ramp-line--empty"} d={line} />
      {schedule && (
        <g className="ramp-now">
          <line x1={xNow} y1={PAD} x2={xNow} y2={yLow} />
          <circle cx={xNow} cy={yNow} r="3.5" />
        </g>
      )}
    </svg>
  );
}
