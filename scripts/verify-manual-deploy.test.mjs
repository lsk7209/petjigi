import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
test('the legacy Vercel workflow runs only with affirmative dispatch from main', () => {
  const triggers = workflow.match(/^on:\n([\s\S]*?)^permissions:/m)?.[1];
  assert.ok(triggers);
  assert.deepEqual(triggers.match(/^  \w+:/gm), ['  workflow_dispatch:']);
  assert.match(triggers, /confirmation:[\s\S]*?required: true/);
  assert.match(workflow, /jobs:\n  deploy:\n    if:.*github\.event_name == 'workflow_dispatch'.*github\.ref == 'refs\/heads\/main'.*inputs\.confirmation == 'DEPLOY_PETJIGI_VERCEL'/);
});
