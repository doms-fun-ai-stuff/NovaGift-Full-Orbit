import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ONE_HOUR_MS = 3_600_000;

describe('clock', () => {
  const saved = { ...process.env };
  let clockFile: string;

  beforeEach(() => {
    clockFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ng-clock-')), 'offset');
    fs.writeFileSync(clockFile, String(ONE_HOUR_MS));
    process.env.NOVAGIFT_TEST_CLOCK = '1';
    process.env.NOVAGIFT_CLOCK_FILE = clockFile;
    // The module caches its last read, so each case loads a fresh copy.
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...saved };
    fs.rmSync(path.dirname(clockFile), { recursive: true, force: true });
  });

  it('shifts business time in a named development or test environment', async () => {
    process.env.NODE_ENV = 'test';
    const { clockOffsetMs, now } = await import('../clock.js');
    expect(clockOffsetMs()).toBe(ONE_HOUR_MS);
    expect(now().getTime() - Date.now()).toBeGreaterThan(ONE_HOUR_MS - 1000);
  });

  it('ignores the offset in production', async () => {
    process.env.NODE_ENV = 'production';
    const { clockOffsetMs } = await import('../clock.js');
    expect(clockOffsetMs()).toBe(0);
  });

  it('ignores the offset when NODE_ENV was never set', async () => {
    delete process.env.NODE_ENV;
    const { clockOffsetMs } = await import('../clock.js');
    expect(clockOffsetMs()).toBe(0);
  });

  it('ignores the offset unless the test clock is switched on', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.NOVAGIFT_TEST_CLOCK;
    const { clockOffsetMs } = await import('../clock.js');
    expect(clockOffsetMs()).toBe(0);
  });

  it('treats a missing or unreadable file as no offset', async () => {
    process.env.NODE_ENV = 'test';
    fs.rmSync(clockFile);
    const { clockOffsetMs } = await import('../clock.js');
    expect(clockOffsetMs()).toBe(0);
  });
});
