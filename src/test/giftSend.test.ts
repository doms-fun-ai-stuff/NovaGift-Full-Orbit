import fs from 'node:fs';
import path from 'node:path';
import { expect, expectTypeOf, it } from 'vitest';
import { sendBoundGifts } from '@/api/boundGift.api';
import { sendStandardGifts, type ExpectedDesign } from '@/api/standard.api';

it('keeps every standard send behind the two APIs that require the displayed design', () => {
  expectTypeOf(sendStandardGifts).parameter(2).toEqualTypeOf<ExpectedDesign>();
  expectTypeOf(sendBoundGifts).parameter(2).toEqualTypeOf<ExpectedDesign>();

  const src = path.resolve(__dirname, '..');
  const routes = fs.readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map(file => file.replaceAll(path.sep, '/'))
    .filter(file => /\.[cm]?[jt]sx?$/.test(file) && !/\.(test|spec)\./.test(file))
    .flatMap(file => Array.from(fs.readFileSync(path.join(src, file), 'utf8').matchAll(/\/standard\/send\b/g), () => file));
  expect(routes.sort()).toEqual(['api/boundGift.api.ts', 'api/standard.api.ts']);
});
