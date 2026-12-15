import esm, { punctuation } from './esm.js';
import explicitEsm from './nested/explicit.mjs';
import nested from './nested/legacy.js';
import legacy from './legacy.cjs';

export const result = [
  esm() + punctuation,
  explicitEsm(),
  legacy.value,
  nested.value,
];
