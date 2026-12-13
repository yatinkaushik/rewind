import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  boundConversationHistory,
  deduplicateRetrievedResults,
  resolveFollowUpQuery,
} from '@/ai/conversation-context';
import { synthesizeExtractiveAnswer } from '@/ai/extractive-qa';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import type { ChatMessageRecord, DocumentRecord, SearchResult } from '@/types/domain';
import { validateRuntimeRequest } from '@/types/messages';

function makeDoc(id: string, title: string, domain: string, text: string): DocumentRecord {
  const now = Date.now();
  return {
    id,
    url: `https://${domain}/${id}`,
    domain,
    title,
    description: text,
    text,
    category: 'job',
    contentHash: `h_${id}`,
    firstVisitedAt: now,
    lastVisitedAt: now,
    visitCount: 1,
    wordCount: text.split(/\s+/).length,
    charCount: text.length,
    originalCharCount: text.length,
    isTruncated: false,
    source: 'captured',
    indexingStatus: 'fully_indexed',
    chunkCount: 1,
    embeddedChunkCount: 1,
    updatedAt: now,
  };
}

describe('Advanced Conversational Memory & Follow-Up Resolution', () => {
  it('resolves ordinal, "other company", and "that article" follow-up references cleanly', () => {
    const prior: ChatMessageRecord[] = [
      {
        id: 'm1',
        conversationId: 'c1',
        role: 'user',
        content: 'What backend internships did I check?',
        mode: 'local_extractive',
        citations: [],
        createdAt: 1000,
      },
      {
        id: 'm2',
        conversationId: 'c1',
        role: 'assistant',
        content: 'Found two internships.',
        mode: 'local_extractive',
        citations: [
          {
            documentId: 'doc_acme',
            url: 'https://acme.example.com/intern',
            title: 'Acme Backend Internship',
            domain: 'acme.example.com',
            snippet: 'Stipend is 50000 INR.',
            visitedAt: 1000,
          },
          {
            documentId: 'doc_nimbus',
            url: 'https://nimbus.example.io/roles',
            title: 'Nimbus Systems Internship',
            domain: 'nimbus.example.io',
            snippet: 'Remote internship offering 45000 INR.',
            visitedAt: 900,
          },
        ],
        createdAt: 1001,
      },
    ];

    const secondOne = resolveFollowUpQuery('Tell me the stipend in the second one', prior);
    expect(secondOne.isFollowUp).toBe(true);
    expect(secondOne.preferredDocumentIds).toEqual(['doc_nimbus']);
    expect(secondOne.resolvedReferenceLabel).toBe('Nimbus Systems Internship');

    const otherCompany = resolveFollowUpQuery('what about the other company?', prior);
    expect(otherCompany.isFollowUp).toBe(true);
    expect(otherCompany.preferredDocumentIds).toContain('doc_nimbus');

    const thatArticle = resolveFollowUpQuery('summarize that article', prior);
    expect(thatArticle.preferredDocumentIds).toEqual(['doc_acme']);

    const many = Array.from({ length: 14 }, (_, i) => ({ ...prior[0]!, id: `m_${i}` }));
    expect(boundConversationHistory(many, 8)).toHaveLength(8);
  });

  it('deduplicates repeated sources, renames conversations, and redacts deleted citations', async () => {
    const docA = makeDoc(
      'docA',
      'Kubernetes Cilium Networking',
      'kubernetes.io',
      'Cilium eBPF replaces iptables kube-proxy routing. Pod CIDR routes operate across worker nodes cleanly.',
    );
    const dupA = makeDoc('docA', 'Kubernetes Cilium Networking', 'kubernetes.io', docA.text);

    const searchRes: SearchResult[] = [
      {
        document: docA,
        score: 0.9,
        keywordScore: 4,
        semanticScore: 0.85,
        snippet: 'Cilium eBPF replaces iptables.',
        matchedTerms: ['cilium'],
        matchSource: 'hybrid',
      },
      {
        document: dupA,
        score: 0.88,
        keywordScore: 3,
        semanticScore: 0.8,
        snippet: 'Cilium eBPF replaces iptables.',
        matchedTerms: ['cilium'],
        matchSource: 'hybrid',
      },
    ];
    expect(deduplicateRetrievedResults(searchRes)).toHaveLength(1);

    const out = synthesizeExtractiveAnswer({
      question: 'tell me more about that article',
      retrievedResults: searchRes,
      preferredDocumentIds: ['docA'],
      resolvedReferenceLabel: 'Kubernetes Cilium Networking',
    });
    expect(out.insufficientEvidence).toBe(false);
    expect(out.citations).toHaveLength(1);
    expect(out.answer).toContain('Following up on **Kubernetes Cilium Networking**');

    const db = new RewindDatabase(`rewind-conv-test-${crypto.randomUUID()}`);
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();

    const up = await repo.upsertCapturedPage({
      normalizedUrl: 'https://kubernetes.io/docs/cilium',
      domain: 'kubernetes.io',
      title: 'Kubernetes Cilium Networking',
      description: 'Cilium eBPF guide',
      text: docA.text,
      originalCharCount: docA.text.length,
      isTruncated: false,
    });
    await repo.saveConversationTurn(
      'conv1',
      'Original Title',
      {
        id: 'u1',
        conversationId: 'conv1',
        role: 'user',
        content: 'Tell me about Cilium',
        mode: 'local_extractive',
        citations: [],
        createdAt: 100,
      },
      {
        id: 'a1',
        conversationId: 'conv1',
        role: 'assistant',
        content: `- **Kubernetes Cilium Networking** (kubernetes.io) [1]: Cilium eBPF replaces iptables.`,
        mode: 'local_extractive',
        citations: [
          {
            documentId: up.documentId,
            url: 'https://kubernetes.io/docs/cilium',
            title: 'Kubernetes Cilium Networking',
            domain: 'kubernetes.io',
            snippet: 'Cilium eBPF replaces iptables.',
            visitedAt: 100,
          },
        ],
        createdAt: 101,
      },
    );

    const renamed = await repo.renameConversation('conv1', 'Cilium Deep Dive');
    expect(renamed?.title).toBe('Cilium Deep Dive');
    expect(
      validateRuntimeRequest({ type: 'RENAME_CONVERSATION', conversationId: 'conv1', title: '' }),
    ).toBeNull();

    // Deleting the document must scrub both citations and answer text
    await repo.deleteDocumentCascade(up.documentId);
    const msgs = await repo.getConversationMessages('conv1');
    const aMsg = msgs.find((m) => m.id === 'a1')!;
    expect(aMsg.citations).toHaveLength(0);
    expect(aMsg.content).not.toContain('Cilium');
    expect(aMsg.content).toContain('redacted');

    await db.delete();
  });
});
