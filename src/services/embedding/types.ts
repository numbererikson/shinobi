export interface EmbeddingProvider {
  /** Provider family, e.g. 'openai', 'local'. */
  readonly name: string;
  readonly dimensions: number;
  readonly model: string;
  /**
   * What a stored vector was made with: `<name>:<model>`. Vectors from
   * different models are not comparable, so search and backfill key on this.
   */
  readonly id: string;
  /**
   * Default minimum cosine scores for this model. Models spread their scores
   * differently (a related pair can score 0.45 on one and 0.85 on another),
   * so the cut-off belongs to the model, not to the tool.
   */
  readonly scores?: { match: number; recall: number };
  embed(text: string): Promise<Float32Array>;
}

export type EmbeddingProviderKind = 'local' | 'openai' | 'voyage' | 'ollama' | 'auto' | 'none';

export type ConcreteProviderKind = Exclude<EmbeddingProviderKind, 'auto' | 'none'>;

/** Cut-offs for providers that do not set their own (tuned on OpenAI / Voyage / nomic). */
export const DEFAULT_SCORES = { match: 0.55, recall: 0.45 } as const;

export const scoresOf = (provider: EmbeddingProvider): { match: number; recall: number } => provider.scores ?? DEFAULT_SCORES;
