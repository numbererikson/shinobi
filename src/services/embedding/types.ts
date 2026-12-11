export interface EmbeddingScores {
  match: number;
  recall: number;
  warn: number;
}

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
   * so the cut-off belongs to the model, not to the tool. `warn` is for a
   * result nobody asked for, which has to be a closer match to be worth it.
   */
  readonly scores?: EmbeddingScores;
  embed(text: string): Promise<Float32Array>;
}

export type EmbeddingProviderKind = 'local' | 'openai' | 'voyage' | 'ollama' | 'auto' | 'none';

export type ConcreteProviderKind = Exclude<EmbeddingProviderKind, 'auto' | 'none'>;

/** Cut-offs for providers that do not set their own (match and recall tuned on OpenAI / Voyage / nomic; warn not measured). */
export const DEFAULT_SCORES: EmbeddingScores = { match: 0.55, recall: 0.45, warn: 0.65 };

export const scoresOf = (provider: EmbeddingProvider): EmbeddingScores => provider.scores ?? DEFAULT_SCORES;
