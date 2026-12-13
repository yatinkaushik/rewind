import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { reconstructBrowsingSessions } from '@/search/sessions';

describe('Browsing Session Reconstruction', () => {
  it('groups nearby visits into labeled sessions, splits across gaps, and honors deletions', async () => {
    const db = new RewindDatabase(`rewind-sessions-test-${crypto.randomUUID()}`);
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();

    const base = new Date('2026-12-13T14:00:00').getTime();

    // Session 1: Python backend research (~10 mins apart)
    const p1 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://docs.python.org/3/library/asyncio.html',
      domain: 'docs.python.org',
      title: 'Python Asyncio Coroutines Guide',
      description: 'Python async backend docs',
      text: 'Coroutines and event loop tasks in Python backend services.',
      originalCharCount: 60,
      isTruncated: false,
      visitedAt: base,
    });
    const p2 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://fastapi.tiangolo.com/async/',
      domain: 'fastapi.tiangolo.com',
      title: 'Python Async Backend Patterns',
      description: 'Async backend patterns in Python',
      text: 'Using async endpoints and dependency injection for Python APIs.',
      originalCharCount: 63,
      isTruncated: false,
      visitedAt: base + 12 * 60_000,
    });

    // Session 2: Travel session 3 hours later (> 35 min gap -> distinct session)
    const p3 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://travel.example.com/kyoto-trains',
      domain: 'travel.example.com',
      title: 'Kyoto Shinkansen Rail Itinerary',
      description: 'Kyoto trains',
      text: 'Shinkansen rail schedule and Kyoto temple routes.',
      originalCharCount: 48,
      isTruncated: false,
      visitedAt: base + 180 * 60_000,
    });

    const sessions = await reconstructBrowsingSessions(db, { now: base + 200 * 60_000 });
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.pageCount).toBe(1);
    expect(sessions[0]!.label).toContain('Kyoto');
    expect(sessions[1]!.pageCount).toBe(2);
    expect(sessions[1]!.label).toContain('afternoon');
    expect(sessions[1]!.label).toContain('Python');

    const searchFiltered = await reconstructBrowsingSessions(db, {
      query: 'asyncio',
      now: base + 200 * 60_000,
    });
    expect(searchFiltered).toHaveLength(1);
    expect(searchFiltered[0]!.id).toBe(sessions[1]!.id);

    // Deleting p3 must automatically remove its session without leaving dangling records
    await repo.deleteDocumentCascade(p3.documentId);
    const afterDelete = await reconstructBrowsingSessions(db, { now: base + 200 * 60_000 });
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0]!.pages.some((pg) => pg.document.id === p1.documentId)).toBe(true);
    expect(afterDelete[0]!.pages.some((pg) => pg.document.id === p2.documentId)).toBe(true);

    await db.delete();
  });
});
