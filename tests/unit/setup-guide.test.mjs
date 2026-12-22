import test from 'node:test';
import assert from 'node:assert/strict';
import { SETUP_STEP_IDS as ids } from '../../client/web/modules/setup-paths.js';
import { SETUP_STEPS as steps } from '../../client/web/modules/setup-guide-data.js';
import { normalizeSetupData } from '../../client/web/modules/setup-progress.js';
import { computeSetupChecks } from '../../client/web/modules/setup-checks.js';

test('explicitly saved completion survives older or partial progress', () => {
  const steps = Object.fromEntries(ids.filter((id) => id !== 'model').map((id) => [id, true]));
  steps.proxy = true;
  assert.equal(normalizeSetupData({ completed: true, steps }).completed, true);
});

test('setup does not treat publish permission as evidence of OCR or administrator readiness', () => {
  const checks = computeSetupChecks({ info: { tokenFileExists: true },
    health: { database: 'ok', desktopExecutor: { status: 'degraded' }, wechatAgent: {} },
    status: { control: { publishMode: 'PREPARE_ONLY' } }, config: { desktopExecutor: { enabled: true } },
    executor: { embedded: true, health: { adminPrivilege: false, ocrAvailable: false, wechatVersion: '4.1.15.13' },
      status: { running: true, loggedIn: true, interactive: true, locked: false }, declaredVersion: '4.1.10.27' }, errors: [] });
  assert.equal(checks.find((item) => item.id === 'desktop-input').tone, 'fail');
  assert.equal(checks.find((item) => item.id === 'desktop-version').tone, 'warn');
  assert.equal(checks.find((item) => item.id === 'desktop-session').tone, 'ok');
  assert.equal(checks.some((item) => item.id === 'proxy'), false);
});

test('guide uses owner-supplied identity and EXE launch flow', () => {
  assert.equal(steps.length, 6);
  assert.equal(/wxid_1a7|FengWo|Fake-IP|Clash|desktop\\server\.py --/.test(JSON.stringify(steps)), false);
  assert.ok(steps.find((step) => step.id === 'executor'));
  assert.equal(steps.some((step) => step.id === 'firstpost'), false);
});
