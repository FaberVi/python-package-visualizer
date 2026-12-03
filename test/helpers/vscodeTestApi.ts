/**
 * Test hooks exposed by test/helpers/vscodeStub.cjs when the vscode module is mocked.
 * Absent in @vscode/test-electron runs (real vscode API).
 */
export type VscodeTestControls = {
  reset: () => void;
  setWorkspaceFolders: (
    folders: Array<{ uri: { fsPath: string }; name?: string }> | null,
  ) => void;
  setActiveTextEditor: (
    editor: { document: { uri: { fsPath: string } } } | null,
  ) => void;
  setConfiguration: (values: Record<string, unknown>) => void;
  makeFolder: (
    fsPath: string,
    name?: string,
  ) => { uri: { fsPath: string }; name?: string };
};

export function getVscodeTestApi(): VscodeTestControls | undefined {
  return (require('vscode') as { __test?: VscodeTestControls }).__test;
}

/** Use inside suites guarded by skipSuiteWithoutVscodeTestApi (non-null for TypeScript). */
export function requireVscodeTestApi(): VscodeTestControls {
  const api = getVscodeTestApi();
  if (!api) {
    throw new Error('vscode __test API is only available when the vscode module is mocked');
  }
  return api;
}

/** Skip the enclosing suite when tests need the Node vscode mock (see test:unit). */
export function skipSuiteWithoutVscodeTestApi(this: Mocha.Context): void {
  if (!getVscodeTestApi()) {
    this.skip();
  }
}