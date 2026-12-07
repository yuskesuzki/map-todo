import type { AreaRecord } from './types.ts';

export const DEFAULT_PROJECT_COLOR = '#22c55e';

export const PRESET_COLORS = [
  { label: '赤', value: '#ef4444' },
  { label: '橙', value: '#f97316' },
  { label: '黄', value: '#eab308' },
  { label: '緑', value: '#22c55e' },
  { label: '青', value: '#3b82f6' },
  { label: '藍', value: '#4f46e5' },
  { label: '紫', value: '#a855f7' },
] as const;

export function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function getContrastingTextColor(hexColor: string): '#ffffff' | '#0f172a' {
  if (!isValidHexColor(hexColor)) {
    return '#ffffff';
  }
  const r = parseInt(hexColor.slice(1, 3), 16);
  const g = parseInt(hexColor.slice(3, 5), 16);
  const b = parseInt(hexColor.slice(5, 7), 16);
  const brightness = 0.299 * r + 0.587 * g + 0.114 * b;
  return brightness > 175 ? '#0f172a' : '#ffffff';
}

/**
 * Returns fill intensity in [0, 1] for an area record:
 * - 0 when not started (no ToDos completed)
 * - 0.3 + (done / total) * 0.5 (30% to 80%) when ToDos are partially completed
 * - 1 when all ToDos are completed (or manually completed with no ToDos)
 */
export function getAreaFillIntensity(record?: AreaRecord): number {
  if (!record) {
    return 0;
  }
  if (record.todos.length === 0) {
    return record.isCompleted ? 1 : 0;
  }
  const doneCount = record.todos.filter((todo) => todo.completed).length;
  if (doneCount === 0) {
    return 0;
  }
  if (doneCount >= record.todos.length) {
    return 1;
  }
  return 0.3 + (doneCount / record.todos.length) * 0.5;
}

/**
 * Blends a `#rrggbb` color with white (`#ffffff`) according to `intensity` in [0, 1].
 */
export function blendHexWithWhite(hexColor: string, intensity: number): string {
  const clamped = Math.min(1, Math.max(0, intensity));
  if (clamped <= 0) {
    return '#ffffff';
  }
  if (!isValidHexColor(hexColor)) {
    return hexColor;
  }
  if (clamped >= 1) {
    return hexColor;
  }

  const r = parseInt(hexColor.slice(1, 3), 16);
  const g = parseInt(hexColor.slice(3, 5), 16);
  const b = parseInt(hexColor.slice(5, 7), 16);

  const mix = (channel: number) =>
    Math.round(255 * (1 - clamped) + channel * clamped)
      .toString(16)
      .padStart(2, '0');

  return `#${mix(r)}${mix(g)}${mix(b)}`;
}
