import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

function addCandidate(list, pkg) {
  if (!pkg) return;
  const norm = String(pkg).replace(/\\/g, '/');
  if (!list.includes(norm)) list.push(norm);
}

function considerBin(list, bin) {
  if (!bin) return;
  let text = String(bin).replace(/\\/g, '/');
  try {
    text = realpathSync(bin).replace(/\\/g, '/');
  } catch {
    // Keep original path
  }
  const needle = '/node_modules/@deepseek-ai/dsh/';
  const at = text.lastIndexOf(needle);
  if (at >= 0) addCandidate(list, `${text.slice(0, at + needle.length - 1)}/package.json`);
  const nm = text.lastIndexOf('/node_modules/');
  if (nm >= 0) addCandidate(list, join(text.slice(0, nm), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
  const dir = dirname(text);
  addCandidate(list, join(dir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
  addCandidate(list, join(dir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
}

/**
 * Resolve `defineTool` from `@deepseek-ai/dsh-tools` in the running DSH host,
 * with a clean pass-through fallback for standalone unit tests.
 */
export function resolveDefineTool() {
  const candidates = [import.meta.url];
  try {
    considerBin(candidates, process.argv[1]);
  } catch {
    // ignore
  }

  const homes = [process.env.DSH_HOME, join(homedir(), '.dsh')].filter(Boolean);
  for (const home of homes) {
    addCandidate(candidates, join(home, 'package.json'));
    for (const profile of ['web', 'desktop', 'headless', 'default']) {
      addCandidate(candidates, join(home, 'profiles', profile, 'package.json'));
      addCandidate(candidates, join(home, 'profiles', profile, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
    }
  }
  addCandidate(candidates, join(process.cwd(), 'package.json'));

  for (const anchor of candidates) {
    try {
      if (!anchor) continue;
      if (!anchor.startsWith('file://') && !existsSync(anchor)) continue;
      const req = createRequire(anchor);
      const mod = req('@deepseek-ai/dsh-tools');
      const fn = mod?.defineTool ?? mod?.default?.defineTool;
      if (typeof fn === 'function') return fn;
    } catch {
      // try next candidate
    }
  }

  // Fallback for standalone unit tests when @deepseek-ai/dsh-tools is not present
  return (definition) => definition;
}
