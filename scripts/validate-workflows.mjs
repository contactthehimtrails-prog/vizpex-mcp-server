#!/usr/bin/env node
/**
 * Validate the GitHub Actions workflows in .github/workflows.
 *
 *   node scripts/validate-workflows.mjs [--json]
 *
 * Checks YAML syntax plus the delivery contract:
 *   - ci.yml runs typecheck/lint/test/build on Node 20 and 22 across
 *     ubuntu-latest, windows-latest and macos-latest, installs FFmpeg and
 *     checks the Python helpers + Remotion typecheck.
 *   - publish.yml triggers on v* tags, verifies the tag matches package.json,
 *     publishes to npm with provenance, builds the .mcpb bundle / plugin / skill
 *     archives and creates a GitHub Release with those artifacts attached.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const json = process.argv.includes('--json');
const failures = [];
const notes = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

function readWorkflow(name) {
  const file = join(ROOT, '.github', 'workflows', name);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    failures.push(`${name}: cannot read (${error.message})`);
    return null;
  }
  try {
    const doc = parse(text);
    if (!doc || typeof doc !== 'object') {
      failures.push(`${name}: YAML document is empty or not an object`);
      return null;
    }
    return doc;
  } catch (error) {
    failures.push(`${name}: YAML parse error (${error.message})`);
    return null;
  }
}

function stepSummary(job) {
  const steps = Array.isArray(job?.steps) ? job.steps : [];
  return steps
    .map((step) => {
      const run = typeof step.run === 'string' ? step.run : '';
      const uses = typeof step.uses === 'string' ? step.uses : '';
      const withBlock = step.with && typeof step.with === 'object' ? JSON.stringify(step.with) : '';
      return `${step.name ?? ''}\n${uses}\n${withBlock}\n${run}`;
    })
    .join('\n');
}

const ci = readWorkflow('ci.yml');
if (ci) {
  const trigger = ci.on ?? ci.true;
  check(Boolean(trigger && (trigger.push || trigger.pull_request || trigger.workflow_dispatch)), 'ci.yml: expected push/pull_request/workflow_dispatch trigger');
  const jobs = ci.jobs && typeof ci.jobs === 'object' ? Object.values(ci.jobs) : [];
  check(jobs.length >= 1, 'ci.yml: no jobs defined');

  const testJob = jobs.find((job) => {
    const matrix = job?.strategy?.matrix;
    return matrix && Array.isArray(matrix.os) && Array.isArray(matrix.node);
  });
  check(Boolean(testJob), 'ci.yml: no matrix job with os and node arrays');
  if (testJob) {
    const matrix = testJob.strategy.matrix;
    for (const os of ['ubuntu-latest', 'windows-latest', 'macos-latest']) {
      check(matrix.os.includes(os), `ci.yml: matrix.os is missing ${os}`);
    }
    for (const node of [20, 22]) {
      check(matrix.node.map(String).includes(String(node)), `ci.yml: matrix.node is missing ${node}`);
    }
    const text = stepSummary(testJob);
    check(/actions\/checkout@/.test(text), 'ci.yml: test job does not check out the repository');
    check(/actions\/setup-node@/.test(text), 'ci.yml: test job does not set up Node');
    check(/actions\/setup-python@/.test(text), 'ci.yml: test job does not set up Python');
    check(/ffmpeg/i.test(text), 'ci.yml: test job does not install FFmpeg');
    check(/npm ci/.test(text), 'ci.yml: test job does not run npm ci');
    check(/npm run typecheck/.test(text), 'ci.yml: test job does not run typecheck');
    check(/npm run lint/.test(text), 'ci.yml: test job does not run lint');
    check(/npm run test/.test(text), 'ci.yml: test job does not run tests');
    check(/npm run build/.test(text), 'ci.yml: test job does not run the build');
    check(/check_python\.py/.test(text), 'ci.yml: test job does not check the Python helpers');
    check(/tsc --noEmit/.test(text), 'ci.yml: test job does not typecheck the Remotion studio');
  }

  const validateJob = jobs.find((job) => job !== testJob && /validate-workflows\.mjs/.test(stepSummary(job)));
  check(Boolean(validateJob), 'ci.yml: no job validating the workflow YAML files');
  notes.push(`ci.yml: ${jobs.length} job(s), matrix Node ${testJob?.strategy?.matrix?.node?.join('/')} on ${testJob?.strategy?.matrix?.os?.join(', ')}`);
}

const publish = readWorkflow('publish.yml');
if (publish) {
  const trigger = publish.on ?? publish.true;
  const tags = trigger?.push?.tags;
  check(Array.isArray(tags) && tags.some((tag) => String(tag).includes('v*')), 'publish.yml: expected push.tags to include v*');
  const perms = publish.permissions ?? {};
  const jobList = publish.jobs && typeof publish.jobs === 'object' ? Object.entries(publish.jobs) : [];
  check(jobList.length >= 1, 'publish.yml: no jobs defined');
  const publishJobEntry = jobList.find(([, job]) => /npm publish/.test(stepSummary(job)));
  check(Boolean(publishJobEntry), 'publish.yml: no job runs npm publish');
  if (publishJobEntry) {
    const [, job] = publishJobEntry;
    const jobPerms = job.permissions ?? {};
    const contents = jobPerms.contents ?? perms.contents;
    const idToken = jobPerms['id-token'] ?? perms['id-token'];
    check(contents === 'write', 'publish.yml: publish job needs contents: write (GitHub Release)');
    check(idToken === 'write', 'publish.yml: publish job needs id-token: write (npm provenance)');
    const text = stepSummary(job);
    check(/actions\/checkout@/.test(text), 'publish.yml: publish job does not check out the repository');
    check(/actions\/setup-node@/.test(text), 'publish.yml: publish job does not set up Node');
    check(/registry-url"?\s*:\s*"?https:\/\/registry\.npmjs\.org/.test(text), 'publish.yml: setup-node must configure registry-url https://registry.npmjs.org');
    check(/npm ci/.test(text), 'publish.yml: publish job does not run npm ci');
    check(/npm run test/.test(text), 'publish.yml: publish job does not run tests before publishing');
    check(/npm publish --provenance --access public/.test(text), 'publish.yml: npm publish must use --provenance --access public');
    check(/NPM_TOKEN/.test(text), 'publish.yml: npm publish must read NODE_AUTH_TOKEN from secrets.NPM_TOKEN');
    const buildsBundle = /build:mcpb/.test(text) || /npm run build:artifacts/.test(text);
    check(buildsBundle, 'publish.yml: publish job does not build the .mcpb bundle');
    check(/build:plugin/.test(text) || /npm run build:artifacts/.test(text), 'publish.yml: publish job does not build the plugin/skill archives');
    check(/gh release create/.test(text), 'publish.yml: publish job does not create a GitHub Release');
    check(/\.mcpb/.test(text), 'publish.yml: GitHub Release does not attach the .mcpb bundle');
    check(/vizpex-editor-skill-/.test(text), 'publish.yml: GitHub Release does not attach the Agent Skill archive');
    check(/package\.json/.test(text) && /GITHUB_REF_NAME/.test(text), 'publish.yml: publish job does not verify the tag against package.json');
  }
  notes.push(`publish.yml: ${jobList.length} job(s), tag triggers ${JSON.stringify(tags)}`);
}

if (json) {
  process.stdout.write(`${JSON.stringify({ ok: failures.length === 0, failures, notes }, null, 2)}\n`);
} else {
  for (const note of notes) process.stdout.write(`• ${note}\n`);
  if (failures.length === 0) process.stdout.write('Workflow validation passed.\n');
  else for (const failure of failures) process.stderr.write(`✗ ${failure}\n`);
}
process.exit(failures.length === 0 ? 0 : 1);
