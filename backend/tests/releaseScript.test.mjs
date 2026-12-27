/**
 * deploy/release.sh, run for real against a pretend `docker` (27 Dec 2026).
 *
 * WHY A SHELL SCRIPT HAS A TEST
 *   It is the only code that stands between a bad build and a dead shop, and it
 *   is only ever exercised on the day something is already wrong. Reading it
 *   found nothing for three months; running it found four faults in an hour:
 *     1. `rollback` after a release that passed health went back to itself
 *     2. an API that never became healthy ended the script BEFORE its own
 *        automatic rollback, because compose reports that as an error
 *     3. a failed image pull left the box's .env naming a tag it never ran
 *     4. `docker image prune` never removes a tagged image, and every release
 *        is tagged, so the disk only ever filled
 *
 * The pretend docker keeps its state in files, and the tag's NAME says how that
 * release behaves (badapi, badweb, nopull). Nothing here touches a real one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const SCRIPT = path.resolve(import.meta.dirname, '../../deploy/release.sh');
const API = 'ghcr.io/rajatmittal-359/shopmaster-pro-api';
const WEB = 'ghcr.io/rajatmittal-359/shopmaster-pro-web';

const DOCKER = `#!/bin/bash
echo "$*" >> calls
tag=$(grep '^TAG=' .env | cut -d= -f2)
case "$*" in
  "compose pull"*) case "$tag" in nopull*) echo "manifest unknown" >&2; exit 1;; esac;;
  "compose up"*)
    case "$tag" in badapi*) echo "dependency failed to start: container shopmaster-api-1 is unhealthy" >&2; exit 1;; esac
    echo "$tag" > running;;
  "compose exec"*validate*) [ ! -f caddy-invalid ];;
  "compose exec"*reload*) [ ! -f caddy-admin-off ] && [ ! -f caddy-refuses ];;
  "compose exec"*2019*) [ ! -f caddy-admin-off ];;
  "compose restart"*caddy) rm -f caddy-admin-off;;
  inspect*web*) case "$(cat running)" in badweb*) echo unhealthy;; *) echo healthy;; esac;;
  inspect*) echo healthy;;
  "image ls"*) cat images;;
  "image rm"*) [ ! -f rm-fails ] || { echo "conflict" >&2; exit 1; }; shift 2; for i in "$@"; do grep -vxF "$i" images > images.new; mv images.new images; done;;
  *logs*) echo "api-1  | Email sent: asha@example.com"; echo "api-1  | Reconciled SMP-1042: shipped" >&2;;
  "ps "*) cat in-use 2>/dev/null || true;;
esac
`;

// One release is a hundred small processes when it waits for health and fails.
vi.setConfig({ testTimeout: 30000 });

let box;
const file = (name) => path.join(box, name);
const read = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8').trim() : null);
const write = (name, text, mode) => fs.writeFileSync(file(name), text, mode ? { mode } : undefined);
const tagOnBox = () => read('.env').match(/^TAG=(.*)$/m)[1];
const images = () => read('images').split('\n').filter(Boolean);
const both = (...tags) => tags.flatMap((t) => [`${API}:${t}`, `${WEB}:${t}`]);

const release = (arg) => {
  const r = spawnSync('bash', [file('release.sh'), arg], { env: { ...process.env, PATH: `${file('bin')}:${process.env.PATH}` }, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

beforeEach(() => {
  box = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  fs.mkdirSync(file('bin'));
  fs.copyFileSync(SCRIPT, file('release.sh'));
  write('bin/docker', DOCKER, 0o755);
  write('bin/sleep', '#!/bin/bash\nexit 0\n', 0o755);
  // The box runs GNU sed; a Mac's wants an argument after -i.
  if (process.platform === 'darwin') write('bin/sed', '#!/bin/bash\nif [ "$1" = -i ]; then shift; exec /usr/bin/sed -i "" "$@"; fi\nexec /usr/bin/sed "$@"\n', 0o755);
  // A box as it stands today: v1 live, and no record of anything before it.
  write('.env', 'TAG=v1\nSITE_HOST=shop.test\n');
  write('.last_good', 'v1\n');
  write('running', 'v1\n');
  write('images', `${both('v1').join('\n')}\ncaddy:2-alpine\n`);
});
afterEach(() => fs.rmSync(box, { recursive: true, force: true }));

describe('a release that works', () => {
  it('goes live and is remembered', () => {
    const r = release('v2');
    expect(r.code).toBe(0);
    expect(read('running')).toBe('v2');
    expect(read('.last_good')).toBe('v2');
    expect(read('.env')).toContain('SITE_HOST=shop.test');
  });
});

describe('rollback by hand', () => {
  it('leaves a release that passed health but is broken, for the one before it', () => {
    release('v2');
    const r = release('rollback');
    expect(r.code).toBe(0);
    expect(read('running')).toBe('v1');
    expect(tagOnBox()).toBe('v1');
  });

  it('does not lose the way back when the same tag is released twice', () => {
    release('v2');
    release('v2');
    release('rollback');
    expect(read('running')).toBe('v1');
  });

  it('never goes forward again to the release it just left', () => {
    release('v2');
    release('rollback');
    const again = release('rollback');
    expect(again.code).toBe(1);
    expect(again.out).toMatch(/no earlier release/);
    expect(read('running')).toBe('v1');
  });

  it('goes from a release that never passed to the last good one, and keeps the one before that', () => {
    release('v2');
    write('.env', 'TAG=half-done\n'); // a release cut off in the middle
    expect(release('rollback').code).toBe(0);
    expect(read('running')).toBe('v2');
    expect(release('rollback').code).toBe(0);
    expect(read('running')).toBe('v1');
  });

  it('works while the registry is unreachable - the image is still on the box', () => {
    release('v2');
    write('.last_good', 'v2\n');
    write('.prev_good', 'nopull-v1\n');
    const r = release('rollback');
    expect(r.code).toBe(0);
    expect(read('running')).toBe('nopull-v1');
  });
});

describe('a release that does not work', () => {
  it('goes back by itself when the API never becomes healthy', () => {
    const r = release('badapi');
    expect(r.code).toBe(1); // the Actions run must still turn red
    expect(r.out).toMatch(/rolling back to v1/);
    expect(r.out).toMatch(/back on v1/);
    expect(tagOnBox()).toBe('v1');
    expect(read('.last_good')).toBe('v1');
  });

  it('goes back by itself when the site never becomes healthy', () => {
    const r = release('badweb');
    expect(r.code).toBe(1);
    expect(read('running')).toBe('v1');
    expect(tagOnBox()).toBe('v1');
  });

  it('says so when the way back is broken too, and still ends red', () => {
    write('.last_good', 'badapi-old\n');
    const r = release('badapi');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/rollback also unhealthy/);
  });

  it('keeps the container logs on the box - what it prints is a public page', () => {
    const r = release('badapi');
    expect(r.out).not.toMatch(/asha@example\.com|SMP-1042/);
    expect(r.out).toContain('last-failure.log');
    expect(read('last-failure.log')).toMatch(/asha@example\.com[\s\S]*SMP-1042/);
    // Mail addresses in it: for the owner of the box, nobody else on it.
    expect(fs.statSync(file('last-failure.log')).mode & 0o777).toBe(0o600);
  });

  it('changes nothing when the images cannot be pulled', () => {
    const r = release('nopull');
    expect(r.code).toBe(1);
    expect(tagOnBox()).toBe('v1');
    expect(read('running')).toBe('v1');
    expect(read('calls')).not.toMatch(/compose up/);
  });
});

describe('Caddy picks up a changed Caddyfile', () => {
  it('reloads through its admin endpoint, without a restart', () => {
    const r = release('v2');
    expect(r.out).toMatch(/caddy reloaded/);
    expect(read('calls')).not.toMatch(/compose restart/);
  });

  it('restarts it once when the running Caddy still has the endpoint off', () => {
    write('caddy-admin-off', '');
    expect(release('v2').out).toMatch(/caddy restarted/);
    expect(release('v3').out).toMatch(/caddy reloaded/);
    expect(read('calls').match(/compose restart/g)).toHaveLength(1);
  });

  it('never restarts into a file that does not parse, or one Caddy itself refused', () => {
    write('caddy-admin-off', '');
    write('caddy-invalid', '');
    release('v2');
    fs.rmSync(file('caddy-admin-off'));
    fs.rmSync(file('caddy-invalid'));
    write('caddy-refuses', '');
    release('v3');
    expect(read('calls')).not.toMatch(/compose restart/);
  });
});

describe('old images leave the disk', () => {
  it('keeps the running release and the one before it, nothing older', () => {
    release('v2');
    write('images', `${both('v3', 'v2', 'v1', 'v0', 'latest').join('\n')}\ncaddy:2-alpine\nmongo:7\n`);
    release('v3');
    expect(images()).toEqual([...both('v3', 'v2'), 'caddy:2-alpine', 'mongo:7']);
  });

  it('never asks for an image a container is using', () => {
    write('images', `${both('v2', 'v1', 'v0').join('\n')}\n`);
    write('in-use', `${API}:v0\n`);
    release('v2');
    expect(images()).toContain(`${API}:v0`);
    expect(images()).not.toContain(`${WEB}:v0`);
  });

  it('takes a bounded bite, so a first clean-up of a full disk cannot outlast the deploy', () => {
    const old = Array.from({ length: 60 }, (_, i) => `old${i}`);
    write('images', `${both('v2', 'v1', ...old).join('\n')}\n`);
    release('v2');
    const left = images().length;
    expect(left).toBeLessThan(124);
    expect(left).toBeGreaterThan(4);
  });

  it('cannot fail a release that is already live', () => {
    write('images', `${both('v2', 'v1', 'v0').join('\n')}\n`);
    write('rm-fails', '');
    const r = release('v2');
    expect(r.code).toBe(0);
    expect(read('.last_good')).toBe('v2');
  });

  it('removes nothing when a release failed', () => {
    write('images', `${both('badweb', 'v1', 'v0').join('\n')}\n`);
    release('badweb');
    expect(images()).toHaveLength(6);
  });
});
