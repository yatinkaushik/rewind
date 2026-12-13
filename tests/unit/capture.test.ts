// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { classifyPageCategory } from '@/capture/categorizer';
import { chunkDocumentText, estimateModelTokens } from '@/capture/chunker';
import { extractPageContent, MAX_EXTRACTED_CHARS } from '@/capture/extractor';
import { computeContentHash, computeDocumentId } from '@/capture/hash';

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('Content Extraction & Classification', () => {
  it('extracts article content cleanly and strips scripts, nav, ads, and form values', () => {
    const doc = parseHtml(`
      <!doctype html>
      <html lang="en">
        <head>
          <title>Kubernetes Networking Deep Dive</title>
          <meta name="description" content="Understanding CNI plugins and Pod-to-Pod routing." />
          <link rel="canonical" href="https://kubernetes.io/docs/networking" />
        </head>
        <body>
          <nav><a href="/">Home</a><a href="/about">About</a></nav>
          <div class="cookie-banner">Accept cookies</div>
          <script>window.__SECRET = "do-not-capture";</script>
          <main>
            <article>
              <h1>Kubernetes Networking Deep Dive</h1>
              <p>Kubernetes assigns a unique IP address to each Pod using a CNI plugin such as Calico or Cilium. Every container inside a Pod shares the same network namespace and communicates over localhost.</p>
              <p>ClusterIP Services provide stable virtual IPs backed by kube-proxy iptables or eBPF datapaths, enabling reliable East-West traffic across worker nodes.</p>
            </article>
            <form><input type="text" value="private-user-draft-note" /></form>
          </main>
          <footer>Copyright 2026</footer>
        </body>
      </html>
    `);

    const payload = extractPageContent(
      doc,
      'https://kubernetes.io/docs/concepts/cluster-administration/networking/',
    );

    expect(payload.title).toBe('Kubernetes Networking Deep Dive');
    expect(payload.description).toContain('CNI plugins');
    expect(payload.language).toBe('en');
    expect(payload.categoryHint).toBe('documentation');
    expect(payload.hasPasswordField).toBe(false);
    expect(payload.text).toContain('Calico or Cilium');
    expect(payload.text).not.toContain('do-not-capture');
    expect(payload.text).not.toContain('private-user-draft-note');
    expect(payload.text).not.toContain('Accept cookies');
  });

  it('refuses extraction body when password field is present', () => {
    const doc = parseHtml(`
      <html>
        <head><title>Account Login</title></head>
        <body>
          <p>Enter your credentials to view your account balance.</p>
          <form>
            <input type="email" name="email" value="alice@example.com" />
            <input type="password" name="password" value="hunter2" />
          </form>
        </body>
      </html>
    `);

    const payload = extractPageContent(doc, 'https://example.com/portal');
    expect(payload.hasPasswordField).toBe(true);
    expect(payload.text).toBe('');
  });

  it('extracts structured product/job pages using fallback and JSON-LD', () => {
    const doc = parseHtml(`
      <html>
        <head>
          <title>Black Denim Jacket — Menswear</title>
          <script type="application/ld+json">
            {"@type":"Product","name":"Black Denim Jacket","description":"Slim fit black cotton jacket","offers":{"price":"1799","priceCurrency":"INR"}}
          </script>
        </head>
        <body>
          <main>
            <h1>Black Denim Jacket</h1>
            <p>Price: 1799 rupees (under 2000 rupees). Available in M, L, XL sizes.</p>
            <button>Add to Cart</button>
          </main>
        </body>
      </html>
    `);

    const payload = extractPageContent(doc, 'https://shop.example.com/products/black-jacket');
    expect(payload.categoryHint).toBe('product');
    expect(payload.text).toContain('1799');
    expect(payload.text).toContain('Black Denim Jacket');
  });

  it('truncates oversized documents with explicit metadata', () => {
    const huge = 'Docker storage overlay2 volume bind mount guide. '.repeat(2500);
    const doc = parseHtml(`<html><head><title>Huge Doc</title></head><body><main><p>${huge}</p></main></body></html>`);
    const payload = extractPageContent(doc, 'https://docs.example.com/huge');
    expect(payload.isTruncated).toBe(true);
    expect(payload.originalCharCount).toBeGreaterThan(MAX_EXTRACTED_CHARS);
    expect(payload.text.length).toBeLessThanOrEqual(MAX_EXTRACTED_CHARS);
  });

  it('classifies categories accurately', () => {
    expect(
      classifyPageCategory({
        url: 'https://internshala.com/internship/detail/backend',
        domain: 'internshala.com',
        title: 'Backend Engineering Internship — 50000 rupee stipend',
        text: 'Apply now for 6 months remote internship with 50000 stipend.',
      }),
    ).toBe('job');

    expect(
      classifyPageCategory({
        url: 'https://stackoverflow.com/questions/1234/python-asyncio',
        domain: 'stackoverflow.com',
        title: 'Python asyncio gather exception handling',
        text: 'Accepted answer with 42 upvotes.',
      }),
    ).toBe('forum');
  });
});

describe('Hashing & Token-Aware Chunking', () => {
  it('produces deterministic document IDs and content hashes', async () => {
    const id1 = await computeDocumentId('https://example.com/a');
    const id2 = await computeDocumentId('https://example.com/a');
    const id3 = await computeDocumentId('https://example.com/b');
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);

    const h1 = await computeContentHash('Title', 'Hello   world');
    const h2 = await computeContentHash('Title', 'Hello world');
    expect(h1).toBe(h2);
  });

  it('splits long text into bounded overlapping chunks without duplicates', () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => {
      return `Section ${i + 1}: Kubernetes networking uses pod CIDR ranges, CNI plugins, iptables rules, and CoreDNS service discovery to route traffic reliably across nodes in production clusters.`;
    }).join('\n\n');

    const chunks = chunkDocumentText('Kubernetes Guide', paragraphs, {
      targetTokens: 256,
      overlapTokens: 32,
    });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(290);
      expect(estimateModelTokens(chunk.text)).toBe(chunk.tokenCount);
    }
    const uniqueTexts = new Set(chunks.map((c) => c.text));
    expect(uniqueTexts.size).toBe(chunks.length);
  });
});
