import { realpath } from 'node:fs/promises';
import path from 'node:path';

export function assertPathWithinRoot(
  allowedRoot: string,
  candidate: string,
  label: string,
): void {
  const relative = path.relative(
    path.resolve(allowedRoot),
    path.resolve(candidate),
  );
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label} must be under ${path.resolve(allowedRoot)}`);
  }
}

async function realpathThroughExistingAncestor(
  candidate: string,
): Promise<string> {
  let current = path.resolve(candidate);
  const missing: string[] = [];
  while (true) {
    try {
      const resolved = await realpath(current);
      return path.join(resolved, ...missing.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export async function assertResolvedPathWithinRoot(
  allowedRoot: string,
  candidate: string,
  label: string,
): Promise<string> {
  const [resolvedRoot, resolvedCandidate] = await Promise.all([
    realpathThroughExistingAncestor(allowedRoot),
    realpathThroughExistingAncestor(candidate),
  ]);
  assertPathWithinRoot(resolvedRoot, resolvedCandidate, label);
  return path.resolve(candidate);
}
