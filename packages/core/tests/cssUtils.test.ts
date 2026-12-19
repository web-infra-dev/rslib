import { expect, it } from '@rstest/core';
import { isCssModulesFile } from '../src/css/utils';

it('isCssModulesFile is stable for a global auto pattern', () => {
  const auto = /\.module\./g;

  expect(isCssModulesFile('src/button.module.css', auto)).toBe(true);
  expect(isCssModulesFile('src/button.module.css', auto)).toBe(true);
  expect(isCssModulesFile('src/button.css', auto)).toBe(false);
  expect(isCssModulesFile('src/button.module.css', auto)).toBe(true);
});
