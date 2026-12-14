/**
 * Injectable clock. Production uses the system clock; tests use a controllable clock so that
 * expiry, overdue and reminder logic can be tested by advancing time (test scenario 5).
 */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export class TestClock implements Clock {
  constructor(private current: Date = new Date("2026-12-14T09:00:00Z")) {}
  now(): Date {
    return new Date(this.current);
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
  set(date: Date): void {
    this.current = new Date(date);
  }
}

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
