import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import ts from 'typescript';
import {
  MADE_UP_SETTINGS,
  runFromOwnFolder,
  withoutAiKey,
} from '@/shared/testing/child-env';
import { parseSource } from '@/shared/testing/source-scan';

/**
 * Story 7.1: no test can make a paid call. Only the api and the worker ask for
 * the real provider, and a test's own api or worker gets no key.
 */

const REPO_ROOT = join(__dirname, '..', '..');

// Each case is a process of its own, so the two run at the same time.
describe('a key on a developer’s machine', { concurrency: true }, () => {
  const key = {
    AZURE_AI_FOUNDRY_ENDPOINT: 'https://made-up-resource.services.ai.azure.com',
    AZURE_AI_FOUNDRY_API_KEY: 'made-up-key-0123456789',
  };
  const dotenv = { ...MADE_UP_SETTINGS, ...key };
  const buildApp = JSON.stringify(join(__dirname, 'build-app.ts'));
  const unavailable = JSON.stringify(
    join(__dirname, '../modules/ai/infrastructure/unavailable-provider.ts'),
  );

  /**
   * Which provider each app holds, and whether the AI settings call it
   * available; the second app is built before any closes.
   */
  const script = `
    const { buildApp } = require(${buildApp});
    const { isAiAvailable } = require(${unavailable});
    (async () => {
      const asTests = await buildApp({ logger: false });
      const asked = await buildApp({ logger: false }, { realAiProvider: true });
      for (const [label, app] of [['TESTS', asTests], ['ASKED', asked]]) {
        await app.ready();
        const { llmProvider } = app.diContainer.cradle;
        console.log(label + '=' + llmProvider.constructor.name, isAiAvailable(llmProvider));
      }
      await asked.close();
      await asTests.close();
    })();
  `;

  async function providers(env: NodeJS.ProcessEnv) {
    const { code, output } = await runFromOwnFolder({ script, dotenv, env });
    assert.equal(code, 0, output);
    return output.match(/^(TESTS|ASKED)=\w+ (true|false)$/gm);
  }

  it('reaches only an app that asks for the real provider', async () => {
    assert.deepEqual(await providers(key), [
      'TESTS=UnavailableLlmProvider false',
      'ASKED=AzureAiFoundryLlmProvider true',
    ]);
  });

  it('reaches no app through `withoutAiKey`', async () => {
    assert.deepEqual(await providers(withoutAiKey(key)), [
      'TESTS=UnavailableLlmProvider false',
      'ASKED=UnavailableLlmProvider false',
    ]);
  });
});

/** This file names everything it looks for, so the checks leave it out. */
const SELF = relative(REPO_ROOT, __filename);

function filesUnder(dir: string): string[] {
  return readdirSync(join(REPO_ROOT, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const path = `${dir}/${entry.name}`;
      // `.husky/_` is husky's own, written at install.
      if (entry.name === '_' || entry.name === 'node_modules') return [];
      return entry.isDirectory() ? filesUnder(path) : [path];
    },
  );
}

const read = (file: string) => readFileSync(join(REPO_ROOT, file), 'utf8');

const scripts = [
  ...['src', 'tests', 'db', 'scripts'].flatMap(filesUnder),
  'cucumber.mjs',
  'cucumber.setup.js',
].filter((file) => /\.(ts|js|mjs|cjs)$/.test(file) && file !== SELF);

const isTest = (file: string) =>
  /\.(spec|test|steps|fixture)\.ts$/.test(file) ||
  /^(tests\/|src\/shared\/testing\/|cucumber)/.test(file);

/** Every node of a file, comments being none. */
function nodes(file: string): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(parseSource(read(file), file));
  return found;
}

const parsed = new Map(scripts.map((file) => [file, nodes(file)]));

/** The text of every string and template in a file. */
const strings = (file: string) =>
  (parsed.get(file) ?? []).flatMap((node) =>
    ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)
      ? [node.text]
      : [],
  );

const identifiers = (file: string) =>
  (parsed.get(file) ?? []).flatMap((node) =>
    ts.isIdentifier(node) ? [node.text] : [],
  );

const filesWhere = (test: (file: string) => boolean) =>
  scripts.filter(test).sort();

