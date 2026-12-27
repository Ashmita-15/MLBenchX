import type { Explanation } from "../api";

export type Contribution = { key: string; value: number; features: { feature: string; value: number }[] };

/**
 * Feature importances added up by the source column each came from.
 *
 * One-hot encoding spreads a column over several features, so the column itself is
 * nowhere on an ungrouped chart. A feature with no recorded source keeps its own name:
 * inventing a parent for it would be worse. Values are added with their sign, because a
 * negative permutation importance means shuffling the feature did not hurt the score.
 */
export function groupBySource(
  features: NonNullable<Explanation["features"]>,
  sources: Record<string, string | null> | undefined,
): Contribution[] {
  const columns = new Map<string, Contribution["features"]>();
  for (const entry of features) {
    const column = sources?.[entry.feature] ?? entry.feature;
    columns.set(column, [...(columns.get(column) ?? []), entry]);
  }
  return [...columns.entries()]
    .map(([key, group]) => ({
      key,
      value: group.reduce((sum, one) => sum + one.value, 0),
      features: [...group].sort((a, b) => b.value - a.value),
    }))
    .sort((a, b) => b.value - a.value);
}
