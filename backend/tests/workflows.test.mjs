/**
 * What the GitHub workflows promise, read out of the files themselves (27 Dec 2026).
 *
 * WHY
 *   A workflow has no compiler and no reviewer. A cron line with no job behind
 *   it falls through to `reconcile` and goes green; a job nobody put on the
 *   timetable simply never runs - which is how the admin's Saturday mail went
 *   missing for three months with every light on the board green. And the
 *   deploy's one `if` decided whose code goes live by the NAME of a branch.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '../..');
const text = (name) => fs.readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8');

describe('the timetable and the jobs agree', () => {
  const { JOBS } = require('../controllers/jobsController');
  const yml = text('scheduled-jobs.yml');
  const crons = [...yml.matchAll(/^\s+- cron: '([^']+)'/gm)].map((m) => m[1]);
  const branches = Object.fromEntries([...yml.matchAll(/github\.event\.schedule \}\}" = "([^"]+)" \]; then\s+echo "name=([\w-]+)"/g)].map((m) => [m[1], m[2]]));
  // The one the `else` answers for, named here so a new line cannot hide in it.
  const DEFAULT = '15 */2 * * *';

  it('every line of the timetable names its own job', () => {
    expect(crons.length).toBeGreaterThan(9);
    expect(crons.filter((c) => c !== DEFAULT && !branches[c])).toEqual([]);
  });

  it('every job it names exists on the server', () => {
    expect(Object.values(branches).filter((name) => !JOBS[name])).toEqual([]);
  });

  it('every job offered for a run by hand exists on the server', () => {
    const offered = yml.match(/options: \[([^\]]+)\]/)[1].split(',').map((s) => s.trim());
    expect(offered.filter((name) => !JOBS[name])).toEqual([]);
  });

  it('sends the admin the week on Saturday, 8 in the morning in Jaipur', () => {
    expect(branches['30 2 * * 6']).toBe('weekly-digest');
    expect(crons.filter((c) => branches[c] === 'weekly-digest')).toHaveLength(1);
  });

  it('is the only timetable on the box, so nothing is sent twice', () => {
    expect(fs.readFileSync(path.join(ROOT, 'deploy/compose.yml'), 'utf8')).toMatch(/USE_EXTERNAL_CRON: "true"/);
  });
});

describe('whose code goes live', () => {
  // GitHub's expression is JavaScript once `inputs` and `github` exist. Enough
  // of it is, at least, for this one condition.
  const condition = text('deploy.yml').match(/ {2}build:[\s\S]*?\n {4}if: (?:>-\s*)?\$\{\{([\s\S]*?)\}\}/)[1].replace(/\s+/g, ' ');
  const builds = (github, inputs = {}) => {
    const g = { repository: 'owner/shop', ...github, event: { workflow_run: {}, ...github.event } };
    // eslint-disable-next-line no-new-func
    return Boolean(new Function('github', 'inputs', `return (${condition.replace(/ == /g, ' === ')});`)(g, inputs));
  };
  const run = (over) => ({
    event_name: 'workflow_run',
    event: { workflow_run: { conclusion: 'success', event: 'push', head_branch: 'main', head_repository: { full_name: 'owner/shop' }, ...over } },
  });

  it('a push to our main whose tests passed', () => {
    expect(builds(run())).toBe(true);
    expect(builds(run({ conclusion: 'failure' }))).toBe(false);
  });

  it("never a stranger's pull request, whatever their branch is called", () => {
    expect(builds(run({ event: 'pull_request', head_repository: { full_name: 'stranger/shop' } }))).toBe(false);
    expect(builds(run({ head_repository: { full_name: 'stranger/shop' } }))).toBe(false);
  });

  it('never a pull request of our own either, nor another branch', () => {
    expect(builds(run({ event: 'pull_request' }))).toBe(false);
    expect(builds(run({ head_branch: 'try-something' }))).toBe(false);
  });

  it('a run by hand builds, unless it names an image that already exists', () => {
    expect(builds({ event_name: 'workflow_dispatch' }, { tag: '' })).toBe(true);
    expect(builds({ event_name: 'workflow_dispatch' }, { tag: 'abc' })).toBe(false);
  });
});

