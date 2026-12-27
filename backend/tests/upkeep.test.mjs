/**
 * deploy/upkeep.sh, run for real into a pretend root folder (27 Dec 2026).
 *
 * The box had installed its security updates for 91 days and never restarted,
 * so none of the kernel ones were in use; and nothing ever removed an old page
 * from the site's cache. The nightly clean-up deletes files by itself, so what
 * it deletes is tried here, not read.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const SCRIPT = path.resolve(import.meta.dirname, '../../deploy/upkeep.sh');
let root;
const at = (...p) => path.join(root, ...p);
const text = (p) => fs.readFileSync(at(p), 'utf8');
const run = () => spawnSync('bash', [SCRIPT], { env: { ...process.env, ROOT: root, USER: 'ubuntu', PATH: `${at('bin')}:${process.env.PATH}` }, encoding: 'utf8' });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'upkeep-'));
  fs.mkdirSync(at('bin'));
  fs.writeFileSync(at('bin/sudo'), '#!/bin/bash\nexec "$@"\n', { mode: 0o755 });
  fs.writeFileSync(at('bin/systemctl'), `#!/bin/bash\necho "$*" >> "${at('systemctl')}"\n`, { mode: 0o755 });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the box looks after itself', () => {
  it('can be run again and again with the same result', () => {
    expect(run().status).toBe(0);
    const first = text('etc/cron.d/shopmaster');
    expect(run().status).toBe(0);
    expect(text('etc/cron.d/shopmaster')).toBe(first);
  });

  it('restarts itself at night when an update asks for it', () => {
    run();
    const apt = text('etc/apt/apt.conf.d/52shopmaster');
    expect(apt).toContain('Unattended-Upgrade::Automatic-Reboot "true";');
    expect(apt).toContain('Unattended-Upgrade::Automatic-Reboot-Time "20:30";'); // 02:00 in Jaipur
  });

  it('clears pages nobody made again for a week, and nothing else', () => {
    run();
    const line = text('etc/cron.d/shopmaster').split('\n').find((l) => l.includes(' find '));
    expect(line).toMatch(/^0 20 \* \* \* ubuntu /);

    const old = new Date(Date.now() - 9 * 86400e3);
    const put = (p, when) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), 'x'); if (when) fs.utimesSync(at(p), when, when); };
    const box = 'srv/shopmaster';
    const gone = [`${box}/cache/v2/pages/APP_PAGE/a/old.html`, `${box}/cache/v2/next/fetch-cache/old`];
    const kept = [`${box}/cache/v2/pages/APP_PAGE/a/new.html`, `${box}/cache/v2/next/images/k/old.webp`, `${box}/env/api.env`, `${box}/.env`, `${box}/release.sh`];
    gone.forEach((p) => put(p, old));
    kept.forEach((p) => put(p, p.endsWith('new.html') ? null : old));

    const cmd = line.replace(/^0 20 \* \* \* ubuntu /, '').replaceAll('/srv/shopmaster', at(box));
    expect(spawnSync('sh', ['-c', cmd]).status).toBe(0);
    expect(gone.filter((p) => fs.existsSync(at(p)))).toEqual([]);
    expect(kept.filter((p) => !fs.existsSync(at(p)))).toEqual([]);
  });

  it('is part of setting up a new box', () => {
    expect(fs.readFileSync(path.resolve(SCRIPT, '../bootstrap.sh'), 'utf8')).toMatch(/upkeep\.sh" \| bash/);
  });
});
