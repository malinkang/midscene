import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';

export interface ParsedJourneyXml {
  sourcePath: string;
  sourceHash: string;
  id: string;
  name: string;
  description?: string;
  actions: string[];
}

function normalizedText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'android-journey';
}

export function parseJourneyXml(
  xml: string,
  sourcePath = 'journey.xml',
): ParsedJourneyXml {
  const errors: string[] = [];
  const document = new DOMParser({
    errorHandler: {
      warning: (message) => errors.push(String(message)),
      error: (message) => errors.push(String(message)),
      fatalError: (message) => errors.push(String(message)),
    },
  }).parseFromString(xml, 'application/xml');

  const parserErrors = document.getElementsByTagName('parsererror');
  if (errors.length > 0 || parserErrors.length > 0) {
    const detail =
      errors[0] || normalizedText(parserErrors.item(0)?.textContent);
    throw new Error(`Invalid Journey XML in ${sourcePath}: ${detail}`);
  }

  const journeyElements = document.getElementsByTagName('journey');
  if (journeyElements.length !== 1) {
    throw new Error(
      `Journey XML must contain exactly one <journey> root in ${sourcePath}`,
    );
  }

  const journey = journeyElements.item(0);
  if (!journey || document.documentElement !== journey) {
    throw new Error(`<journey> must be the document root in ${sourcePath}`);
  }

  const name = normalizedText(journey.getAttribute('name'));
  if (!name) {
    throw new Error(`Journey name is required in ${sourcePath}`);
  }

  const actionElements = journey.getElementsByTagName('action');
  const actions = Array.from({ length: actionElements.length }, (_, index) =>
    normalizedText(actionElements.item(index)?.textContent),
  );
  if (actions.length === 0 || actions.some((action) => !action)) {
    throw new Error(
      `Journey must contain non-empty <action> entries in ${sourcePath}`,
    );
  }

  const descriptionElement = journey
    .getElementsByTagName('description')
    .item(0);
  const description = normalizedText(descriptionElement?.textContent);

  return {
    sourcePath,
    sourceHash: createHash('sha256').update(xml).digest('hex'),
    id: slugify(
      `${path.basename(sourcePath, path.extname(sourcePath))}-${name}`,
    ),
    name,
    ...(description ? { description } : {}),
    actions,
  };
}

export async function readJourneyXml(sourcePath: string, displayPath?: string) {
  const absolutePath = path.resolve(sourcePath);
  const xml = await readFile(absolutePath, 'utf8');
  return parseJourneyXml(xml, displayPath ?? absolutePath);
}
