import { z } from 'zod';

const projectDocument = /^\/?projects\/[^/]+\/(?:[^/]+\/)*[^/]+\.(?:md|txt)$/i;
const numberedDocument = /^(\d+)-(.+)$/;

export const projectDocumentPath = z.string().max(300).regex(projectDocument);

export function projectDocumentNumber(name: string) {
  const number = Number(numberedDocument.exec(name)?.[1]);
  return Number.isSafeInteger(number) ? number : undefined;
}

export function nextProjectDocumentNumber(names: Iterable<string>) {
  let next = 0;
  for (const name of names) {
    const number = projectDocumentNumber(name);
    if (number !== undefined) next = Math.max(next, number + 1);
  }
  return String(next).padStart(2, '0');
}

export function projectDocumentTitle(name: string) {
  return numberedDocument.exec(name)?.[2] ?? name;
}
