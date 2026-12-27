import type { RuleCode } from '../../shared/domain';
import type { Db } from '../db/client';
import type { EventBus } from './events';

/** What every service needs. Passed in, so tests can use their own database and clock. */
export interface Ctx {
  db: Db;
  bus: EventBus;
  now(): Date;
  pace: Pace;
}

/** How fast the order simulator runs. */
export interface Pace {
  /** PLACED → ACCEPTED. */
  acceptMs: number;
  /** ACCEPTED → PREPARING. Orders can be cancelled until then. */
  startCookingMs: number;
  /** Length of one minute of preparation or travel. */
  msPerMinute: number;
}

/** A normal order takes about three minutes, so a demo can watch it arrive. */
export const DEMO_PACE: Pace = { acceptMs: 10_000, startCookingMs: 80_000, msPerMinute: 2_000 };

/** A request the rules do not allow. The message is written to be shown to the user. */
export class RuleError extends Error {
  constructor(
    readonly code: RuleCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'RuleError';
  }
}
