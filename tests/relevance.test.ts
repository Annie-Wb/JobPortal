import { describe, expect, it } from 'vitest';
import { classify } from '../src/lib/relevance';

function verdict(overrides: Partial<Parameters<typeof classify>[0]> = {}) {
  return classify({
    title: 'Embedded Software Intern',
    description: 'C and Rust on Linux',
    keywords: ['embedded', 'c', 'rust'],
    locationKey: 'lund',
    employmentType: 'internship',
    workMode: 'onsite',
    ...overrides,
  });
}

describe('relevance classifier', () => {
  it('keeps a student embedded role in Lund', () => {
    const result = verdict();
    expect(result.isRelevant).toBe(true);
    expect(result.score).toBe(38);
    expect(result.reasons).toEqual(
      expect.arrayContaining(['type:internship (+12)', 'title:embedded (+8)', 'location:lund (+10)']),
    );
  });

  it('filters a student HR role in Lund', () => {
    const result = verdict({
      title: 'HR Intern',
      description: 'Recruitment support',
      keywords: [],
    });
    expect(result.isRelevant).toBe(false);
    expect(result.score).toBeLessThan(0);
  });

  it('filters senior roles despite the location', () => {
    const result = verdict({
      title: 'Senior Software Engineer - Edge Video Analytics',
      employmentType: 'full_time',
      keywords: ['software'],
    });
    expect(result.isRelevant).toBe(false);
    expect(result.score).toBe(-12);
  });

  it('keeps a thesis on AI in Lund', () => {
    const result = verdict({
      title: "Master's Thesis: On-Device LLM Policy Selection",
      description: 'Machine learning and Python',
      keywords: ['ml', 'ai', 'python'],
      employmentType: 'thesis',
    });
    expect(result.isRelevant).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(20);
  });

  it('keeps a full-time software role but does not make it a student type', () => {
    const result = verdict({
      title: 'Software Engineer',
      employmentType: 'full_time',
      keywords: ['software'],
    });
    expect(result.isRelevant).toBe(true);
    expect(result.employmentType).toBe('full_time');
  });

  it('filters non-CS engineering and project management', () => {
    expect(
      verdict({
        title: 'Mechanical Design Engineer',
        employmentType: 'full_time',
        keywords: [],
      }).isRelevant,
    ).toBe(false);
    expect(
      verdict({
        title: 'Project Manager Electronic Platforms',
        employmentType: 'full_time',
        keywords: [],
      }).isRelevant,
    ).toBe(false);
  });

  it('does not require a location for a strong technical thesis', () => {
    const result = verdict({
      title: 'Thesis: FPGA Verification',
      locationKey: null,
      employmentType: 'thesis',
      keywords: ['fpga'],
    });
    expect(result.isRelevant).toBe(true);
  });
});
