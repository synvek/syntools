import { describe, expect, it } from 'vitest';
import {
  createFidelityReport,
  fidelityScore,
  hasFidelityIssues,
  isFidelityMuted,
  mergeFidelityIssues,
  muteFidelity,
  summarizeFidelity,
  type FidelityIssue,
} from './fidelity';

/** Shared fidelity report: merging, summary and the "don't show again" preference */

const issue = (patch: Partial<FidelityIssue> = {}): FidelityIssue => ({
  code: 'slide.placeholders',
  severity: 'loss',
  count: 1,
  messageKey: 'tools.slide.downgraded',
  ...patch,
});

describe('mergeFidelityIssues', () => {
  it('sums issues that share code and severity', () => {
    const merged = mergeFidelityIssues([issue({ count: 2 }), issue({ count: 3 })]);
    expect(merged).toHaveLength(1);
    expect(merged[0].count).toBe(5);
  });

  it('keeps different codes / severities apart', () => {
    const merged = mergeFidelityIssues([
      issue({ count: 1 }),
      issue({ code: 'slide.notes', count: 1 }),
      issue({ code: 'slide.placeholders', severity: 'warning', count: 1 }),
    ]);
    expect(merged).toHaveLength(3);
  });

  it('drops zero-count issues', () => {
    expect(mergeFidelityIssues([issue({ count: 0 })])).toEqual([]);
  });

  it('merges details without duplicating them', () => {
    const merged = mergeFidelityIssues([
      issue({ detail: 'SmartArt' }),
      issue({ detail: 'OLE' }),
      issue({ detail: 'SmartArt' }),
    ]);
    expect(merged[0].detail).toBe('SmartArt, OLE');
  });

  it('orders loss → warning → info', () => {
    const merged = mergeFidelityIssues([
      issue({ code: 'a', severity: 'info' }),
      issue({ code: 'b', severity: 'loss' }),
      issue({ code: 'c', severity: 'warning' }),
    ]);
    expect(merged.map((item) => item.severity)).toEqual(['loss', 'warning', 'info']);
  });
});

describe('summarizeFidelity / hasFidelityIssues', () => {
  it('counts issues per severity', () => {
    const report = createFidelityReport('slide', 'import', [
      issue({ code: 'a', severity: 'loss', count: 2 }),
      issue({ code: 'b', severity: 'warning', count: 3 }),
      issue({ code: 'c', severity: 'info', count: 1 }),
    ]);
    expect(summarizeFidelity(report)).toEqual({ loss: 2, warning: 3, info: 1, total: 6 });
  });

  it('treats an empty report as nothing to show', () => {
    expect(hasFidelityIssues(null)).toBe(false);
    expect(hasFidelityIssues(createFidelityReport('sheet', 'export', []))).toBe(false);
  });

  it('shows a report as soon as one issue survives', () => {
    expect(hasFidelityIssues(createFidelityReport('rte', 'export', [issue()]))).toBe(true);
  });
});

describe('fidelityScore', () => {
  it('is 100 when nothing degraded', () => {
    expect(fidelityScore(null)).toBe(100);
    expect(fidelityScore(createFidelityReport('slide', 'import', []))).toBe(100);
  });

  it('weights severity: a lost object costs more than an info notice', () => {
    const loss = createFidelityReport('slide', 'import', [issue({ severity: 'loss', count: 1 })]);
    const warning = createFidelityReport('slide', 'import', [
      issue({ severity: 'warning', count: 1 }),
    ]);
    const info = createFidelityReport('slide', 'import', [issue({ severity: 'info', count: 1 })]);

    expect(fidelityScore(loss)).toBeLessThan(fidelityScore(warning));
    expect(fidelityScore(warning)).toBeLessThan(fidelityScore(info));
    expect(fidelityScore(info)).toBeLessThan(100);
  });

  it('counts every affected item, not just the issue rows', () => {
    const one = createFidelityReport('slide', 'import', [issue({ count: 1 })]);
    const ten = createFidelityReport('slide', 'import', [issue({ count: 10 })]);
    expect(fidelityScore(ten)).toBeLessThan(fidelityScore(one));
  });

  it('never goes below 0', () => {
    expect(fidelityScore(createFidelityReport('slide', 'import', [issue({ count: 99 })]))).toBe(0);
  });

  it('is derived only from the report (stable across calls)', () => {
    const report = createFidelityReport('slide', 'export', [
      issue({ code: 'a', severity: 'warning', count: 2 }),
    ]);
    expect(fidelityScore(report)).toBe(fidelityScore(report));
  });
});

describe('mute preference', () => {
  it('persists and reads back the preference', () => {
    localStorage.removeItem('syntools.fidelity.muted');
    expect(isFidelityMuted()).toBe(false);
    muteFidelity();
    expect(isFidelityMuted()).toBe(true);
    localStorage.removeItem('syntools.fidelity.muted');
  });
});
