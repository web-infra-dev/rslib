import legacy from '#legacy.cjs';

export { legacy };
export const load = () => import('./esm.js');