describe('who asks for the real provider', () => {
  const OPTION = 'realAiProvider';
  const ASKERS = ['src/api.ts', 'src/worker.ts'];
  /** Where the option is passed on. */
  const WIRING = [
    'src/server/build-app.ts',
    'src/server/di/index.ts',
    'src/server/index.ts',
  ];

  /** Gives the option a value other than `false`. */
  const asks = (node: ts.Node) =>
    (ts.isPropertyAssignment(node) || ts.isBindingElement(node)) &&
    node.name.getText() === OPTION &&
    node.initializer !== undefined &&
    node.initializer.kind !== ts.SyntaxKind.FalseKeyword;

  it('is the api and the worker, and both do', () => {
    assert.deepEqual(
      filesWhere((file) => (parsed.get(file) ?? []).some(asks)),
      ASKERS,
    );
  });

  it('is nobody else: no other file names the option', () => {
    const naming = filesWhere(
      (file) =>
        identifiers(file).includes(OPTION) ||
        strings(file).some((text) => text.includes(OPTION)),
    );
    assert.deepEqual(naming, [...ASKERS, ...WIRING].sort());
  });
});

describe('who imports the Azure adapter', () => {
  it('is the wiring, the connection check and the adapter’s own spec', () => {
    assert.deepEqual(
      filesWhere((file) =>
        strings(file).some((text) =>
          text.includes('azure-ai-foundry-provider'),
        ),
      ),
      [
        'src/ai-check.ts',
        'src/modules/ai/infrastructure/azure-ai-foundry-provider.spec.ts',
        'src/server/di/index.ts',
      ],
    );
  });
});

describe('who uses the provider', () => {
  const GATE = 'src/modules/ai/application/ai-call-gate.service.ts';

  /** Files of `src`, tests aside, that write `name` as code or as a string. */
  const naming = (name: string) =>
    filesWhere(
      (file) =>
        file.startsWith('src/') &&
        !isTest(file) &&
        (identifiers(file).includes(name) || strings(file).includes(name)),
    );

  it('calls it from the gate alone, and from the connection check', () => {
    assert.deepEqual(naming('completeStructured'), [
      'src/ai-check.ts',
      GATE,
      // These declare or implement it.
      'src/modules/ai/domain/llm-provider.port.ts',
      'src/modules/ai/infrastructure/azure-ai-foundry-provider.ts',
      'src/modules/ai/infrastructure/unavailable-provider.ts',
    ]);
  });

  it('takes it from the container in the gate alone', () => {
    assert.deepEqual(naming('llmProvider'), [
      GATE,
      // These three only ask whether there is a provider.
      'src/modules/ai/commands/update-ai-settings/update-ai-settings.handler.ts',
      'src/modules/ai/commands/write-due-weekly-digest/write-due-weekly-digest.handler.ts',
      'src/modules/ai/index.ts',
      'src/modules/ai/queries/get-ai-settings/get-ai-settings.handler.ts',
      // The wiring.
      'src/server/di/index.ts',
    ]);
  });
});

