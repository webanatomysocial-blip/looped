// The Loooped mark is a trefoil knot: one line that makes three loops. All of it comes from this formula.
export const point = (deg: number) => {
  const t = (deg * Math.PI) / 180;
  return [50 + 15 * (Math.sin(t) + 2 * Math.sin(2 * t)), 54 + 15 * (Math.cos(t) - 2 * Math.cos(2 * t))];
};
export const arc = (from: number, to: number) => {
  const n = Math.ceil((to - from) / 3);
  return 'M' + Array.from({ length: n + 1 }, (_, i) => point(from + ((to - from) * i) / n).map((v) => v.toFixed(2)).join(' ')).join('L');
};
// Each coloured piece starts and ends where it passes under another, so the joins never show
export const PIECES = [15.5, 135.5, 255.5].map((a) => arc(a, a + 120));
// The gap cut around each crossing, and the piece on top: slightly longer, so no seam shows where they meet
export const GAPS = [104.5, 224.5, 344.5].map((a) => arc(a - 14, a + 14));
export const OVERS = [104.5, 224.5, 344.5].map((a) => arc(a - 16, a + 16));
export const LINE = arc(15.5, 375.5);
