export type Ledger = 'simulation' | 'testnet';
export interface CapturedPicture { file: string; person: string; step: string; caption: string; at: string; videoSecond: number | null }
export interface CapturedPerson { name: string; label: string; screen: string; videos: { file: string; from: string }[]; thrownAway: string | null }
/** ledger: which one it was, null until the journey has said it. mark: the words that name it on every page. problems: why the folder may not be shown. */
export interface CaptureIndex { schema: 1; title: string; ledger: Ledger | null; mark: string; build: string; startedAt: string; finishedAt: string | null; result: string; problems: string[]; people: CapturedPerson[]; pictures: CapturedPicture[] }
export const INDEX: 'index.json';
export const PAGE: 'index.html';
export const OUTCOME: 'outcome.json';
export const LEDGERS: readonly Ledger[];
export const SIMULATED: '(simulated)';
export const PICTURE_NAME: RegExp;
export const UNFINISHED: '.unfinished-';
export const RUN_MARK: '.capture-run';
/** Only in the folder that this run made (prepareCaptureFolder). */
export function dropUnfinished(folder: string): number;
export function captureFolderProblem(folder: string, root: string): string | null;
export function prepareCaptureFolder(folder: string, root: string): string;
export function showsQr(png: Buffer): boolean;
export function indexPage(index: CaptureIndex): string;
export function textProblems(text: string, codes?: Iterable<string>): string[];
/** What a journey hands over at its end. */
export interface FoundByJourney { schema: 1; journey: string; ledger: string; build: string; startedAt: string; finishedAt: string; result: 'passed' | 'failed'; problems: string[]; whatThePagesSaid: { step: string; who: string; what: string; at: string }[]; [more: string]: unknown }
export function keepable(outcome: FoundByJourney, codes?: Iterable<string>): { text: string; problems: string[] };
export function captureFolderProblems(folder: string, options?: { codes?: Iterable<string>; least?: { pictures: number; films: number } | null }): string[];
