/** True while the player asks for less motion. */
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

export const isCalm = (): boolean => calm.matches;
