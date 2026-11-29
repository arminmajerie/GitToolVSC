import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';

/** Builds the HTML shell of a webview: the bundled Solid page script and stylesheet from media/dist. */
export function webviewHtml(webview: vscode.Webview, extUri: vscode.Uri, page: 'log' | 'commit' | 'rebase'): string {
  const nonce = randomBytes(16).toString('base64');
  const media = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(extUri, 'media', f)).toString();
  // Inlined so a reinstall can never leave the webview running a cached older script.
  const read = (f: string) => readFileSync(vscode.Uri.joinPath(extUri, 'media', 'dist', f).fsPath, 'utf8').replace(/<\/(script|style)/gi, '<\\/$1');
  const script = (code: string) => `<script nonce="${nonce}">${code}</script>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">${read(page + '.css')}</style>
</head>
<body class="page-${page}">
<div id="app"></div>
${page === 'commit' ? script(`window.vscgitAssets={push:${JSON.stringify(media('push.png'))},forcePush:${JSON.stringify(media('force-push.png'))}};`) : ''}
${script(read(page + '.js'))}
</body>
</html>`;
}
