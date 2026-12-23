import { expect, it } from 'bun:test';
import { imageDecoder } from '../src/platform/image-decoder.js';

it('finds the image decoder only on a runtime that has one', () => {
  expect(imageDecoder()).toBeFunction();
  expect(imageDecoder({})).toBeUndefined();
  expect(imageDecoder({ Bun: {} })).toBeUndefined();
});
