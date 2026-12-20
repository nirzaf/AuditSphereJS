import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';
const requireUi = createRequire(new URL('./package.json', import.meta.url));
// Shared test chunks are emitted at the workspace root. Resolve UI-owned packages
// against this package rather than relying on accidentally hoisted dependencies.
const owned = [
  '@angular/cdk/bidi', '@angular/cdk/layout', '@angular/forms/signals', '@angular/forms',
  '@angular/material/autocomplete', '@angular/material/button', '@angular/material/dialog',
  '@angular/material/form-field', '@angular/material/input', '@angular/material/paginator',
  '@angular/material/progress-bar', '@angular/material/tabs',
  '@angular/router/testing', '@angular/router', 'rxjs',
];
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
export default defineConfig({ test: { maxWorkers: 2 }, resolve: { alias:
  owned.map(specifier => ({ find: new RegExp(`^${escape(specifier)}$`), replacement: requireUi.resolve(specifier) })),
} });
