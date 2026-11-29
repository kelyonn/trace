export type Scale = "small" | "medium" | "large" | "xl";

export const SCALES: Scale[] = ["small", "medium", "large", "xl"];

export type GenStep = { label: string; weight: number; sql: string };

export type DatasetDef = {
  key: string;
  name: string;
  domain: string;
  description: string;
  /** The table the model should treat as the main fact. */
  factHint: string;
  /** What the scale number counts, e.g. "sales lines". */
  unit: string;
  scales: Record<Scale, number>;
  steps(n: number): GenStep[];
};
