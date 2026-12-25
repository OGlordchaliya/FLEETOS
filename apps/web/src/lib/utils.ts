export type ClassValue = string | number | boolean | null | undefined | ClassValue[];

function flattenClasses(inputs: ClassValue[], out: string[]): void {
  for (const item of inputs) {
    if (!item && item !== 0) continue;
    if (Array.isArray(item)) {
      flattenClasses(item, out);
    } else if (typeof item === 'string' || typeof item === 'number') {
      const trimmed = String(item).trim();
      if (trimmed) out.push(trimmed);
    }
  }
}

/**
 * Joins conditional class names cleanly without requiring extra runtime packages.
 */
export function cn(...inputs: ClassValue[]): string {
  const out: string[] = [];
  flattenClasses(inputs, out);
  return out.join(' ');
}
