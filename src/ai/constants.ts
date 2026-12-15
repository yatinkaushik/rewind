export const DEFAULT_EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const MULTILINGUAL_EMBEDDING_MODEL = 'Xenova/multilingual-e5-small';
export const EMBEDDING_DIMENSIONS = 384;

export interface EmbeddingModelSpec {
  id: string;
  label: string;
  description: string;
  approxDownloadMb: number;
  dimensions: number;
  maxTokens: number;
  license: string;
  languages: string;
  queryPrefix: string;
  passagePrefix: string;
  minSemanticScore: number;
}

export const EMBEDDING_MODEL_REGISTRY: Record<string, EmbeddingModelSpec> = {
  'Xenova/all-MiniLM-L6-v2': {
    id: 'Xenova/all-MiniLM-L6-v2',
    label: 'MiniLM-L6-v2 (English Default · ~22 MB)',
    description: 'Fastest lightweight English semantic search model (~22 MB quantized ONNX).',
    approxDownloadMb: 22,
    dimensions: 384,
    maxTokens: 512,
    license: 'Apache-2.0',
    languages: 'English',
    queryPrefix: '',
    passagePrefix: '',
    minSemanticScore: 0.25,
  },
  'Xenova/multilingual-e5-small': {
    id: 'Xenova/multilingual-e5-small',
    label: 'Multilingual E5-Small (100+ Languages · ~113 MB)',
    description:
      'Supports Hindi, Hinglish, cross-lingual, and 100+ languages (~113 MB quantized ONNX download).',
    approxDownloadMb: 113,
    dimensions: 384,
    maxTokens: 512,
    license: 'MIT',
    languages: '100+ languages (English, Hindi, Hinglish, etc.)',
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
    minSemanticScore: 0.81,
  },
};

export function getEmbeddingModelSpec(modelId: string): EmbeddingModelSpec {
  return (
    EMBEDDING_MODEL_REGISTRY[modelId] ?? {
      id: modelId,
      label: modelId,
      description: 'Custom ONNX feature-extraction model',
      approxDownloadMb: 50,
      dimensions: EMBEDDING_DIMENSIONS,
      maxTokens: 256,
      license: 'Unknown',
      languages: 'Unknown',
      queryPrefix: '',
      passagePrefix: '',
      minSemanticScore: 0.25,
    }
  );
}

export function formatTextForEmbedding(
  text: string,
  modelId: string,
  role: 'query' | 'passage',
): string {
  const spec = getEmbeddingModelSpec(modelId);
  const prefix = role === 'query' ? spec.queryPrefix : spec.passagePrefix;
  if (!prefix) return text;
  return text.startsWith(prefix) ? text : `${prefix}${text}`;
}
