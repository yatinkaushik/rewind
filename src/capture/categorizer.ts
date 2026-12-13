import type { PageCategory } from '@/types/domain';

export interface CategorizeInput {
  url: string;
  domain: string;
  title: string;
  description?: string;
  text: string;
  ogType?: string;
}

export function classifyPageCategory(input: CategorizeInput): PageCategory {
  const lowerUrl = input.url.toLowerCase();
  const lowerDomain = input.domain.toLowerCase();
  const lowerTitle = input.title.toLowerCase();
  const sampleText = `${lowerTitle} ${(input.description ?? '').toLowerCase()} ${input.text.slice(0, 1500).toLowerCase()}`;
  const ogType = (input.ogType ?? '').toLowerCase();

  // 1. Documentation
  if (
    lowerDomain.startsWith('docs.') ||
    lowerDomain.startsWith('developer.') ||
    lowerDomain.startsWith('devdocs.') ||
    lowerDomain === 'kubernetes.io' ||
    lowerDomain === 'react.dev' ||
    lowerDomain === 'typescriptlang.org' ||
    /\/(docs|documentation|reference|api|manual|guide|guides|tutorial|tutorials|handbook)(\/|$)/.test(lowerUrl) ||
    /\b(api reference|getting started|quickstart|installation guide|command reference)\b/.test(sampleText)
  ) {
    return 'documentation';
  }

  // 2. Job listings / internships
  if (
    /linkedin\.com\/jobs|indeed\.com|naukri\.com|wellfound\.com|angel\.co|lever\.co|greenhouse\.io|internshala\.com|workday\.com|ashbyhq\.com/.test(
      lowerDomain + lowerUrl,
    ) ||
    /\/(jobs|careers|internship|internships|openings|positions|hiring)(\/|$)/.test(lowerUrl) ||
    /\b(stipend|apply now|job description|qualifications|full-time|part-time|internship|salary range|responsibilities|ctc)\b/.test(
      sampleText,
    )
  ) {
    return 'job';
  }

  // 3. Product / e-commerce / rental listings
  if (
    ogType.includes('product') ||
    /amazon\.|flipkart\.com|myntra\.com|ajio\.com|ebay\.com|etsy\.com|shopify\.com|nobroker\.in|magicbricks\.com|99acres\.com|zillow\.com|apartments\.com/.test(
      lowerDomain,
    ) ||
    /\/(product|products|dp|p\/|item|shop|store|buy|listing|rent|rental)(\/|$)/.test(lowerUrl) ||
    (/\b(add to cart|buy now|in stock|mrp|rupees|₹|\$|per month|bhk|rent|jacket|price)\b/.test(sampleText) &&
      /\b(₹|rs\.?|rupees|\$|usd|eur|€|£)\s*\d+|\d+\s*(rupees|rs\.?|inr|usd)\b/.test(sampleText))
  ) {
    return 'product';
  }

  // 4. Forums / Q&A / code discussions
  if (
    /stackoverflow\.com|stackexchange\.com|reddit\.com|news\.ycombinator\.com|github\.com\/.*\/(issues|discussions|pull)|discourse\./.test(
      lowerDomain + lowerUrl,
    ) ||
    /\b(accepted answer|upvotes|asked \d+|comments|thread|reply)\b/.test(sampleText)
  ) {
    return 'forum';
  }

  // 5. Reference / wiki
  if (
    /wikipedia\.org|wikidata\.org|mdn|wiktionary\.org/.test(lowerDomain) ||
    /\/wiki\//.test(lowerUrl)
  ) {
    return 'reference';
  }

  // 6. Blogs
  if (
    lowerDomain.startsWith('blog.') ||
    /medium\.com|substack\.com|dev\.to|hashnode\.dev|wordpress\.com|ghost\.io/.test(lowerDomain) ||
    /\/(blog|blogs|posts|engineering|stories)(\/|$)/.test(lowerUrl)
  ) {
    return 'blog';
  }

  // 7. Articles / news
  if (
    ogType === 'article' ||
    /\/(article|articles|news|essay|research)(\/|$)/.test(lowerUrl) ||
    /\b(min read|published on|by [a-z]+ [a-z]+)\b/.test(sampleText)
  ) {
    return 'article';
  }

  return 'general';
}
