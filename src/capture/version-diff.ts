export interface TextVersionDiff {
  added: string[];
  removed: string[];
  unchangedCount: number;
}

function splitMeaningfulUnits(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
}

/**
 * Computes a concise, bounded line/sentence diff between an older snapshot
 * and a newer webpage capture without external diff dependencies.
 */
export function computeTextDiff(previousText: string, nextText: string, maxLines = 25): TextVersionDiff {
  const prevUnits = splitMeaningfulUnits(previousText);
  const nextUnits = splitMeaningfulUnits(nextText);

  const prevSet = new Set(prevUnits);
  const nextSet = new Set(nextUnits);

  const added: string[] = [];
  const removed: string[] = [];
  let unchangedCount = 0;

  for (const unit of nextUnits) {
    if (prevSet.has(unit)) {
      unchangedCount++;
    } else if (added.length < maxLines) {
      added.push(unit);
    }
  }

  for (const unit of prevUnits) {
    if (!nextSet.has(unit) && removed.length < maxLines) {
      removed.push(unit);
    }
  }

  return { added, removed, unchangedCount };
}
