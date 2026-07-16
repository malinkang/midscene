import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';

export interface ParsedJourneyXmlAction {
  instruction: string;
  attributes: Record<string, string>;
}

export interface ParsedJourneyXml {
  sourcePath: string;
  id: string;
  name: string;
  description?: string;
  actions: ParsedJourneyXmlAction[];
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

function directChildrenByName(element: Element, tagName: string): Element[] {
  const matches: Element[] = [];
  for (let index = 0; index < element.childNodes.length; index += 1) {
    const child = element.childNodes.item(index);
    if (child?.nodeType === 1 && child.nodeName === tagName) {
      matches.push(child as Element);
    }
  }
  return matches;
}

function actionAttributes(element: Element): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (let index = 0; index < element.attributes.length; index += 1) {
    const attribute = element.attributes.item(index);
    if (attribute) attributes[attribute.name] = attribute.value.trim();
  }
  return attributes;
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
  if (!name) throw new Error(`Journey name is required in ${sourcePath}`);

  const actionsContainers = directChildrenByName(journey, 'actions');
  if (actionsContainers.length !== 1) {
    throw new Error(
      `Journey must contain exactly one <actions> element in ${sourcePath}`,
    );
  }
  const actionElements = directChildrenByName(actionsContainers[0], 'action');
  const actions = actionElements.map((element) => ({
    instruction: normalizedText(element.textContent),
    attributes: actionAttributes(element),
  }));
  if (actions.length === 0 || actions.some((action) => !action.instruction)) {
    throw new Error(
      `Journey must contain non-empty <action> entries in ${sourcePath}`,
    );
  }

  const descriptions = directChildrenByName(journey, 'description');
  if (descriptions.length > 1) {
    throw new Error(
      `Journey may contain at most one <description> in ${sourcePath}`,
    );
  }
  const description = normalizedText(descriptions[0]?.textContent);

  return {
    sourcePath,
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