describe('the nightly backup proves it can be opened', () => {
  const step = text('backup.yml').match(/- name: encrypt[\s\S]*?run: \|\n([\s\S]*?)\n\n/)[1].replace(/^ {10}/gm, '');
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-'));
    fs.mkdirSync(path.join(dir, 'backup'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  // The step as GitHub runs it (`bash -e`), on a made-up export.
  const encrypt = ({ files, script = step }) => {
    for (const f of files) fs.writeFileSync(path.join(dir, 'backup', f), '[]');
    spawnSync('tar', ['czf', 'backup.tar.gz', 'backup'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'step.sh'), script);
    return spawnSync('bash', ['-e', 'step.sh'], { cwd: dir, env: { ...process.env, PASS: 'made up words' }, encoding: 'utf8' }).status;
  };
  const three = ['orders.json', 'users.json', 'sellers.json'];

  it('passes on a good one, and leaves only the encrypted copy', () => {
    expect(encrypt({ files: three })).toBe(0);
    expect(fs.existsSync(path.join(dir, 'backup.tar.gz.enc'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'backup.tar.gz'))).toBe(false);
  });

  it('fails when the file cannot be decrypted', () => {
    // The upload got damaged between the two commands.
    expect(encrypt({ files: three, script: step.replace('ls -l backup.tar.gz.enc', 'echo damaged > backup.tar.gz.enc') })).not.toBe(0);
  });

  it('fails when what comes back is not a whole export', () => {
    expect(encrypt({ files: ['orders.json'] })).not.toBe(0);
  });
});

// Each run starts a handful of real shells, which takes seconds beside the rest of the suite.
describe('the nightly export says nothing about the shop in a public log', { timeout: 30000 }, () => {
  const step = text('backup.yml').match(/- name: export every collection[\s\S]*?run: \|\n([\s\S]*?)\n\n/)[1].replace(/^ {10}/gm, '');
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-'));
    fs.mkdirSync(path.join(dir, 'bin'));
    const tool = (name, body) => fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    // ssh runs its last argument "on the box"; docker runs it "in the container".
    tool('ssh', 'exec bash -c "${@: -1}"');
    tool('docker', 'while [ "$1" != sh ]; do shift; done; exec "$@"');
    // The export as backupDb.js prints it, and how it fails.
    tool('node', `out="\${@: -1}"
      if [ -f ${dir}/empty ]; then echo "0 documents from shopmaster_prod"; echo "0 documents exported - host cluster0.secret.mongodb.net" >&2; exit 1; fi
      mkdir -p "$out"; for f in orders users sellers; do echo '[]' > "$out/$f.json"; echo "$f 4321"; done
      echo "12963 documents from shopmaster_prod -> $out"`);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = () => {
    fs.writeFileSync(path.join(dir, 'step.sh'), step.replaceAll('/tmp', dir).replaceAll('/srv/shopmaster', dir));
    const r = spawnSync('bash', ['-e', 'step.sh'], { cwd: dir, env: { ...process.env, HOST: 'box', KEY: 'k', PATH: `${dir}/bin:${process.env.PATH}` }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const PRIVATE = /4321|12963|shopmaster_prod|mongodb\.net/;

  it('a good one: "backup ok" and its size, no counts and no database name', () => {
    const r = run();
    expect(r.out).not.toMatch(PRIVATE);
    expect(r.out).toMatch(/backup ok, \d+ bytes/);
    expect(r.code).toBe(0);
  });

  it('an empty one still turns the run red, and says where the reason is', () => {
    fs.writeFileSync(path.join(dir, 'empty'), '');
    const r = run();
    expect(r.code).not.toBe(0);
    expect(r.out).not.toMatch(PRIVATE);
    expect(r.out).toMatch(/backup\.err/);
  });
});

/*
 * The Caddyfile has no test runner here, so this only holds the two settings in
 * place; the behaviour itself was run against a real Caddy 2.11.9 (27 Dec 2026).
 */
describe('a deploy does not drop the calls made while the API restarts', () => {
  const caddy = fs.readFileSync(path.join(ROOT, 'deploy/Caddyfile'), 'utf8').replace(/^\s*#.*$/gm, '');
  const block = (name) => caddy.match(new RegExp(`\\n\\thandle ${name} \\{([\\s\\S]*?)\\n\\t\\}`))[1];

  it.each(['/api/\\*', '/sitemap\\.xml'])('%s waits for the new container', (name) => {
    expect(block(name)).toMatch(/lb_try_duration 15s/);
  });

  it('and never sends a checkout or a refund twice', () => {
    // lb_retry_match is the only way to make Caddy repeat a POST that arrived.
    expect(caddy).not.toMatch(/lb_retry_match/);
  });
});
