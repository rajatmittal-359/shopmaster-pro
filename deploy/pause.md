# Pause the box, start it again, or leave AWS for good

Written 20 Sep 2026, corrected 27 Dec 2026. **Never tried yet**: the first real
pause is the test, so do it on a quiet Sunday morning and tick the steps.

Rajat: "ho sakta hai thode mahine payment karoon, fir 1 mahine band, fir agle
mahine chalu."

| You want | Do | Cost while it is off |
|---|---|---|
| Closed for some weeks, then back | Part 1, later Part 2 | about ₹5 per GB of snapshot a month (often ₹30-60) |
| No AWS any more | Part 1 without the snapshot, then Part 3 | ₹0 |
| The bill is running away | Part 4 | - |

What lives where: the database is Atlas, the pictures are Cloudinary, the code is
GitHub, the box's env file has a copy in `private/` on the laptop. The box itself
holds nothing that cannot be rebuilt.

## Part 0: once, before the first pause (15 minutes)

1. `deploy/back-soon/` must be on GitHub `main` (it is the page visitors will see).
2. Render → static site `shopmaster-pro` → **Resume**, then Settings:
   Root Directory empty, Build Command empty, Publish Directory `deploy/back-soon`.
   Redirects/Rewrites → add: Source `/*`, Destination `/index.html`, Action **Rewrite**
   (old links then show the notice, not an error).
3. Same site → Custom Domains: `www.shopmasterpro.in` and `shopmasterpro.in` must be
   in the list. Two domains are free on the Hobby plan.
4. Open its `*.onrender.com` address: the "We are closed for a short while" page must show.
   It costs nothing and changes nothing on the live site, because DNS still points at the box.

## Part 1: pause (30 minutes)

**A. Finish the business first**

1. Admin → Orders: no order waiting to be packed, picked up or delivered; no open
   return or refund; no seller payout due. While the box is off, courier and payment
   messages have nowhere to land.
2. Tell the sellers the date.

**B. Take the last backup** (the nightly backup runs *on the box*, so it stops too)

3. GitHub → Actions → **daily backup** → Run workflow → wait for green → open the run →
   download `db-backup-<date>` → keep it in `private/backups/`.
   GitHub deletes these files after 90 days, so the download matters.
4. Check that `BACKUP_PASSPHRASE` is in your password manager. Without it the file cannot be opened.

**C. Switch the visitors over**

5. Hostinger → DNS: delete `A www`, add `CNAME www` → `shopmaster-pro.onrender.com`;
   change `A @` → `216.24.57.1`. Leave every mail record alone. Keep TTL 300.
6. After 10 minutes open `https://www.shopmasterpro.in` on the phone: the notice shows, with the lock.
   Do not go on until it does.

**D. Stop what would fail every hour**

7. GitHub → Actions → open each of **scheduled jobs**, **daily backup**, **health**, **deploy** →
   "..." → **Disable workflow**.
8. Razorpay → Webhooks → our webhook → **Disabled**. (Razorpay does this itself after 24 hours of failures.)
9. Merchant Center → pause the product feed, and pause any running ads.

**E. Switch the box off**

10. Lightsail → `shopmaster-prod` → **Snapshots** → Create snapshot → name
    `shopmaster-prod-<date>` → wait until it is ready. ($0.05 per GB a month.)
11. Lightsail → `shopmaster-prod` → **Delete**. Stop is not enough: a stopped box is billed in full.
12. Lightsail → Networking → the static IP → **Delete**. Left alone it costs $0.005 an hour,
    about ₹10 a day or ₹300 a month.
13. Next day: Billing → Bills. Only the snapshot may still grow.

Keep the UPI mandate. It pays only what was used, and an unpaid bill blocks the account.

**If the pause is longer than 3 weeks:** Atlas puts a free database to sleep after 30 days without
a connection (one of its own pages still says 60). The data stays. Open the cluster in Atlas once
every 3 weeks, or press **Resume** there before Part 2. Google also drops pages from search after some
weeks of a closed notice; they come back slowly after opening.

## Part 2: start again (30 minutes)

1. Atlas → `shopmaster-prod`: if it says Paused, press **Resume** and wait.
2. Lightsail → Snapshots → the latest → **Create new instance** → Mumbai, the $12 plan → name `shopmaster-prod`.
   (Without a snapshot: Ubuntu 24.04, run `bootstrap.sh`, copy the env files from `private/`.)
3. Networking → **Create static IP** → attach it. Firewall: 22, 80, 443.
4. GitHub → Settings → Secrets → `LIGHTSAIL_HOST` = the new IP.
5. Atlas → Network Access → replace the old box IP with the new one. Until this is done the site cannot read the database.
6. Hostinger → DNS: delete `CNAME www`, add `A www` → new IP; change `A @` → new IP.
7. GitHub → Actions → **Enable** the four workflows → **deploy** → Run workflow.
8. If the lock is missing after 10 minutes: on the box, `docker compose restart caddy` (this happened on 20 Sep).
9. Check `https://www.shopmasterpro.in/api/health` → `"ok":true` and `"db":"up"`.
10. Razorpay webhook → **Enabled**. Merchant Center feed on. Place one small real order and refund it.
11. Render → suspend the notice site again.

## Part 3: leave AWS for good

Do Part 1 first, without step 10 (no snapshot). A snapshot is of no use outside AWS as far as its own pages say.

1. **Open the backup before deleting anything.** Restore the downloaded file into a test database
   (`.github/workflows/backup.yml`, "RESTORE") and compare the number of orders and users with the live one.
   As of 26 Dec 2026 no restore is on record.
2. Check that the copy of the box's env files in `private/` is complete: `api.env` **and** `web.env`.
   On 27 Dec only `api.env.prod` was seen there; the `web.env` values must be copied off the box first.
3. Lightsail → every region → Instances, Snapshots (manual and automatic), Static IPs, Disks,
   Load balancers, Buckets: all empty.
4. Billing → Bills, one month later: ₹0. Pay the last bill first.
5. Only then, if you want: Account → **Close account**. It can be reopened for 90 days. After that everything
   in it is deleted, and the same email can never open another AWS account unless you change the account's email before closing.
   An empty account costs nothing, so leaving it open is fine too.
6. Now the UPI mandate may be cancelled.

**Where the shop goes then** (checked 26 Dec 2026): no free host is always on, allows a shop and is big enough.
Free = the notice page only. The next cheapest real homes are a Hostinger VPS (₹599 a month, but 24 months paid
at once: ₹14,376 + GST) and DigitalOcean (2 GB, $12 a month). The same Docker files run on both; Part 2 from step 3 applies.

## Part 4: the bill is running away

The Budget mails at 50 / 80 / 100 % of $15. The box alone is about $12 + tax, so 100 % is not yet a problem. A jump past it is.

1. Billing → **Bills** → this month by service. Normal is Lightsail only. Anything else is the culprit: delete that resource.
2. Still climbing: Part 1 C and E (visitors to the notice, snapshot, delete the box, delete the IP).
3. Everything off: Account → **Close account**. What was used until then is still billed.

Never cancel the UPI mandate to "stop" AWS. The bill keeps growing and the account gets blocked. Delete the resource.

## Sources (read 27 Dec 2026)

Lightsail billing FAQ and pricing page · AWS "Close an account" · Render docs: static sites, custom domains, other DNS ·
Atlas docs: free cluster limits, pause a cluster · Razorpay docs: webhook FAQs.
