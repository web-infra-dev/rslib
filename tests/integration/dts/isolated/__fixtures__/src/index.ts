export interface Foo {
  value: string;
}

export const foo: Foo = {
  value: 'bar',
};

export { sum } from './sum';
export { double } from '@/sum';
