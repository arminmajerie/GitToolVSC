declare function acquireVsCodeApi(): { postMessage(message: unknown): void; getState(): any; setState(state: unknown): void };

export const vscode = acquireVsCodeApi();

export function post(message: { type: string; [key: string]: unknown }): void {
  vscode.postMessage(message);
}

/** Subscribes to messages from the extension host. */
export function onMessage(handler: (message: any) => void): void {
  window.addEventListener('message', event => {
    const message = event.data;
    if (message && typeof message.type === 'string') handler(message);
  });
}

/** VS Code reads this attribute to build the webview context menu. */
export function vsCtx(value: Record<string, unknown> | undefined): string | undefined {
  return value ? JSON.stringify({ preventDefaultContextMenuItems: true, ...value }) : undefined;
}
