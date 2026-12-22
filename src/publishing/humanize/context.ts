import type { HumanizeScheduler } from '../humanize-scheduler.js';
import type { HumanizeSchedulerDeps, HumanizeTickResult } from './contracts.js';

export class SchedulerContext {
  readonly clock: () => Date;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly random: () => number;
  running = false;
  lastTick: HumanizeTickResult | null = null;

  constructor(readonly api: HumanizeScheduler,
    readonly deps: HumanizeSchedulerDeps) {
    this.clock = deps.clock;
    this.env = deps.env ?? process.env;
    this.random = deps.random ?? Math.random;
  }
}
