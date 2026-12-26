#!/usr/bin/env node
/**
 * lint-staged-стиль для pre-commit (lefthook): `eslint --fix` по staged-файлам.
 *
 * ESLint 9 flat config не ищет конфиги в подкаталогах, поэтому файлы
 * маршрутизируются по воркспейсам: apps/backend/* → apps/backend/eslint.config.mjs,
 * apps/frontend/* → apps/frontend/eslint.config.mjs, остальное — корневой конфиг.
 * Исправленное содержимое ре-стадится через `git add` (только если eslint прошёл).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const staged = process.argv.slice(2).filter((f) => f && existsSync(path.join(root, f)));
if (staged.length === 0) process.exit(0);

const WORKSPACES = ['apps/backend', 'apps/frontend'];
const groups = new Map([['.', []], ...WORKSPACES.map((w) => [w, []])]);
for (const file of staged) {
  const ws = WORKSPACES.find((w) => file.startsWith(`${w}/`));
  if (ws) groups.get(ws).push(file.slice(ws.length + 1));
  else groups.get('.').push(file);
}

for (const [dir, files] of groups) {
  if (files.length === 0) continue;
  // eslint --fix падает (ненулевой exit) при остаточных ошибках — коммит прерывается,
  // git add не выполняется (поведение lint-staged).
  execFileSync('npx', ['eslint', '--fix', '--no-warn-ignored', ...files], {
    cwd: path.join(root, dir),
    stdio: 'inherit',
  });
}

execFileSync('git', ['add', '--', ...staged], { cwd: root, stdio: 'inherit' });