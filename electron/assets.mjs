import { copyFileSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import ts from 'typescript';

mkdirSync('dist-electron/public', { recursive: true });
for (const file of ['index.html', 'app.js', 'timeline.js', 'ui.js', 'i18n.js', 'mcp-config.js', 'styles.css', 'popover.html', 'popover.css', 'popover.js', 'celebration.html', 'celebration.css', 'celebration.js', 'brand-mark.svg']) {
  copyFileSync('public/' + file, 'dist-electron/public/' + file);
}
// Sandboxed preloads cannot load ESM.
const preload = ts.transpileModule(readFileSync('electron/preload.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS },
});
writeFileSync('dist-electron/electron/preload.cjs', preload.outputText);