describe('a test that starts a process', () => {
  const SPAWNS = [
    'exec',
    'execFile',
    'execFileSync',
    'execSync',
    'fork',
    'spawn',
    'spawnSync',
  ];
  const WORKER_PROCESS = 'src/shared/testing/worker-process.ts';
  /** The files whose processes need no helper, and why. */
  const EXCEPTIONS: Record<string, string> = {
    'src/shared/testing/child-env.ts':
      'its child gets nothing of this environment',
    'src/shared/testing/test-endpoints.ts': 'its child is a bare TCP listener',
    'tests/compose/backplane.compose.test.ts':
      'it starts `docker`, and that stack holds no key',
  };

  // By its text, so no way of naming the module slips past.
  const mentioning = filesWhere(
    (file) => isTest(file) && read(file).includes('child_process'),
  );

  const takesHelperEnv = (call: ts.CallExpression) =>
    call.arguments.some(
      (argument) =>
        ts.isObjectLiteralExpression(argument) &&
        argument.properties.some(
          (property) =>
            ts.isPropertyAssignment(property) &&
            property.name.getText() === 'env' &&
            ts.isCallExpression(property.initializer) &&
            property.initializer.expression.getText() === 'withoutAiKey',
        ),
    );

  const CHILD_PROCESS = /^(node:)?child_process$/;

  /** `import { ... } from 'node:child_process'`, the one form that is read. */
  const isNamedImport = (node: ts.Node): node is ts.ImportDeclaration => {
    if (!ts.isImportDeclaration(node) || node.importClause?.name) return false;
    const bindings = node.importClause?.namedBindings;
    return (
      node.moduleSpecifier.getText() === "'node:child_process'" &&
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      // `default` is the whole module under another name.
      bindings.elements.every(
        (element) => (element.propertyName ?? element.name).text !== 'default',
      )
    );
  };

  /** Loads the module some other way, so its names cannot be followed. */
  const loadsOtherwise = (node: ts.Node) =>
    ts.isStringLiteralLike(node) &&
    CHILD_PROCESS.test(node.text) &&
    !isNamedImport(node.parent);

  /** Every use of an imported function that starts a process. */
  function processUses(file: string): ts.Identifier[] {
    const all = parsed.get(file) ?? [];
    const functions = new Set(
      all
        .filter(isNamedImport)
        .flatMap((node) =>
          (node.importClause?.namedBindings as ts.NamedImports).elements.filter(
            (element) =>
              SPAWNS.includes((element.propertyName ?? element.name).text),
          ),
        )
        .map((element) => element.name.text),
    );
    return all.filter(
      (node): node is ts.Identifier =>
        ts.isIdentifier(node) &&
        functions.has(node.text) &&
        !ts.isImportSpecifier(node.parent) &&
        // `pattern.exec(line)` is no use of `exec`.
        !(
          (ts.isPropertyAccessExpression(node.parent) ||
            ts.isPropertyAssignment(node.parent)) &&
          node.parent.name === node
        ),
    );
  }

  /** A direct call with the helper's `env`. */
  const isReadable = (use: ts.Identifier) =>
    ts.isCallExpression(use.parent) &&
    use.parent.expression === use &&
    takesHelperEnv(use.parent);

  it('gives every child process its `env` from `withoutAiKey`', () => {
    // Not vacuous: the seam every worker suite uses is among them.
    assert.ok(processUses(WORKER_PROCESS).length > 0);
    assert.ok(mentioning.includes(WORKER_PROCESS));
    assert.deepEqual(
      mentioning.filter(
        (file) =>
          !(file in EXCEPTIONS) &&
          ((parsed.get(file) ?? []).some(loadsOtherwise) ||
            !processUses(file).every(isReadable)),
      ),
      [],
    );
  });

  it('excepts only files that are still there', () => {
    assert.deepEqual(
      Object.keys(EXCEPTIONS).filter((file) => !mentioning.includes(file)),
      [],
    );
  });

  it('starts neither the api nor the worker in its own process', () => {
    const ENTRIES = ['startApi', 'startWorker'];
    assert.deepEqual(
      filesWhere(
        (file) =>
          isTest(file) &&
          identifiers(file).some((name) => ENTRIES.includes(name)),
      ),
      [WORKER_PROCESS],
    );
  });
});

describe('`ai:check`, which is paid', () => {
  const RUNS = /ai:check|ai-check\.[jt]s|src\/ai-check|dist\/ai-check/;

  it('is run by its one script in package.json and by no other', () => {
    const { scripts: own } = JSON.parse(read('package.json'));
    assert.equal(own['ai:check'], 'tsx src/ai-check.ts');
    const rest = read('package.json').replace(/^\s*"ai:check": .*$/m, '');
    assert.doesNotMatch(rest, /ai:check|ai-check/);
  });

  it('is run by no workflow, hook or Docker file', () => {
    const files = [
      ...filesUnder('.github'),
      ...filesUnder('.husky'),
      ...readdirSync(REPO_ROOT).filter((name) =>
        /^(Dockerfile|docker-compose)/.test(name),
      ),
    ];
    assert.ok(files.includes('.husky/pre-commit'));
    assert.ok(files.includes('.github/workflows/ci.yml'));
    assert.deepEqual(
      files.filter((file) => /ai:check|ai-check/.test(read(file))),
      [],
    );
  });

  it('is run by no test, and imported by tests only', () => {
    assert.deepEqual(
      filesWhere((file) =>
        strings(file).some(
          (text) =>
            RUNS.test(text) || (!isTest(file) && /(^|\/)ai-check$/.test(text)),
        ),
      ),
      [],
    );
  });
});
