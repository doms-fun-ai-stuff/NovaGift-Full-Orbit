export interface HideAndWatchOptions { name: string; css: string; rules: number; mark: string; shapes: ReadonlyArray<readonly [string, string]>; words: string | null }
export interface PageLook { styled: boolean; found: string[]; texts: string[]; codes: string[] }
export const HIDDEN: readonly string[];
export const HIDING_STYLE: string;
export const SHAPES: ReadonlyArray<readonly [string, string]>;
export const LOOK: string;
export const hideAndWatchOptions: Readonly<HideAndWatchOptions>;
export function hideAndNameLedger(words: string): Readonly<HideAndWatchOptions>;
export function whatShows(texts: string[], codes?: Iterable<string>): string[];
export function hideAndWatch(options: HideAndWatchOptions): void;
