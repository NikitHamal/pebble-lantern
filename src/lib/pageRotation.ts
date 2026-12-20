/* Lightweight page rotation helper kept separate from detect.ts / canvas deskew math. */

export type PageRotation = 0 | 90 | 180 | 270;

export function nextPageRotation(rot: PageRotation): PageRotation {
  return (((rot + 90) % 360) as PageRotation);
}
