'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { panelHtml } = require('../src/panel');

const vscode = { Uri: { joinPath: (base, name) => base + '/' + name } };
const webview = { cspSource: 'vscode-resource:', asWebviewUri: uri => uri };

test('panel element ids are unique', () => {
  for (const language of ['en', 'it']) {
    const html = panelHtml(vscode, webview, 'media', language, 'auto');
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    assert.deepEqual(duplicates, [], 'duplicate ids: ' + duplicates.join(', '));
  }
});
