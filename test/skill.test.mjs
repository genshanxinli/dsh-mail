import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

test('skills/mail/SKILL.md exists with valid user-invocable frontmatter', () => {
  const skillPath = join(rootDir, 'skills', 'mail', 'SKILL.md');
  assert.equal(existsSync(skillPath), true);
  const content = readFileSync(skillPath, 'utf8');
  assert.match(content, /^---\r?\n[\s\S]*?name:\s*mail\r?\n/);
  assert.match(content, /description:\s*.+/);
  assert.match(content, /user-invocable:\s*true/);
  assert.match(content, /mail_list/);
  assert.match(content, /mail_send/);
});

test('cordis.patch.yml mounts dsh-mail-skill via dsh-skill-filesystem', () => {
  const patchText = readFileSync(join(rootDir, 'cordis.patch.yml'), 'utf8');
  assert.match(patchText, /id:\s*dsh-mail-skill/);
  assert.match(patchText, /@deepseek-ai\/dsh-skill-filesystem/);
  assert.match(patchText, /bundledSkillDir:/);
});
