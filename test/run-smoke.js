'use strict';
// Exercise both profiles in a disposable Extension Development Host. The VS
// Code build is downloaded by @vscode/test-electron, so CI needs no `code` CLI.
const { runTests } = require('@vscode/test-electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function main() {
  // Inside a VS Code terminal, ELECTRON_RUN_AS_NODE makes the app behave as
  // plain Node, which then reads the workspace folder as its entry script.
  delete process.env.ELECTRON_RUN_AS_NODE;
  const root = path.resolve(__dirname, '..');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-smoke-'));
  try {
    const project = path.join(base, 'project');
    const settings = path.join(base, 'profile', 'User');
    fs.mkdirSync(project);
    fs.mkdirSync(settings, { recursive: true });
    const launchers = path.join(base, 'launchers');
    fs.writeFileSync(path.join(settings, 'settings.json'), JSON.stringify({
      'proxima.launcherDirectory': launchers,
      'proxima.autoOpenDiff': false,
      'workbench.startupEditor': 'none'
    }));
    // PROXIMA_EXTENSION_PATH tests an unpacked VSIX instead of the sources. VS
    // Code gives every extension folder a `vscode` module of its own, and the
    // test answers the dialogs of the extension by replacing functions of that
    // module: from outside the folder it would replace its own copy, and wait
    // for ever on a dialog nobody answers. So the test goes inside a copy.
    let extension = root;
    if (process.env.PROXIMA_EXTENSION_PATH) {
      extension = path.join(base, 'extension');
      fs.cpSync(process.env.PROXIMA_EXTENSION_PATH, extension, { recursive: true });
      fs.cpSync(path.join(root, 'test'), path.join(extension, 'test'), { recursive: true });
    }
    await runTests({
      version: process.env.VSCODE_TEST_VERSION || 'stable',
      extensionDevelopmentPath: extension,
      extensionTestsPath: path.join(extension, 'test', 'vscode-smoke.cjs'),
      launchArgs: [project, '--new-window', '--disable-workspace-trust', '--disable-extensions',
        '--user-data-dir', path.join(base, 'profile'), '--extensions-dir', path.join(base, 'extensions')],
      extensionTestsEnv: {
        PROXIMA_SMOKE_LAUNCHERS: launchers, PROXIMA_SMOKE_RESULT: '1',
        PROXIMA_SMOKE_REAL: '0', PROXIMA_SMOKE_NODE: process.execPath
      }
    });
    const receipt = path.join(project, 'proxima-smoke-result.json');
    if (!fs.existsSync(receipt)) throw new Error('The Extension Development Host did not report completion.');
    console.log(JSON.parse(fs.readFileSync(receipt, 'utf8')).join('\n'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
