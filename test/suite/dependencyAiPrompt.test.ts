import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

type PromptPackage = {
  name: string;
  group?: string;
  status?: string;
  specifiedVersion?: string;
  installedVersion?: string;
  latestVersion?: string;
  pinnedVersion?: string;
  source?: string;
  homePage?: string;
  updateBlockedByConflict?: boolean;
  vulnerabilities?: Array<{ id?: string; severity?: string }>;
};

type PromptWindow = {
  safeMode: boolean;
  allPackages: PromptPackage[];
  scanStats: {
    workspaceRoot?: string;
    detectedDepFilePaths?: string[];
    manualRequirementsPath?: string;
  };
  getUpdateBumpType: (installed: string, latest: string) => 'patch' | 'minor' | 'major' | null;
  buildDependencyAiPrompt: () => string;
  countDependencyAiPromptTargets: () => number;
};

function loadPromptWindow(): PromptWindow {
  const sandbox: { window: PromptWindow } = {
    window: {
      safeMode: true,
      allPackages: [],
      scanStats: {},
    } as unknown as PromptWindow,
  };
  const context = vm.createContext(sandbox);
  const root = path.resolve(__dirname, '../../..');
  for (const rel of [
    'media/webview/js/versionDisplay.js',
    'media/webview/js/dependencyAiPrompt.js',
  ]) {
    vm.runInContext(fs.readFileSync(path.join(root, rel), 'utf8'), context, { filename: rel });
  }
  return sandbox.window;
}

suite('dependencyAiPrompt', () => {
  let view: PromptWindow;

  setup(() => {
    view = loadPromptWindow();
    view.safeMode = true;
    view.scanStats = {
      workspaceRoot: 'C:/proj',
      detectedDepFilePaths: ['C:/proj/requirements.txt'],
    };
  });

  test('getUpdateBumpType classifies patch, minor, and major', () => {
    assert.strictEqual(view.getUpdateBumpType('1.2.3', '1.2.4'), 'patch');
    assert.strictEqual(view.getUpdateBumpType('1.2.3', '1.3.0'), 'minor');
    assert.strictEqual(view.getUpdateBumpType('1.2.3', '2.0.0'), 'major');
    assert.strictEqual(view.getUpdateBumpType('2.0.0', '1.9.0'), null);
    assert.strictEqual(view.getUpdateBumpType('1.2.3', 'unknown'), null);
  });

  test('returns an empty plan when nothing needs align or update', () => {
    view.allPackages = [{
      name: 'requests',
      status: 'up-to-date',
      specifiedVersion: '==2.32.0',
      installedVersion: '2.32.0',
      latestVersion: '2.32.0',
    }];
    assert.strictEqual(view.countDependencyAiPromptTargets(), 0);
    assert.strictEqual(view.buildDependencyAiPrompt(), '');
  });

  test('includes major updates while Safe Mode is on', () => {
    view.allPackages = [{
      name: 'flask',
      group: 'main',
      status: 'update-available',
      specifiedVersion: '>=2.0',
      installedVersion: '2.0.3',
      latestVersion: '3.1.0',
      source: 'requirements.txt',
    }];
    const prompt = view.buildDependencyAiPrompt();
    assert.match(prompt, /## Major updates/);
    assert.match(prompt, /pip install flask==3\.1\.0/);
    assert.doesNotMatch(prompt, /## Align/);
    assert.strictEqual(view.countDependencyAiPromptTargets(), 1);
  });

  test('lists drift-only packages in Align and not in an update section', () => {
    view.allPackages = [{
      name: 'requests',
      status: 'up-to-date',
      specifiedVersion: '==2.32.0',
      installedVersion: '2.28.0',
      latestVersion: '2.28.0',
      pinnedVersion: '2.31.0',
      source: 'requirements.txt',
    }];
    const prompt = view.buildDependencyAiPrompt();
    assert.match(prompt, /## Align \/ out of sync/);
    assert.match(prompt, /pip install requests==2\.31\.0/);
    assert.doesNotMatch(prompt, /## Patch updates/);
    assert.doesNotMatch(prompt, /## Minor updates/);
    assert.doesNotMatch(prompt, /## Major updates/);
  });

  test('omits Align when the same package is also an update', () => {
    view.allPackages = [{
      name: 'requests',
      status: 'update-available',
      specifiedVersion: '==1.2.0',
      installedVersion: '1.2.0',
      latestVersion: '1.2.4',
      pinnedVersion: '1.2.3',
      source: 'requirements.txt',
    }];
    const prompt = view.buildDependencyAiPrompt();
    assert.doesNotMatch(prompt, /## Align/);
    assert.match(prompt, /## Patch updates/);
    assert.match(prompt, /pip install requests==1\.2\.4/);
    assert.doesNotMatch(prompt, /requests==1\.2\.3/);
    assert.strictEqual(view.countDependencyAiPromptTargets(), 1);
    assert.match(prompt, /following 1 dependencies/);
  });

  test('skips updates blocked by a conflict', () => {
    view.allPackages = [{
      name: 'urllib3',
      status: 'update-available',
      installedVersion: '1.26.0',
      latestVersion: '2.0.0',
      updateBlockedByConflict: true,
    }];
    assert.strictEqual(view.buildDependencyAiPrompt(), '');
  });

  test('poetry add uses --group dev only for the dev group', () => {
    view.scanStats.detectedDepFilePaths = ['C:/proj/poetry.lock'];
    view.allPackages = [
      {
        name: 'pytest',
        group: 'test',
        status: 'update-available',
        installedVersion: '1.0.0',
        latestVersion: '1.0.1',
        source: 'pyproject.toml',
      },
      {
        name: 'ruff',
        group: 'dev',
        status: 'update-available',
        installedVersion: '0.4.0',
        latestVersion: '0.4.1',
        source: 'pyproject.toml',
      },
    ];
    const prompt = view.buildDependencyAiPrompt();
    assert.match(prompt, /The project uses \*\*poetry\*\*/);
    assert.match(prompt, /poetry add "pytest@1\.0\.1"/);
    assert.doesNotMatch(prompt, /poetry add "pytest@1\.0\.1" --group dev/);
    assert.match(prompt, /poetry add "ruff@0\.4\.1" --group dev/);
  });

  test('uses uv pip when uv.lock is among detected files', () => {
    view.scanStats.detectedDepFilePaths = ['C:/proj/uv.lock'];
    view.allPackages = [{
      name: 'httpx',
      status: 'update-available',
      installedVersion: '0.27.0',
      latestVersion: '0.27.2',
      source: 'pyproject.toml',
    }];
    const prompt = view.buildDependencyAiPrompt();
    assert.match(prompt, /uv pip install httpx==0\.27\.2/);
    assert.match(prompt, /`requirements.txt`|`uv.lock`/);
    assert.match(prompt, /`uv.lock`/);
  });
});
