/**
 * Builds a Markdown "dependency update plan" for manual paste into Cursor Agent.
 * Includes packages with PyPI updates and drift (align / user pin).
 */

function depPromptSemverParts(version) {
  const core = String(version || '').replace(/[^\d.].*/, '').split('.');
  return core.map(part => parseInt(part, 10) || 0);
}

window.getUpdateBumpType = function (installed, latest) {
  if (!installed || !latest || latest === 'unknown') {
    return null;
  }
  const installedParts = depPromptSemverParts(installed);
  const latestParts = depPromptSemverParts(latest);
  if (latestParts[0] > installedParts[0]) {
    return 'major';
  }
  if (latestParts[0] < installedParts[0]) {
    return null;
  }
  if ((latestParts[1] ?? 0) > (installedParts[1] ?? 0)) {
    return 'minor';
  }
  if ((latestParts[2] ?? 0) > (installedParts[2] ?? 0)) {
    return 'patch';
  }
  return String(installed).trim() !== String(latest).trim() ? 'patch' : null;
};

function depPromptGroupLabel(pkg) {
  const group = (pkg.group || 'main').toLowerCase();
  return group === 'main' || group === 'optional' ? 'prod' : 'dev';
}

function depPromptEscapeTable(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function depPromptReleaseNotes(pkg) {
  const home = (pkg.homePage || '').trim();
  if (/github\.com/i.test(home)) {
    let base = home.replace(/\/+$/, '').split('#')[0];
    if (!/\/releases$/i.test(base)) {
      base += '/releases';
    }
    return `[Release notes](${base})`;
  }
  const normalized = String(pkg.name).replace(/_/g, '-');
  return `[PyPI](https://pypi.org/project/${normalized}/)`;
}

function depPromptInferContext() {
  const scanStats = window.scanStats || {};
  const root = String(scanStats.workspaceRoot || '').replace(/\\/g, '/').replace(/\/+$/, '');
  let paths = scanStats.detectedDepFilePaths || [];
  if (!paths.length && scanStats.manualRequirementsPath) {
    paths = [scanStats.manualRequirementsPath];
  }

  const relPaths = paths.map(fullPath => {
    const norm = String(fullPath).replace(/\\/g, '/');
    if (root && norm.startsWith(root)) {
      return norm.slice(root.length).replace(/^\//, '');
    }
    return norm;
  });

  const joined = paths.join(' ').toLowerCase();
  let manager = 'pip';
  if (joined.includes('poetry.lock')) {
    manager = 'poetry';
  } else if (joined.includes('uv.lock')) {
    manager = 'uv';
  }

  const filesLabel = relPaths.length ? relPaths.join(', ') : 'dependency files at the workspace root';
  return { filesLabel, manager };
}

function depPromptInstallCommand(pkg, version) {
  const ctx = depPromptInferContext();
  const spec = `${pkg.name}==${version}`;
  if (ctx.manager === 'uv') {
    return `uv pip install ${spec}`;
  }
  if (ctx.manager === 'poetry') {
    const devFlag = String(pkg.group || '').toLowerCase() === 'dev' ? ' --group dev' : '';
    return `poetry add "${pkg.name}@${version}"${devFlag}`;
  }
  return `pip install ${spec}`;
}

function depPromptVulnSuffix(pkg) {
  const vulns = pkg.vulnerabilities || [];
  if (!vulns.length) {
    return '';
  }
  const parts = vulns.slice(0, 3).map(v => {
    const id = v.id || 'advisory';
    return v.severity ? `${id} (${v.severity})` : id;
  });
  return `; ${parts.join(', ')}`;
}

function depPromptCollectTargets() {
  const packages = window.allPackages || [];
  const align = [];
  const updates = [];

  for (const pkg of packages) {
    if (window.packageHasDrift?.(pkg)) {
      align.push(pkg);
    }
  }

  for (const pkg of packages) {
    if (pkg.status !== 'update-available' || pkg.updateBlockedByConflict) {
      continue;
    }
    updates.push(pkg);
  }

  return { align, updates };
}

window.countDependencyAiPromptTargets = function () {
  const { align, updates } = depPromptCollectTargets();
  const uniqueNames = new Set(
    [...align, ...updates].map(pkg => String(pkg.name).toLowerCase())
  );
  return uniqueNames.size;
};

function depPromptTableRow(pkg, target, command, extraNotes) {
  const notes = `${depPromptReleaseNotes(pkg)}${extraNotes || ''}${depPromptVulnSuffix(pkg)}`;
  return `| ${depPromptEscapeTable(pkg.name)} | ${depPromptEscapeTable(depPromptGroupLabel(pkg))} | ${depPromptEscapeTable(pkg.specifiedVersion || '—')} | ${depPromptEscapeTable(pkg.installedVersion || '—')} | ${depPromptEscapeTable(target)} | ${depPromptEscapeTable(command)} | ${notes} |`;
}

function depPromptBucketUpdates(updates) {
  const buckets = { patch: [], minor: [], major: [] };
  for (const pkg of updates) {
    const kind = window.getUpdateBumpType(pkg.installedVersion, pkg.latestVersion) || 'patch';
    buckets[kind].push(pkg);
  }
  const byName = arr => [...arr].sort((a, b) => a.name.localeCompare(b.name));
  return {
    patch: byName(buckets.patch),
    minor: byName(buckets.minor),
    major: byName(buckets.major),
  };
}

window.buildDependencyAiPrompt = function () {
  const { align, updates } = depPromptCollectTargets();
  const uniqueNames = new Set(
    [...align, ...updates].map(pkg => String(pkg.name).toLowerCase())
  );
  const total = uniqueNames.size;
  if (!total) {
    return '';
  }

  const { filesLabel, manager } = depPromptInferContext();
  const grouped = depPromptBucketUpdates(updates);
  const lines = [];

  lines.push('# Dependency update plan', '');
  lines.push(
    `Update the following ${total} dependencies in \`${filesLabel}\` without breaking the existing code. The project uses **${manager}**.`,
    ''
  );
  lines.push('## Rules', '');
  lines.push(`- Use **${manager}** for environment changes and keep manifest files aligned with what you install.`);
  lines.push('- Work through the sections below in order: align drift first, then patch, minor, and major updates.');
  lines.push('- After each step, run the check for that manager (`pip check`, `uv pip check`, or `poetry check`), then your project tests (e.g. `pytest`) and fix failures before continuing.');
  lines.push('- If the repo is not actually **' + manager + '** (no lockfile was detected), translate the commands to the manager in use. Do not switch managers.');
  lines.push('- Do not update packages that are not listed here, and do not change version ranges of other dependencies.');
  lines.push('- If an update cannot be completed safely, revert it, explain why, and continue with the rest.');
  lines.push('- When you finish, summarize what was updated, what manifest files changed, and anything that still needs my attention.');
  lines.push('');

  const updateNames = new Set(updates.map(pkg => String(pkg.name).toLowerCase()));
  const alignOnly = align.filter(pkg => !updateNames.has(String(pkg.name).toLowerCase()));
  if (alignOnly.length) {
    lines.push('## Align / out of sync (fix env + manifest)', '');
    lines.push(
      'Declared pins or user pins differ from what is installed. Install the target version, then rewrite the manifest line to match.',
      ''
    );
    lines.push('| Package | Type | Declared | Installed | Target | Command | Notes |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const pkg of [...alignOnly].sort((a, b) => a.name.localeCompare(b.name))) {
      const userPin = pkg.pinnedVersion && String(pkg.pinnedVersion).trim();
      const target = userPin || window.getDriftReqVersion?.(pkg) || pkg.installedVersion || '?';
      const src = pkg.source || 'manifest';
      const note = userPin
        ? `; pin in \`.python-package-visualizer.json\`; file \`${src}\``
        : `; exact pin in \`${src}\``;
      lines.push(depPromptTableRow(pkg, target, depPromptInstallCommand(pkg, target), note));
    }
    lines.push('');
  }

  const updateSections = [
    ['patch', 'Patch updates (low risk)', 'Bug fixes only. Update them together, then run verification commands.'],
  [
      'minor',
      'Minor updates (medium risk)',
      'New features that should stay compatible. Update together; bisect one package at a time if tests fail.',
    ],
    ['major', 'Major updates (high risk)', 'Possible breaking changes. Update one package at a time.'],
  ];

  for (const [key, title, description] of updateSections) {
    const list = grouped[key];
    if (!list.length) {
      continue;
    }
    lines.push(`## ${title}`, '');
    lines.push(description, '');
    lines.push('| Package | Type | Declared | Installed | Target | Command | Notes |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const pkg of list) {
      const target = pkg.latestVersion;
      const src = pkg.source || 'manifest';
      lines.push(
        depPromptTableRow(
          pkg,
          target,
          depPromptInstallCommand(pkg, target),
          `; manifest \`${src}\`; reconcile \`==\` pins after install`
        )
      );
    }
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
};

window.copyDependencyAiPrompt = async function () {
  const text = window.buildDependencyAiPrompt();
  if (!text) {
    window.showCopyToast?.(window.t('toast.aiPromptEmpty'));
    return;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    window.showCopyToast?.(window.t('toast.aiPromptCopied'));
  } catch {
    window.showCopyToast?.(window.t('toast.copyFailed'));
  }
};

window.updateAiPromptButton = function () {
  const btn = document.getElementById('btn-ai-prompt');
  if (!btn) {
    return;
  }
  const count = window.countDependencyAiPromptTargets();
  btn.disabled = count === 0;
};