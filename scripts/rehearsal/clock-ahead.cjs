// Runs a Node program as if it were some days later, to find tests and code that a date will break:
//   CLOCK_AHEAD_DAYS=30 NODE_OPTIONS="--require $PWD/scripts/rehearsal/clock-ahead.cjs" npm test
// Node loads it in every process and worker that inherits those two variables. It shifts what Date says is now, and nothing
// else: timers, file times, the database and a browser keep the real time. The machine's clock is not touched.
'use strict';

const days = Number(process.env.CLOCK_AHEAD_DAYS);
if (!Number.isFinite(days)) throw new Error('clock-ahead.cjs needs CLOCK_AHEAD_DAYS, a number of days');
const RealDate = Date;
const realNow = RealDate.now;
const now = () => realNow() + Math.round(days * 86_400_000);
RealDate.now = now;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget),
  apply: () => new RealDate(now()).toString(),
});
RealDate.prototype.constructor = globalThis.Date;
