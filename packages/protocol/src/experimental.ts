/*
 * Experimental features: things still being tried out, which the owner turns
 * on one at a time in Workspace settings → Experimental. Each is off until
 * turned on, and a later version may change or remove it.
 */

/** Every experimental feature, in the order Workspace settings shows them. */
export const EXPERIMENTAL_FEATURES = [
  /**
   * The database waits for the disk less often: SQLite's synchronous NORMAL
   * under its write-ahead log, in place of FULL. Changes save faster, above
   * all many at once. A power cut or a crash of the computer itself (not of
   * the app) can lose the most recent changes, but never damages the file.
   */
  "fasterWrites",
] as const;

export type ExperimentalFeature = (typeof EXPERIMENTAL_FEATURES)[number];

/** Which experimental features are on. */
export type ExperimentalSettings = Record<ExperimentalFeature, boolean>;

/** Every experimental feature off, as a workspace starts. */
export const NO_EXPERIMENTS: ExperimentalSettings = { fasterWrites: false };

/** Each feature's name in a sentence, as Recent changes says it. */
export const EXPERIMENTAL_FEATURE_NAMES: Record<ExperimentalFeature, string> = {
  fasterWrites: "faster database writes",
};

export const isExperimentalFeature = (value: unknown): value is ExperimentalFeature =>
  (EXPERIMENTAL_FEATURES as readonly unknown[]).includes(value);
