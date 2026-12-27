# The new front end — what we are building, and why

**Decided:** 7 September 2026
**Stack:** Next.js 16.3.4 · React 19.2.8 · Tailwind v4 · shadcn/ui (Base UI, Nova) · JavaScript
**Lives in:** `web/` — `frontend/` keeps serving the site until cutover

This document is the decision record. It is written so that building each page
is a matter of following it, not re-arguing it. Everything below is either
measured from this codebase, quoted from a primary source, or marked as a
judgement call.

---

## 1. Why we are doing this at all

One sentence: **Google Merchant Center will not read structured data that
JavaScript creates.**

Google's own words, from [Set up structured data for Merchant
Center](https://support.google.com/merchants/answer/7331077):

> "Structured data markup must be present in the HTML returned from the web
> server. The structured data markup **can't be generated with JavaScript**
> after the page has loaded."

Googlebot-for-Search *does* render JavaScript, so the same markup can be visible
to Search and invisible to Shopping. That is the trap the shop is in today.

And the AI crawlers are worse. Vercel + MERJ instrumented real traffic and found
**GPTBot, ClaudeBot, PerplexityBot and Meta's crawler execute no JavaScript at
all** — GPTBot fetches JS files 11.5% of the time and never runs them. Only
Googlebot and AppleBot render. So a client-rendered product page gives ChatGPT
and Claude an empty `<div id="root">` and nothing else.

*(That study is from late 2024 and has not been re-run at the same scale. 2026
re-tests by EdgeComet and Wislr reach the same conclusion on smaller samples.
Direction: solid. Dates: stale.)*

**So: the nine public pages get server-rendered HTML. That is the whole point.**
The thirty private pages stay client-side, which is correct anyway — the auth
token lives in `localStorage` and no server can read it.

---

## 2. What is wrong today, measured

Found in this repo, not assumed:

| | Fault | Consequence |
|---|---|---|
| 🔴 | **Sorting is a lie.** `routes/productRoutes.js` hard-codes `.sort({createdAt:-1})` and takes no sort param. `HomePage.jsx:136` then re-sorts *only the current page*. | "Price: low to high" shows the cheapest of 12, not the cheapest of 51 |
| 🔴 | **No delivery date anywhere.** `utils/shipping.js` has `getDeliveryOptions()` but no public endpoint exposes it | All seven Indian jewellery sites we studied show a pincode delivery check above the fold. We have the data and hide it |
| 🔴 | **Feed is missing `color`, `gender`, `age_group`** — required by Google for free listings in category 166, which is where jewellery sits | 17 products sitting in "Under review" |
| 🟡 | **`/` is a redirect to `/shop`.** There is no home page | The strongest page on most sites does not exist here. Search Console's "Page with redirect: 2" is partly this |
| 🟡 | Product page has no breadcrumbs, no related products, no sticky mobile buy bar | All seven competitors have all three |
| 🟢 | Product page bones are sound — gallery with the video first, name, rating, price, quantity, trust, description, reviews | Structure survives; presentation changes |
| 🟢 | UI kit is six primitives (Badge, Button, Card, EmptyState, Modal, StatCard) | Small enough that shadcn replaces it cleanly |

---

## 2a. Who to look at, for what — the reference map

Rajat's point, 9 Sep 2026: he names the shops he knows; choosing the right
references is my job, not his. So this is written down once, with what each one
is actually good for and which ones are **not** worth copying for a shop this
size.

### The ones we take from, and what for

| Reference | Take this | Do NOT take |
|---|---|---|
| **Amazon (India)** | Seller Central's shape - Orders → Catalogue → Payments → Returns → **Account Health**; a published category-wise fee schedule; one account that buys and sells | Its intermediary category pages and its density. Amazon's answers assume millions of SKUs |
| **Flipkart** | Cancellation and return flows built on **named reasons** with "my reason is not listed"; a published rate card | Separate buyer and seller identities - it is their scale that forces that |
| **Meesho** | Payments as a first-class seller screen: settlement schedule, TDS, reconciliation against bank credits. And **RTO as a metric that has consequences** | The 0% commission model. It is funded by ads and logistics margin we do not have |
| **Myntra** | Size selection and the returns experience on apparel | Its scale-only features - lookbooks, try-ons |
| **Etsy** | The account model in one sentence: *"You'll use this account to run your shop and to buy from other makers"*. **Seller identity is a page**, with a rating and a story | Its handmade-only policy framing |
| **eBay** | Feedback on the SELLER, not only the product, and the **verified-purchase label** on it | Auctions, and the reputation complexity underneath |
| **GIVA, Tanishq** | Jewellery photography and product-page trust cues - materials, plating, care | Anything about sellers. They are single-brand shops with none |
| **Sharetribe / Mirakl** | What the OPERATOR's panel owes: approvals, commission, disputes, payouts, oversight. And the metric that matters early - **liquidity** | Their enterprise scope |
| **Baymard** | The only source here that is research rather than observation: category pages, filters, tracking, returns, images | Nothing - but check whether a finding is about large catalogues or small ones. They differ, and twice the answer for us was the opposite of the headline |

### What that reading says about a marketplace at OUR stage

Three findings keep repeating across the marketplace guides, and all three are
about the beginning, not scale:

1. **Liquidity first, and liquidity comes from a niche.** The advice is to be
   deep in one thing before being wide in many. We are the opposite shape right
   now - 51 products across nine categories, with 17 in jewellery. The catalogue
   should get *deeper* where we already have sellers rather than wider.
2. **Trust is the hardest thing a new marketplace buys, and reviews are how it
   buys it.** Verified-purchase flags are named specifically. We have reviews
   and no flag.
3. **Write the seller rules before the first outside seller goes live** -
   quality guidelines, performance expectations, and how disputes are decided.
   Doing it after the first argument is both a customer problem and a legal one.
   Rahul is the first outside seller. This is now, not later.

### What we are missing, in the order it costs us

| Gap | Why it matters | Size |
|---|---|---|
| **Verified-purchase badge** | Named by every trust source. `Review` has no flag, so an honest review looks the same as an invented one | Small |
| **A seller has no page** | Etsy and eBay both make the seller a place you can visit, with a rating. We print a name on a product and nothing else - in a marketplace that is where trust is supposed to accumulate | Medium |
| **Seller rules, written** | We enforce them in code (approval, suspension, disputes) with nothing a seller can read first | Small, and mostly writing |
| **Seller performance / RTO** | Meesho demotes on RTO; we do not measure it at all | Medium |
| **Buyer protection, said plainly** | Our returns policy is good and is filed under "policy". Marketplaces say it on the product page, where the doubt is | Small |
| **Buyer-seller messaging** | Etsy and eBay both have it | Large - not now |

---

## 3. Decisions, with the reason attached

### 3.1 JavaScript, not TypeScript
The whole codebase is JS; thirty private routes have to be ported by hand on
weekends. shadcn supports JS natively (`"tsx": false` in `components.json`
writes `.jsx`), so the usual argument for TS does not apply. TS can arrive later,
file by file — Next.js runs both.

### 3.2 Base UI, not Radix
shadcn's own CLI marks Base UI "(Recommended)" and its new components and docs
are written against it. Fighting the recommended path costs more than it saves
at one day a week.

### 3.3 Cache Components (`use cache`) — **OFF**
It is stable and unprefixed in Next 16, and we are still not turning it on:

- **Memory leak #97776** — `use cache` leaks ~84–150 MB/hour, OOM at ~18.5h.
  Broken in 16.3.0 and 16.3.2, fixed only in 16.4.0-canary.1. **Not backported
  to 16.3.x**, which is what we run.
- **#86577** — `<Activity>` keeps hidden routes mounted, so dropdowns and
  dialogs stay open across navigation. That is a direct hazard to a
  shadcn/Base UI interface.
- Next's own docs note that with Cache Components enabled, crawlers get the page
  rendered dynamically rather than from the shell — *"a page that loads for a
  person can fail to render for a crawler."* That is the exact opposite of what
  this migration is for.

Without it, `export const revalidate`, `generateStaticParams`, `revalidateTag`
and the rest all still work. Next's docs call this the "Previous Model" and
maintain it. **Revisit at 16.4.**

### 3.4 Rendering strategy per route

| Route | Strategy | Why |
|---|---|---|
| `/products/[slug]` | `generateStaticParams` + `revalidate` | 51 pages, static HTML, best TTFB. Price and stock refresh on revalidate |
| `/shop` | Server-rendered per request | Filters and sort are query params; caching them all is pointless at 51 products |
| `/` | Static, revalidated | Content changes rarely |
| 6 policy pages | Fully static | They change when we change them |

**`revalidateTag` now takes two arguments** in Next 16 — `revalidateTag('products', 'max')`. The one-argument form is deprecated and invalidation becomes *eventual*, not immediate. For read-your-writes use `updateTag()` in a Server Action.

### 3.5a The catalogue is NOT one category

Decided 7 Sep 2026, from Rajat: a friend is joining as a seller, and sellers of
any category may follow - the sample already includes markers, backpacks,
earbuds, whey protein, LED lights, cables and kurtas. the house shop is one
seller on this marketplace, not what the marketplace is.

**What follows from that, in the code:**

1. **No category word in the chrome.** The site title, meta description, header,
   footer and the trust list on the product page must not say "jewellery".
   They did; fixed. Category-specific wording belongs on the product and the
   category page, where it is true.
2. **The category tree stays the only source of categories.** No hard-coded list
   anywhere in the UI - the filter panel already reads
   `/public/products/categories/tree` with live counts, so a new category
   appears by itself.
3. **The theme stays.** Marigold is a warm brand colour, not a jewellery signal;
   the mark is a cut stone because the shop that owns the platform sells them,
   and it is small enough to read as a brand mark rather than a category claim.
4. **Size** - ✅ **done, 9 Sep 2026.** See section 3.5b: a row per size grouped
   by `item_group_id`, which is Google's own model and left the cart, stock
   reservation and orders untouched. The `size` FILTER on /shop is still to
   come; the data now exists for it.
5. **The feed's `gender` and `age_group` backfill was deliberately limited** to
   the 17 platform-owned products. Defaulting another seller's formal shoes to
   `female` would have been invented data.

### 3.5b Sizes and variants — the cheap answer was also the right one

Needed because clothing and footwear sellers are coming (section 3.5a) and
**Google disapproves Clothing (1604) and Shoes (187) without `size`** - a
clothing seller's whole catalogue goes dark for free listings.

**What Google actually specifies.** Each variant is a **separate item in the
feed with its own id**, and `item_group_id` is what groups them. Any apparel
item that varies by colour, material, pattern or size must be submitted as a
unique combination, all carrying the same group id. Size must be the **labelled**
size - "M", not "SM-RED-01".

**So there were two ways to build it, and the market's own model chose for us:**

| | Nested variants inside one product | A row per size, grouped by an id |
|---|---|---|
| Matches Google's feed model | needs flattening on the way out | **exactly** |
| Cart, stock reservation, orders, payouts | all keyed on a product id - **all rewritten** | **untouched** |
| Per-size stock and price | new fields | already there |
| Per-size URL, indexable | needs inventing | already there |

The second is what Shopify does under the hood too. It cost two fields.

**What was built**

- `Product.size` (the label) and `Product.variantGroupId`.
- The feed emits `<g:size>` and `<g:item_group_id>`, each only when set - a
  group of one is not a group, and claiming otherwise tells Google there are
  siblings it will never find.
- The product endpoint returns the sibling sizes with the product, so the page
  renders them in the same pass rather than shifting after a second request.
- The size picker is **links, not a control**: each size has its own URL, so a
  crawler follows every one. Sold-out sizes are shown struck through rather than
  hidden - hiding reads as "they never made it", and the shopper leaves to look
  elsewhere for something we simply do not have today.
- For the seller, **"Add a size"** copies the style - name, description, price,
  photographs - and clears only the size, the stock and the item code. Retyping
  a description per size is how the sizes end up describing different products,
  which is the thing `item_group_id` exists to prevent. Saving the copy also
  writes the group id back onto the ORIGINAL, which otherwise would not know it
  had become part of a group.

Six tests. **Jewellery is unaffected**: Google does not ask for size there, and
an invented "Free Size" would be noise in the feed.

---

### 3.5 What we are deliberately NOT doing

- **`llms.txt`** — Ahrefs studied 137,210 domains: **97% of llms.txt files got zero requests in May 2026**, and *"zero requests came from AI bots for llms.txt files that don't exist. They never go looking."* Google's John Mueller: *"no AI system currently uses llms.txt."* Dead weight.
- **FAQPage markup** — FAQ rich results stopped appearing 7 May 2026 and the documentation was removed. We can still write an FAQ *section* for humans; we will not pretend the markup earns anything.
- **360° spin viewers** — none of the seven Indian jewellery sites in the ₹400–9,000 band use one.
- **Size filters / size charts** — Google requires `size` only for Clothing (1604) and Shoes (187), not jewellery. The Indian pattern is to design the problem away: GIVA writes *"Adjustable size to ensure no fitting issues."*
- **A 39-value colour filter** — that is a 200-SKU pattern. See §4.2.

---

## 4. The pages

### 4.1 `/products/[slug]` — the money page

Order is taken from what all seven of giva.co, salty.co.in, palmonas.com,
melorra.com, bluestone.com, caratlane.com and Myntra do, in the order they do it.

```
breadcrumb
gallery  ·  title
price block: sale + strikethrough MRP + % off + "inclusive of all taxes"
rating + review count
stock line (only when genuinely low)
PINCODE DELIVERY CHECK          ← new; all 7 have it, we have the data
trust strip
quantity + Add to cart + Wishlist
description: design → key details → care → styling tip
reviews, with the distribution and not just the average
related products
```

**Server component** renders everything above except the cart/wishlist/quantity
controls and the pincode box, which are small client islands. Price, stock,
title, brand, description and enough review text to be quotable must be in the
first HTML byte stream.

**Why each new piece is there:**

- **Breadcrumb** — Google made breadcrumb rich results desktop-only in Jan 2025, but it remains a hierarchy signal, and five of the seven competitors keep it.
- **Pincode delivery check** — every one of the seven has it. `getDeliveryOptions()` already computes this; it needs a public endpoint. All the conversion evidence for delivery dates is vendor case studies, so treat the *number* sceptically — but the consistent finding is that **specificity** wins: "arrives Thursday 12 September" beats "ships in 3–5 days".
- **Gallery** — Baymard: **56% of users' first action on a product page is exploring the images**, and **42% try to judge size from them**. Two rules follow, both cheap: at least one image showing the piece **worn on a person** (Baymard: jewellery *"requires the context of a human model"* to convey scale), and one **dimension slide** with measurements drawn on it. Salty already does the second inside its gallery.
- **Mobile thumbnails** — Baymard: **76% of mobile sites omit thumbnails for additional images**, and thumbnails produce the *lowest* rate of unintentional taps of any indicator. All three D2C brands run a fixed bottom add-to-cart bar at 390px. We will too.
- **Return policy, linked from the product content** — Baymard: **60% of users look for the return policy on the product page** and **15% abandon over an unsatisfactory one**; **44% of sites don't link it** from the main product content. This is the cheapest fix in the document.
- **Reviews** — Spiegel Research Center (Northwestern, transaction data): **five reviews raise purchase likelihood 270%** over zero, and the marginal gain flattens after about five. Two consequences: getting the *first five* reviews on a product matters more than anything else about reviews, and **we show the distribution, not just the average** — the same research found purchase likelihood *peaks at 4.0–4.7 stars and falls toward 5.0*, because a perfect score reads as fake. LocalCircles (64,000 responses across 314 Indian districts) found **56% of Indians don't trust written reviews and 59% who posted a negative review said it was never published**. So: verified-purchase badges, dates, published negatives.
- **Material disclosure** — the imitation-jewellery axis in India is *anti-tarnish / skin-safe / nickel-free / plating warranty*, not hallmarking. Palmonas leads with "Anti tarnish · Skin Safe Jewellery"; GIVA writes "Perfect for sensitive skin". Our descriptions already say "imitation jewellery" plainly, which is both honest and legally safer.

### 4.2 `/shop` — the listing

**Filters: Price, Category, Colour, and Rating once reviews exist. That is all.**

Baymard's five essential filters are Price, Rating, Colour, Size and Brand.
Brand is excluded by their own rule on a single-brand site; Size is moot on
adjustable jewellery. **80% of users apply a price filter** regardless of
product type — that one is not optional. Rating is the biggest industry gap:
45% of users treat reviews as a key factor and **only 47% of sites offer the
filter**.

Also fixed here:

- **Sorting moves to the server.** A new `sort` parameter on the products endpoint. The current behaviour is wrong at any catalogue larger than one page.
- **A real "no results" state.** Baymard: *"nearly 50% of sites fail to provide users with effective ways to recover from a search that yields no results."* Salty's is worse than nothing — filter to an impossible price and the grid simply renders empty with no message. Ours will show what was searched, offer to clear each filter individually, and show popular products.
- **Applied filters shown as removable values, not a count.** Baymard: 28% of sites omit this entirely, **66% on mobile**.
- **Numbered pagination with `rel="next"`.** Nobody in the seven uses pure infinite scroll. Load-more is fine for humans but must stay crawlable.

### 4.2a Categories — the research I had not done

Rajat caught this: the listing showed **top-level categories only**, and the
admin form could not create subcategories at all. He was right that it was not
researched. It is now, and the finding is not "put the subcategories back" - it
is that the right answer depends on the size of the catalogue, and the two
halves pull in opposite directions.

**On large catalogues** (Baymard, *Ecommerce Category Pages* and *Consider
Providing Intermediary Category Pages*): an intermediary category page earns its
extra click, and **subcategory tiles must be the FIRST thing on it** - above
banners, above curated products. **76% of sites bury them.**

**On small catalogues** (Baymard, *DTC UX: Avoid Intermediary Category Pages*):
the opposite. Intermediary pages *"impede, rather than enhance"* browsing, and
testers who clicked a subcategory and landed on a page with **no products** were
disoriented and had to click again. Baymard's advice for a shallow taxonomy is
to avoid the layer entirely and take people straight to the listing.

**This shop has about fifty products.** So we take the second finding and keep
what is useful from the first:

1. **No intermediary page.** `/shop?category=jewellery` shows products
   immediately - which is what it already did, and would have been a mistake to
   "fix".
2. **A subcategory row ABOVE the grid**, not instead of it. Selecting Earrings
   is one tap, and the products stay in view.
3. **Siblings, not just children.** When a subcategory is selected the row shows
   the rest of the family, so Rings → Bangles is one tap rather than a trip back
   up the tree. This is the thing Rajat named: *"jewellery mein log alag-alag
   category se dhoondhna pasand karte hain."*
4. **The sidebar expands the branch being viewed** - all categories, with the
   current one's children indented beneath it. Every subcategory of every
   category at once is a wall; none at all leaves the hover menu as the only
   way in, and a phone has no hover.
5. **Empty subcategories are never shown**, anywhere. Baymard's own warning
   about over-categorisation is dead-end categories holding a handful of
   products; with 17 jewellery pieces across 8 subcategories we are close to
   that line already.
6. **Menu headings are links.** Shoppers expect the top level of a flyout to be
   clickable, and ours is.

**What was actually broken, not just missing:** the API *refuses* to create a
main category without at least one subcategory - products live on leaves, so a
main category alone is a heading nothing can go under. The admin form never sent
`subcategories`, so **creating a main category always failed.** It now takes them
one per line.

---

### 4.3 `/` — a real home page

Currently a redirect. It becomes a page: what the shop is, the categories, a
few products, and the the house shop story with the real Jaipur address. The
`Organization` structured data lives here — and since 2026 that is also where
`hasMerchantReturnPolicy` and `hasShippingService` belong.

### 4.4 The six policy pages
Straight ports to server components. They already read their numbers from
`config/policy.js`, which has moved to `web/src/config/policy.js` unchanged.

---

### 4.5 Order tracking — market first, then the old app

Built 9 Sep 2026, following Rajat's order of work rather than my instinct. I had
started to port the React app's `ShipmentTimeline` because it looked good; he
stopped me and asked what the market does first. He was right to.

**What the market says.** Baymard's order-tracking research lists **six details**
a tracking page owes a customer, and finds only **33% of tested sites** provide
all six:

| # | Detail | Did we have it? |
|---|---|---|
| 1 | **Expected delivery date** | ❌ **It was in the database.** Shiprocket sends `etd` on every tracking event and `applyCourierUpdate` stores it as `expectedDeliveryAt` - the page simply never showed it. 25% of sites fail on this one, and it is the detail users cite most |
| 2 | Status progress indicator | ❌ Neither app had one |
| 3 | Carrier name | ✅ |
| 4 | **Linked** tracking number | ✅ |
| 5 | Detailed shipping history | ⚠️ The React app had this and had it RIGHT; my Next port had flattened it to a plain list of the last six scans |
| 6 | What is in the parcel | ✅ |

Baymard also found that sending people to the courier's own site loses control
of the experience - *"I like that this is built right in; I don't have to copy
the tracking number."* So the courier link stays a last resort, not the answer.

**What the old app had that the market's generic advice does not.** The React
component built the history from **real courier scans**, and computed an honest
*next step*: `shipped` has two different next steps, because `shippedAt` is set
when the seller BOOKS a courier and the first scan only means the courier's
system has the manifest - the parcel is on a shelf in both cases. Saying "out
for delivery" there tells somebody their parcel is minutes away while it sits in
a house. A four-dot stepper coloured from `order.status` cannot express that.

**So the new one is both, and better than either:** the courier's own expected
date at the top, a progress indicator derived from THIS parcel's fulfilment (so
a split order does not report the slowest seller), then the real scan history
with the honest next step, and the carrier and linked AWB underneath. Six of
six.

---

### 4.6 Navigation — what the research says, and what we had

Researched 9 Sep 2026 after Rajat asked for the sidebar to be looked at
properly rather than guessed.

**The finding that decides the shape.** Nielsen Norman, Luke Wroblewski and
Baymard all report the same thing, and it is one of the better-replicated
results in this field: **what is hidden behind a hamburger gets used far less
than the same link left in plain sight - often less than half as often.** The
pattern that beats a fully hidden menu is a **hybrid**: three to five things
visible, everything else behind the icon.

Baymard's 2025 mobile benchmark also found **69% of e-commerce sites are
mediocre or worse** on mobile main navigation - so this is a common place to
lose, not an exotic one.

**The patterns available**, per the same research: a hamburger for compact
navigation, a bottom tab bar for 3-5 primary sections, a horizontal scrolling
category strip for flat taxonomies, a full-screen panel for deep hierarchies.
Most sites combine two.

**What we actually had, and the hole in it.** On a wide screen: a category strip
with hover panels - fine. On a phone: the same strip scrolling sideways, and the
subcategory panel was `md:` only. **A phone has no hover.** So on the device
most of this shop's visitors use, "Earrings" was unreachable from the
navigation. The shop page's own filter panel had them; the navigation did not.

**What was built**

- A **drawer** holding the category tree as a two-level accordion. Two levels is
  exactly where an accordion still reads; three or more needs a sliding panel
  with a back arrow, and our category model is capped at two on purpose.
- **The parent is a link, not only a toggle.** Shoppers expect the heading
  itself to be tappable, and a category that merely expands makes them hunt for
  "all of it".
- **Shop, Cart and the account stay visible** in the header. That is the hybrid
  the research recommends, and the reason nothing else moved into the drawer.
- **No bottom tab bar**, though the research recommends one for 3-5 primary
  sections: it would sit exactly where the product page's sticky add-to-cart bar
  already is. Between a bar that navigates and a bar that sells, the one that
  sells wins.
- The tree is fetched **once**, in the header, and handed to both the strip and
  the drawer. Two fetches of the same tree are two chances for them to disagree.

---

### 4.7 The design system - colour, mode, and the logo

Rewritten 9 Sep 2026. Rajat's words: "kuch cool modern gradient type ki cheeze,
youngster businessman and developer theme vibe... shadcn ki asli power dikhao,
consistency ke sath".

**Why marigold went.** It was Jaipur's own colour and it had two faults that
could not be designed around. It is too light to carry white text, so every
filled button used dark ink on it - which pushes a warm, soft, retail-catalogue
feel through the whole interface. And it is WARM, sitting on top of product
photography that is itself warm: jewellery, fabric, skin. The frame competed
with the goods.

**Why violet-indigo.** It is what the software this generation respects actually
uses - Stripe's measured indigo, Linear's brand indigo on cool greys, and the
violet that runs through nearly every AI and developer product. It reads as a
platform rather than a stall. It is COOL, so it recedes behind product
photography. And it is dark enough to carry white text at 4.5:1, which means one
button style everywhere instead of two. `--primary` sits at oklch L 0.50
precisely because that is where white on it clears the threshold.

**The discipline that came with the research.** Premium interfaces use
surprisingly little colour: one colour used sparingly hits harder than five used
everywhere. So the gradient - violet, indigo, cyan, three analogous stops - is a
TOKEN (`--brand-from/via/to`) used only on brand moments: the mark, the sign-in
panel, the home blooms. Everything else is neutral, and violet means "this is
the primary action".

**Dark mode is now real**, not a set of tokens nobody could reach. `next-themes`
on the class attribute, `system` by default because the best theme is the one
the person already chose on their phone, and a single toggle in the header. The
toggle renders BOTH icons and lets the `dark` class hide one - no mounted flag,
no state, no hole where the button should be, no hydration mismatch.

**The logo.** The gem is gone for a reason that has nothing to do with taste: a
gem says JEWELLERY, and the promise of this platform is that it sells anything.
A logo appears on every page, every invoice and every courier label, so it is
the last place to print one category. It is now an isometric parcel - the one
object that means commerce without naming a category - on a gradient tile.
Three faces at three brightnesses, so the depth is geometry rather than a drop
shadow. The tile because that is what a brand mark is now: roughly 40% of the
top hundred apps on both stores sit on a gradient one, and it is the only shape
that survives being a favicon, an app icon and a WhatsApp display picture.
`icon.svg` means the browser tab carries it too.

**Everything is a token.** Re-theming the entire site is editing one block in
`globals.css`, which is exactly what this change was. The only hard-coded
colours left in the app are the two that cannot read CSS: the Razorpay modal's
theme and `global-error.js`, which renders when the stylesheet itself has
failed.

---

### 4.8 Sign-in, sign-up and the password screens

**What was wrong.** The form was a 24rem column dropped into the middle of an
otherwise empty catalogue page, beneath a full category strip. It read as a page
whose content had failed to load.

**What the research says.** A centred card is the safe default; a split screen
is what consumer products use, because it turns a purely functional screen into
the one place you can say what an account is FOR - Flipkart, Myntra and Nykaa
all do it. The rule attached to it is the one that matters: the panel must be
short, scannable, and must not compete with the form.

**What was built.** A shared `AuthShell` behind all four screens, so sign-in,
sign-up, forgotten-password and reset cannot drift apart. Split above `lg`,
card-only below - a phone has no room for a second column. The panel says three
true things about what the account does and nothing else. Also:

- **The category strip is hidden on these four routes.** Amazon, Myntra and
  Meesho all strip catalogue navigation from sign-in, and they are right to: a
  screen with one job should not offer eleven ways to abandon it. The header
  stays, because the logo and the cart are how somebody who landed here by
  accident gets out.
- **The Google button is measured, not hardcoded.** Google's button takes a
  pixel width and will not stretch, so a fixed 320 sat narrower than the "Sign
  in" button below it - two stacked buttons of different widths, which was the
  single thing making the screen look unfinished. It also switches to Google's
  black theme in dark mode.
- **A show/hide toggle on the password.** A password nobody can see is a
  password typed wrong on a phone keyboard, and the failure is silent until the
  form is refused.
- **"New to ShopMaster Pro? Create an account"** separated by a rule rather than
  left as one more line of small print. A first-time visitor who cannot find it
  tries to sign in with an account that does not exist, fails, and leaves.

---

### 4.9 The mark: a jharokha

Rebuilt 9 Sep 2026. The brief: connect it to Jaipur and to India openly, keep it
cool and modern, and **do not let it look fake** - "fraud nhi lage".

**What it is.** A jharokha - the arched window that overhangs the front of almost
every old building in Jaipur, and what Hawa Mahal is five storeys of - lit from
inside, on a deep violet tile.

**Why this and not a monument or a national symbol.** Three reasons, and the
third is the one that decides it:

1. It is genuinely his city's own form. Jharokhas are secular, domestic
   architecture. They are what Jaipur's facades are MADE of, not a landmark
   traced for decoration.
2. It means the right thing. A jharokha is a window others look into - and this
   is a marketplace: a window onto everything other people are selling. A
   doorway is the oldest sign a shop has.
3. It survives being small. An arch and a ledge are two shapes; at 16px that is
   still a window. A skyline or a palace turns to mud.

**Why the opening is pink.** Jaipur was painted terracotta in 1876, on one man's
order, to welcome a visitor - which is why the world calls it the Pink City, and
is arguably the most successful piece of city branding ever done. It is the
correct colour to put inside a Jaipur window, and against deep violet it does the
job the palette needs: a warm light in a cool frame, so the arch reads as LIT
rather than as a hole.

**What it replaced, and why both went.** The gem said JEWELLERY, which is the one
thing the brand must never say. The parcel that replaced it was category-neutral,
which was right, and anonymous, which was not - every logistics company on earth
has a box in its logo.

---

### 4.10 The effects layer

Four techniques, shared, each used in few enough places to still read as
deliberate. The research is consistent on both halves of that: 2026
glassmorphism is translucency PLUS grain PLUS a gradient border PLUS a soft
shadow, and any of them applied everywhere stops being an effect.

- **Glass** - `.glass` / `.glass-strong`. Only on things that float above
  content: the header, dialogs, the drawers, menus, the product page's sticky
  buy bar. Blur is 16px because above ~20 it stops being frosted glass and starts
  being a cost on a cheap phone. The fill doubles as the **barrier layer** that
  keeps text above 4.5:1. There is an `@supports` fallback to opaque, and
  `prefers-reduced-transparency` is honoured.
- **Mesh** - `.mesh`. Native CSS has no mesh gradient; the real technique is
  several radial gradients layered at different positions and sizes. Used on the
  sign-in panel so a large coloured surface has somewhere for the eye to travel.
- **Grain** - `.grain`. One inline SVG turbulence filter, `mix-blend-mode:
  overlay` so it darkens the lights and lightens the darks the way film grain
  does. A perfectly smooth gradient is the thing that gives a screen away as a
  screen.
- **Glow** - `.glow-hover`. A shadow in the brand colour rather than grey. Grey
  says "raised"; brand-coloured says "live". It is a shadow, so nothing moves and
  nothing shifts.

**The bug worth remembering.** `backdrop-filter` written by hand in `globals.css`
was being **silently dropped by the build's CSS transformer** - the site had
translucent bars and no blur at all, in both modes, for as long as the glass
existed. The source said the right thing throughout; it was only visible by
reading the COMPILED stylesheet in the browser. The fix is to ask for the blur
through Tailwind's own pipeline (`@apply backdrop-blur-lg backdrop-saturate-150`),
which the transformer keeps. Check compiled CSS, not source, when an effect
silently does nothing.

---

### 4.11 Search

**The gap.** There was no search box anywhere on the site. The API had supported
`?search=` from the beginning and nothing in the interface could reach it. That
was the largest single gap against every reference.

**What the research says.** Search belongs in the header, VISIBLE rather than
behind an icon, and for anyone hunting a specific thing it beats navigation
outright. Three quarters of shoppers use autocomplete, and the suggestions that
work carry images and category context; on a phone the usable ceiling is five or
six rows, because the list is trapped between the field and the keyboard.

**What was built.**

- `GET /api/public/products/suggest?q=` - a NEW endpoint rather than reusing the
  catalogue one. That one populates the seller, counts the whole result set for
  pagination and returns entire product documents - six times while somebody
  types "earring". This returns the five fields a suggestion row shows.
- Matching is anchored to a **word boundary**, unlike the catalogue's search.
  Plain substring matching answered "ear" with "Pearl Maang Tikka" - technically
  a match, visibly wrong. It still finds "Earrings", "Earbuds" and "Over-Ear",
  because a hyphen is a boundary.
- **Categories come back with the products.** Somebody typing "ear" usually wants
  Earrings, not one pair of them.
- The sale WINDOW fields travel with the price, so a sale scheduled for next week
  cannot show as today's price in the suggestions and the normal price on the
  card two clicks later.
- A real combobox: arrow keys, Enter, Escape, `aria-activedescendant`, debounce,
  and every in-flight request aborted on the next keystroke - without that, a slow
  answer for "ea" lands after the fast one for "earring".
- The suggestion panel is **solid, not glass**. It is dense and it lands on top of
  other text; this is exactly where translucency drops below 4.5:1.
- Results go to `/shop?search=`, which already carries the filters and the sort a
  searcher reaches for next. A separate results page would be the same grid with
  fewer tools.

**The phone trade.** The search field gets its own row, and the category strip is
hidden below `md`. With both, the sticky header ate close to a quarter of a 390px
screen. The drawer carries the whole category tree, the home page opens on a
category grid, and search beats browsing for finding a specific thing anyway.

---

### 4.12 The panel sidebars

**What was there.** Both panels were one row of tabs with **no active state** -
six or seven links that looked identical on every page. "Where am I" is the first
question navigation has to answer and it was the one thing this could not do.
Admin had also grown a seventh link and started wrapping onto two rows.

**Why a sidebar.** Every dashboard worth copying uses one - Shopify's admin,
Stripe's, Linear, Vercel - for three reasons that all apply here: a vertical list
GROWS without reflowing; it can be GROUPED, so "Payouts" and "Orders & disputes"
read as money and arguments while "Categories" and "Coupons" read as
housekeeping; and it answers "where am I" and "where else can I go" at the same
time, which is what a dashboard is asked constantly and a shop front is not.

**Not on the shop itself.** A shopper wants the products to have the width; an
operator wants the map. Same site, two different jobs.

Below `lg` it becomes a drawer - 240px of permanent sidebar on a 390px screen is
a wall, not navigation. Both panels share one `PanelShell`, so they cannot drift
apart, and both keep a "Back to the shop" link because the capability model means
the same account still has a cart while it is in there.

---

### 4.13 Loading states

Built 9 Sep 2026, against the research rather than by taste.

**The window that matters.** A skeleton improves perceived speed only when the
real wait falls roughly between 400ms and 3 seconds. Outside that it does
nothing, and BELOW it a skeleton actively hurts: the page flashes a grey ghost
of itself and then the real thing, and a flash reads as a fault. The pattern the
research describes is nothing at all for the first 300ms, then a skeleton.

So `.skeleton-in` holds every skeleton invisible for 300ms and fades it in. A
page that answers quickly shows a skeleton for zero frames; only a page that is
genuinely waiting ever shows one.

**Why skeletons and not spinners.** A spinner draws attention to the waiting; a
skeleton draws attention to the content about to appear. That shift is the whole
effect - the same wait is rated substantially shorter.

**They mirror the real page exactly.** Same heading position, same 13rem filter
column, same grid, same square image ratio, and on the product page the buy
column in the order it actually appears. A skeleton that does not map to what
follows is grey boxes moving about, and the layout shift when the content lands
undoes the effect it existed to create.

Two routes have one: `/shop`, which waits on three calls (products, filters,
categories) to an API in Singapore that can be cold and is the longest wait on
the site, and `/products/[slug]`. Verified by slowing the shop page to 1.5s and
confirming the skeleton renders, then removing the delay.

---

### 4.14 The royal palette, and where it came from

11 Sep 2026. Rajat: "purple pink (for Jaipur) and blue combination sometimes do
magic - I feel so", and gradienthunt.com as the reference.

**The references, read rather than remembered.** gradienthunt's most-liked page
was rendered in a browser and its 30 top gradients pulled from the DOM - the
purple->magenta radial (#500C8B -> #A10A90), pink->deep navy (#F915D7 ->
#160062), violet->near-black and royal-blue->midnight all sit near the top.
uiGradients' 382-entry catalogue was filtered by hue to the 96 that read as
royal; the ones that matter are "Celestial" (#C33764 -> #1D2671), "Lawrencium"
(#0f0c29 -> #302b63), "Amin" (#8E2DE2 -> #4A00E0) and "Cosmic Fusion".

**What was chosen.** `--brand-from/via/to` are now Jaipur pink -> royal violet
-> royal blue (oklch L 0.50 / 0.40 / 0.34), with a violet stop between the pink
and the blue so they never meet directly - that meeting is where a gradient
turns muddy. `--brand-rose` exists as the one warm accent. The dark ground took
a violet cast (Lawrencium's lesson): a little chroma in the background is what
makes the gradient look like it belongs on it rather than pasted over grey.

**The logo, resolved the same evening.** Gemini image generation has no
free-tier allotment and Google Cloud refused Rajat's HDFC debit card (Indian
debit cards and recurring international billing). Pollinations' gateway offers
`gpt-image-2` on a registered free key - GitHub sign-in, no card - and its
daily Pollen grant covered seven renders before running dry, with no charge
possible because no payment method exists. Six drafts across three concepts;
`jharokha-2` won: a carved sandstone jharokha lit pink from inside on the brand
gradient tile. `scripts/brand/export-mark.mjs` crops the tile out of the
render, cuts the corners at the iOS squircle radius, and writes every size the
site needs (512/192/64 in `public/brand/`, plus `icon.png` and
`apple-icon.png`). The hand-drawn SVG jharokha stays as the flat mark for
invoices and labels. `hawa-mahal-bag-2` - a 3D bag whose top is three jharokhas
- is kept in `public/brand/` as an illustration for the seller page.

---

### 4.15 Show first, say second

11 Sep 2026. Rajat: "har koi itna zyada padhne wala nahi hota - agar interest
aata hai visually pehle, tab wo aage padhta hai."

That is the finding of every home-page study, stated plainly. People do not
arrive to read; they arrive to see whether there is anything here for them, and
decide in a glance. Two screens were built the other way round and have been
turned around:

- **Home.** The hero was a headline, a paragraph and two buttons, with the
  first product below the fold. Now: one line of copy, half the padding, and
  the right half of the first screen is a wall of six live products. Category
  tiles were a name in a box; each now carries the newest photograph in that
  category with the name on a scrim.
- **Sign-in.** The left panel was three short paragraphs about what an account
  does. Now: one line and the same product wall. The three things the
  paragraphs said are still true and still on the policy pages - they were
  never why anybody signed in.

`ProductMosaic` is shared between the two, fetches nothing itself, and every
tile is a link: the first thing a visitor sees is the first thing they can buy.

---

### 4.16 AI for sellers - the strategy, the providers, and where each one goes

Built 11-12 Sep 2026. Rajat's plan in his words: give sellers AI that saves
the work a small seller cannot pay for, from free APIs, "pehle achi quality
wala de denge, agar koi zyada generate karwa raha hai to usse karta-reh wala
doosra". And his question that shaped this section: *"itni saari API le li -
sabse best strategy kya rahegi, kab kya reliable rahega? Product hai
ShopMaster."*

#### The principle: task -> model, never feature -> provider

No feature names a provider. A feature says *"clean this photo, standard
tier"*; `backend/utils/ai/` decides who answers, in what order, and what to do
when one says no. A provider can vanish and one file changes.

#### Reliability ranking, for production

| | Provider | Trust | Role |
|---|---|---|---|
| 1 | **Cloudflare Workers AI** | Highest - enterprise infrastructure, free tier stable for years, no card | **Spine of the standard path**: FLUX.2 klein 4B (~80 edits/day), klein 9B, dev |
| 2 | **Gemini** | High - Google, but free-tier models have been withdrawn mid-use (2.5-flash), so the model is pinned and calls retry | Spine of text and vision: listing drafts, reading the photo |
| 3 | **NVIDIA NIM** | Fair - a developer catalogue, "for testing", one-time credits, 6-month key | Reserve tank for text-to-image |
| 4 | **Pollinations** | Lowest - a small Berlin org, no SLA, Pollen rules can change; but it hosts **the best model** | **Premium bonus, never the only path**: gpt-image-2 (#3 in the world), kontext editing |

**The rule that follows:** the standard path never depends on Pollinations. If
it disappeared tomorrow, every seller would still get klein-4b/9b edits and
Gemini drafts; only the *premium* label would degrade. That is the difference
between a free stack that behaves like a product and one that behaves like a
demo.

#### What the free allowances actually are

Measured, not read off a blog. The first afternoon of testing spent
Cloudflare's whole day on eight images, because "230 free images a day" - the
figure every article repeats - is FLUX.1 schnell's. At Cloudflare's published
per-tile rates, at 1024x1024:

| Model | Neurons / image | Free per day |
|---|---|---|
| flux-2-dev | ~3,750-5,600 | ~2 |
| flux-2-klein-9b | ~1,364 | ~7 |
| **flux-2-klein-4b** | **~125** | **~80** |
| flux-1-schnell | ~58 | ~170 (text-only) |

Pollinations: gpt-image-2 costs ~0.034 Pollen and the daily grant is ~0.25,
so **~7 premium images a day, platform-wide**. Gemini text: free, with the
model pinned.

#### The tiers, as built

| Tier | Edit chain (a seller's photo in) | Generate chain (words only, admin) |
|---|---|---|
| premium | gpt-image-2 -> klein-9b -> klein-4b -> kontext | gpt-image-2 -> flux-2-dev -> nvidia flux.1-dev -> schnell |
| standard | klein-4b -> kontext | klein-4b -> nvidia -> schnell |
| fast | klein-4b -> kontext | schnell |

A quota or upstream failure moves to the next entry. An *input* failure stops:
a bad request is bad everywhere. A seller's first two images of the day take
the premium chain while the platform has premium left; after that, standard.

#### The modes are what a seller actually asks for

`clean` (white studio background), `lifestyle` (shown in use), `angle`
(another view), `custom` (the seller's own scene - "a model wearing these,
side profile, soft light"). All four are EDITS: the photo goes in as a
reference and every prompt opens with the same sentence - the product itself
must not change. A redrawn product is worse than no picture. `generate` (from
words) is admin-only: banners and category art, never a product.

#### Guardrails that make it a product

- **Caps**, per seller per day (60 drafts, 20 images, 2 premium) and platform
  (6 premium), read before the call and charged after a success.
- **Nothing saves itself.** Every result is a preview with Use / Discard. The
  form is the human in the loop.
- **Only our own Cloudinary URLs** are accepted as input - anything else would
  let a request point our fetch, and the providers, at an arbitrary address.
- **Keys live on the server only.** `POLLINATIONS_API_KEY`,
  `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `NVIDIA_API_KEY`,
  `GEMINI_API_KEY` - in `backend/.env` locally and in Render's environment in
  production. Never in the repo, never in the browser.
- **Usage is visible.** `GET /api/admin/ai/usage` shows the day's spend by
  provider and by seller.

#### When to start paying

When the admin usage page shows a provider above ~70% three days running. The
first paid line should be **Cloudflare Workers Paid ($5/month = ~450k neurons
= ~3,600 klein-4b edits/month)** - the cheapest scale path by far. Pollen
top-ups only if premium demand actually appears.

#### Verified live, 12 Sep 2026

- Listing from the photo alone: "Oxidised Silver Toned Pearl Maang Tikka",
  colour Silver, category Jewellery -> Maang Tikka, nothing invented.
- klein-9b edit of a 600px phone photo of beaded earrings: same beads, same
  hooks, white background, 1024px, 3 seconds.
- flux-2-dev text-to-image: a listing-quality kundan chandbali on white.
- All quotas were then exhausted by testing; the seller sees "Today's free AI
  image allowance is used up across the whole platform. It refills overnight."

#### Still to build (in priority order)

1. **Embeddings search** - Gemini embeddings (free) or Cloudflare bge, stored
   in MongoDB Atlas Vector Search on the existing cluster. Search that
   understands "shaadi ke liye kaan ka" and a real "similar products" row.
   The largest customer-visible win left.
2. **Voice input for sellers** - Groq Whisper (free, fast) or Cloudflare
   Whisper: describe the product in Hindi, the form fills itself. Typing is
   the blocker for the sellers this platform is for.
3. **Text fallback** - Groq / NVIDIA LLMs behind Gemini, the same chain
   pattern as images.
4. **Real 3D** - image-to-3D (Tripo3D free tier, Hunyuan3D on Hugging Face)
   producing a `.glb`, shown with `<model-viewer>`. A separate feature; single
   photos of shoes, bags and bottles work well, jewellery less so.
5. Admin usage page in the panel (the endpoint exists).

---

### 4.17 AI Studio - one interface over every provider, and who is capped

12 Sep 2026. Rajat: *"jo bhi use kare - admin, seller, customer, Claude Code -
sabko ek interface milna chahiye: kitne AI hain, kya-kya model, select karne
ka option; limit reached ho to dikhe par disabled, kab chalu hoga bhi dikhe,
limit kya hai bhi dikhe."* And: the admin and the house shop (the same
person) are uncapped; other sellers get a limited share; a toggle lets the
admin put the seller caps on himself whenever he wants.

**The catalogue** (`backend/utils/ai/catalog.js`) is the single list: every
provider with its unit, period, published limit and reliability rank; every
model with what it can do, what it costs in that unit, its quality band and,
where ranked, its ELO. Chains, the picker, the status page and the ledger all
read from it.

**The ledger** (`AiProviderState`) is how we know what is left, because only
Pollinations reports a balance over its API. Every success adds the model's
published cost to the provider's period; every 429/402 marks the provider
exhausted for the period. A provider's own refusal always wins over our
arithmetic, and every reset time that is arithmetic is labelled "estimated"
in the interface. Cloudflare was observed to reset on a rolling ~24h, not at
midnight UTC as documented, so its estimate is exhaustedAt + 24h.

**What was corrected the same morning.** Pollinations has NO daily grant on
the free tier - the 0.25 seen the day before was a one-time quest reward.
Quests total ~2 Pollen ≈ 58 gpt-image-2 images, once. Hugging Face's free
$0.10/month buys ~3 Kontext dev edits - the most faithful edits seen, and a
reserve. So the only daily free editing path is Cloudflare klein-4b (~80/day),
and the plan says so plainly instead of the "~7 premium a day" that was never
verified across two days.

**AI Studio** (`/seller/ai`, `/admin/ai`) is a WORKSPACE, not a report -
Rajat's correction after the first version was a table: "Gemini jaisa cool
interface jahan model select ho aur wahin limits likhe hon." So it follows
Gemini's image mode and Shopify Magic's media editor: the photo on the left
(dropped, or picked from your own products), the result on the right
captioned with the model and provider that made it, and ONE bar underneath -
action (white background / in use / describe), Shopify's style chips
(Minimal, Vibrant, Natural, Urban, Refined, plus Festive for this market),
the words, and the model as a chip inside the bar. The chip lists every
editing model with what is left today; a spent one is shown disabled with the
reason and the return time. A "Today" panel carries the allowance (∞ when
exempt) and the toggle. The provider table lives at `/ai/limits`. The photo Edit menu gained a model picker: Automatic, or any editing
model by name with what is left; spent ones shown disabled with why. The
result caption names the model and provider that made it.

**Exemption** is read per request from the database - admin role, or the
platform-owned Seller record - and can be switched off by the account itself
with `aiLimitsLikeSeller`. A chosen model is honoured as chosen: it answers or
refuses honestly, never substitutes.

---

### 4.18 The panels are their own application

12 Sep 2026. Rajat: *"seller ka account bahut confusing hai - aadha customer
jaisa, aadha seller. Seller ki tarah dekhna hai to seller wali cheezein hi
dikhengi na."* He was right, and no reference does what we did: the seller
and admin panels sat INSIDE the storefront - the shop's header, the category
strip, the search box, "Sell on ShopMaster Pro", the footer of policies - and
then a sidebar under all of it.

Shopify's admin, Amazon Seller Central and Meesho's supplier panel are
separate applications: a slim top bar with the mark, the panel's name, a way
to the live shop, and the account; a sidebar; the work. Nothing that helps a
shopper, because a person running a shop is not shopping.

`ShopChrome` shows the storefront's header and footer only on storefront
routes (a client gate on the path; the chrome stays server-rendered).
`PanelShell` brings its own bar: logo, a "Seller"/"Admin" badge, **View shop**
(a destination, not a return), the account without a cart link, the theme
toggle. The sidebar is unchanged.

**And the road from an AI picture to a product**, which did not exist:
every image the Studio makes is recorded (`AiDraft`), the Studio's result has
**Add to a product** (pick one of your own, main or gallery, saved at once by
`POST /ai/attach` with the five-photo cap still enforced), the product form's
photos section has **Add from your AI pictures**, and the Studio's strip shows
recent pictures after a reload rather than only this tab's memory.

### 4.19 The seller's daily pages, to the product form's standard

12 Sep 2026. Rajat brought three design resources - a clone of
`awesome-design-md` (74 DESIGN.md files from Stitch: Linear, Stripe, Shopify,
Airbnb...), the `ui-ux-pro-max` plugin (119 searchable UX rules) and the
`taste-skill` plugin (a redesign audit). What each was good for:

- **awesome-design-md** - the *format*, not any one file. ShopMaster now has
  its own `web/DESIGN.md` in that shape: frontmatter with the live tokens
  (oklch palette, Geist scale, radii, glass, elevation), then the reasons -
  why not marigold, why one typeface, where glass is allowed and where it is
  not, the do's and don'ts. It is the file to hand any tool or person before
  they touch a page. The clone itself is gitignored.
- **ui-ux-pro-max** - the audit. Its rules against the seller Dashboard,
  Orders and Settings found exactly what the product form had already fixed
  elsewhere: placeholder-only labels (Forms, priority 8), "Loading…" text
  where a layout-shaped skeleton belongs (Feedback), no empty states, no
  deep link to a filtered view (Navigation), a status told by a word alone
  with no colour agreeing with it.
- **taste-skill / redesign-skill** - a second opinion on the same three
  pages; useful for its checklist of missing states (hover, empty, error,
  loading). Its taste advice ("avoid purple gradients", "avoid Lucide") is
  generic and was ignored where DESIGN.md had already decided otherwise.

What was built, each from a reference:

- **Dashboard** (Shopify Home, Seller Central home): a *setup guide* for a
  shop that cannot ship yet - pickup address, first product - that removes
  itself when both are done (the house shop itself had no pickup address; the
  guide found it). Three metrics with icons, then **Waiting on you**: the
  orders themselves, not a count, each row a link. Low stock with a dot that
  agrees with the words. A skeleton that mirrors the layout, a retry on error.
- **Orders** (Shopify Orders, Amazon Manage Orders): stage tabs with counts -
  To pack / Shipped / Returns / All - kept in the URL (`?tab=`) so the
  dashboard links straight to the pile; a search box for the order number a
  customer reads out; a status badge in words and colour; every line with its
  **product picture** (`getMyOrders` now populates `items.productId images`);
  action errors as toasts in the server's own words.
- **Settings** (Shopify settings, Baymard): label above every field, hint
  below, `autocomplete` on the address so a phone fills it; a real switch for
  shop-wide free delivery; a save bar that is disabled until something changed
  and offers Discard; only the changed part is sent, so a new seller can flip
  the delivery switch before typing an address.

Shared: `PageHeader` (title, one line, optional action) and `PanelCard` (the
product form's card) so every panel page is one material; `ui/switch.jsx` on
Base UI.

### 4.20 The customer's order page: actions next to the thing they act on

12 Sep 2026, the first page done through `/redesign`. Rajat's decision:
*"A karlo agar docs + research se yahi pata laga hai."*

The feature diff (WHAT-IS-LEFT §1) had shown three things the Next port
dropped from this page: a customer could not cancel one item, could not raise
a dispute at all, and was never told why an order had been cancelled. The
references then decided the shape rather than just the gap:

- **Amazon.in** cancels per item, offers "Problem with order" on the shipment
  that has the problem, and its A-to-z claim has two gates — something must
  have shipped, one claim at a time — and a short list of categories.
- **Flipkart** gives every item its own row with its own Cancel, and a
  cancelled line carries "Cancelled — reason" in a grey band.
- **Baymard** (order status): problem-actions belong next to the status they
  concern, not in a box at the bottom.

So the single "What you can do" box is gone. Cancel sits on the item row (only
where `cancellableItemIds` says so), **Something's wrong** sits on a shipped or
delivered parcel (only where `canDispute` says so; categories are Amazon's,
with optional detail for the admin), a cancelled order says who and why with
the refund promise read from `config/policy.js`, and the return — which the
API applies to the whole order once every parcel has arrived — is the one
action still below on its own. The two new flags are decided on the server
(`cancellableItemIds`, `customerMayDispute`) and the dispute endpoint uses the
same helper as the page, so the button and the refusal cannot disagree. 910
tests.

### 4.21 Writing a review, and the badge that needed no flag

12 Sep 2026, through `/frontend` + `/backend`. Gate: trust (every marketplace
guide names reviews with verified-purchase flags as how a new marketplace buys
trust) and the cutover (the React app could write reviews; `web/` only read
them).

**References.** Flipkart: "Rate this product" — five stars each carrying a
word (Very bad … Excellent), then title and description, shown to verified
buyers only. Amazon: the same order, rating first, the rating alone enough to
submit. Baymard on reviews: show the spread, label verification, let people
edit what they wrote.

**What was found.** The badge Rajat was asked to decide on (OPS Q3) never
needed a flag: the API already refuses a review from anyone without a
delivered order containing the product, and stores the `orderId`. Every review
*is* a verified purchase by construction, so the page says it once above the
list and labels each one — honest on all of them, invented on none.

**Built.** `GET /reviews/product/:id/mine` → `{ canReview, reason, review }`,
using `deliveredOrderWith()` — the **same** lookup the POST refuses with
(`utils/reviewEligibility.js`), so the form is drawn only where the endpoint
would accept it. `ReviewForm` is a client island on the server-rendered
product page: signed out → one line with a sign-in link; signed in and not
eligible → nothing (the sentence above already explains); eligible → stars
with words, optional title and body, "Post review"; already written → their
review with Edit and Remove (confirmed). `router.refresh()` after a save, and
the reviews fetch is uncached so the list and the rating bars update at once.
915 tests.

### 4.22 The product video, back

12 Sep 2026. Gate: the cutover — the React app could upload one clip per
product and play it; `web/` had neither, and `Product.video` was waiting in
the model with the upload path (`cloudinary.uploadVideo`, poster from the
first frame, delete-on-replace) already built and tested.

**References.** Amazon and Flipkart both put the clip **in the thumbnail
strip** with a play badge — never a separate section — and neither autoplays
it. Amazon's seller form has a separate "Upload video" slot beside the image
slots with the limits written where you press.

**Built.** `Gallery` takes `video`; it becomes the **second** tile (visible
without scrolling the strip, while the first photograph stays the LCP element
and what Google indexes), `preload="none"`, native controls, poster until
play. `VideoSlot` under the photos in the product form: add / replace / remove
with Undo, 7 MB cap stated up front (the JSON body limit less base64's third),
local preview of a newly chosen file; the form says exactly one of keep /
replace / remove on save (`undefined` / data URL / `null` — the server's
existing contract). The stored `video` object is no longer spread back into
the PATCH body.

With this, `WHAT-IS-LEFT.md` §1 — what the React app could do that `web/`
could not — is **empty**, pending Rajat's own browser check of the review form
(as a customer with a delivered order) and one video upload.

### 4.23 "Sold by <shop name>", not "Sold by <owner name>"

12 Sep 2026, found while verifying the video with the test accounts. The
public product routes populated `sellerId` with the **User's** name, so every
product page said *Sold by Rajat Mittal*, the seller's own page said
*the house shop*, and the Google feed sent `<g:brand>Rajat Mittal</g:brand>`
on all 17 items. Etsy and Amazon name the shop, never the owner — and naming
the owner on every product tells the world which shop the platform's
operator runs, which §7c says never to reveal.

`utils/shopNames.js`: one query per page resolves seller user ids to
business names; `withShop()` stamps `shop: { id, name }` on each product
without touching the document the old app still reads. Used by the product
list, the single product and the feed; the page and the JSON-LD brand read
`product.shop`. Feed now: 17 × `the house shop`. 919 tests.

Verified in the local browser with the test accounts (12 Sep): customer
Abha — review form shows her existing review, Edit → 4 stars → Save updates
the list and the bars at once (restored to 5); seller the house shop — a
3-second generated clip uploaded through the new slot, Cloudinary returned
URL + poster + duration, the gallery showed the play tile second and played
it with the poster; the clip was then removed through the same contract
(`video: null`) so the public test product carries nothing silly.

### 4.24 Evidence where the verdict is; failed attempts where they can be acted on

12 Sep 2026. Gate: trust — an admin was deciding "delivered but nothing came"
without the courier's proof, and a seller never learned a delivery had
failed. All of it was already in the database (`podUrl`, `ndrReason/At/
Attempts`, `nprReason`, `disputeReason`, `deliveryConfirmedBy`); nothing
displayed it. Amazon's A-to-z shows the claim, the carrier's proof and the
attempts on one screen; Seller Central flags failed attempts on the order;
the customer's page says "delivery attempted".

Built, small: an evidence block per parcel on the admin order card (customer
says · delivered when/by whom/courier · POD link or "none" · failed attempts ·
not collected); the seller queue gets an amber "Delivery attempt failed
(n times): reason — call the customer after two" and a red "not collected —
book again"; the customer's parcel says the courier tried and will try again.
The seller payload now carries the four fields. No new endpoints, no new
tests needed beyond the existing 919.

### 4.25 The rest of the seller panel, to the same standard

12 Sep 2026. Gate: seller recruitment - the panel is what the next Jaipur shop
lives in every day.

- **Products** (Shopify Products + Seller Central's inline quantity): tabs
  All / Live / Out of stock / Hidden with counts, in the URL; search by name,
  SKU or size; status badge that agrees with the numbers (Low shows what is
  left); the row opens the editor, "View in shop" beside it; stock still
  edited in the row, Enter saves, a toast says the new count went to the
  stock history; empty state with the one CTA; skeleton; retry.
- **Earnings**: the bank-account form had placeholder-only labels - on the
  one form where a typo sends money to a stranger. Labels above, hints below,
  IFSC/account cleaned as typed, and the account number typed twice as every
  Indian bank's beneficiary form does; Save disabled until they match.
- **Order detail, Stock history**: layout-shaped skeletons instead of
  "Loading…". Nothing else there failed the checklist.
- **Admin** (same day, same audit): skeletons on all six pages; the coupon
  and category forms and the payout UTR field get labels above and hints
  below; every page opens with a title and one line. The admin is one person,
  so nothing beyond what failed the checklist was touched.

### 4.26 The Seller Agreement: rules first, consent first, enforced

12 Sep 2026. Rajat: *"jaise Amazon/Flipkart/Myntra/Meesho sakht niyam se
chalta hai waisa hi… seller banne se pehle hi rules padha dene chahiye,
consent maang lena chahiye."* Gate: seller recruitment and trust — the plan's
own §2a said "write the seller rules before the first outside seller"; this is
that, with teeth.

**References.** Amazon's Business Solutions Agreement (consent at signup;
pre-fulfilment cancel rate reviewed above 2.5 %; since Aug 2026 a
seller-caused cancellation costs 10 % + GST under ₹10,000), Flipkart's Seller
Terms (Aug 2026: ₹30 late dispatch, ₹60 seller cancel, ₹90 both), Meesho's
Supplier Agreement (₹25 cancel, ₹50 late dispatch), and their common shape:
one document, numbered, the money as numbers.

**One source of numbers.** `backend/config/sellerRules.js` (version 1.0,
effective 12 Sep 2026): 2 free seller-caused cancellations per 30 days, ₹50
each after; dispatch in 2 business days; 7-day returns; payout 7 days after
delivery; 72 h to answer a dispute; 8 % default commission; account reviewed
above 5 % cancel rate. Served at `GET /api/public/seller-rules`; the agreement
page, the consent checkbox, the dashboard and the payout code all read it.
**No GST anywhere** — neither the platform nor its shop is registered, and the
page says so.

**Consent.** `Seller.agreement { version, acceptedAt }`. Both roads to
becoming a seller (register as one, apply from an existing account) send
`acceptedSellerAgreement` + the version shown; the server refuses without it
(`agreementRefusal`), and refuses a stale version. Existing sellers see a
banner on every panel page until they accept the current version; the admin's
seller list shows who has and who has not.

**Enforcement.** `utils/sellerCharges.js`: on a seller-caused cancellation
beyond the allowance a `SellerCharge` row is written (own collection — it
grows for as long as the shop trades) and the parcel is stamped, so the order
card says "₹50 cancellation charge… comes off your next payout" where it
happened. `createPayoutForSeller` nets unclaimed charges off `netPayable`
(`deductions` on the payout; never below zero — the remainder is written off,
not chased) and claims them exactly once. Customer- and platform-caused
cancellations never reach it.

**The metric.** `cancelStatsFor(sellerId)` — one helper for the seller's
dashboard line and the admin's list, so both quote the same figure against
the same review line. 930 tests.

### 4.27 The seller panel, Shopify-shaped: five names, AI inside the work

12 Sep 2026. Rajat, looking at his own panel: *"bahut confusing UI hai seller
ke liye… AI Studio koi alag cheez lagta hai, idhar product management laga
hai… bade log aise nahi karte honge."* He was right. Gate: seller recruitment.

**References.** Shopify admin: Home · Orders · Products · Customers ·
Finances · Settings, and Shopify Magic is a button inside the product editor,
never a page. Seller Central: Catalog · Inventory · Orders · Payments ·
Performance; "Generate listing content" lives inside Add a Product. Meesho:
Orders · Catalog · Payments · Returns. All three call the money page
**Payments**; none has an "AI" item or a "Records" group.

**Built (Option A, his pick).** Sidebar is five nouns, no group labels:
**Home · Orders · Products · Payments · Settings**. *Products* has its own
tabs — **All products · Photo studio · Stock history** — so the AI studio is
where products are, not a place to go. Old addresses (`/seller/ai`,
`/seller/inventory`, `/seller/earnings`) redirect. **The model is visible
wherever AI works**: the Studio bar, the photo edits in the form, and now
**Write it for me** has a writer chip (Automatic → Gemini with nano behind it
· Gemini · gpt-5.4-nano) with the day's remaining drafts, and the result says
who wrote it. Home's **setup guide is the whole road**, numbered: Agreement →
pickup address → bank account → first product → share the shop link, each
step opening its page and ticking itself; under it one line, "how selling
works here", linked to the agreement.

### 4.28 AI beside every field, in any language

12 Sep 2026. Rajat: a seller who wrote the title in Hindi, or wrote English
badly, must be able to fix one field without regenerating the whole listing;
and whatever little they give - a photo, a name, a line in Hinglish - the
whole form should fill from it. Gate: seller recruitment (Meesho's sellers
write Hinglish; a form that only speaks English loses them at the first box).

**References.** Shopify Magic: a sparkle beside the title and beside the
description - improve, tone, translate - separate from "generate". Amazon's
listing assistant: per-attribute generate. Both keep the previous text
reachable.

**Built.** `POST /ai/refine { field, action, text }` → `utils/ai/refine.js`
(polish · translate · shorten · detail), same honesty checks as the draft
(no invented facts, purity claims flagged, only the allowed HTML), same daily
allowance, same Gemini→nano road and the writer chip's choice. `FieldAssist`
- the sparkle - sits beside Title and Description; every rewrite lands with
an Undo toast. "Write it for me" becomes **Write it again** after a draft,
works from keywords alone, and the prompt now reads the seller's words in
any language and always writes English. Live: a Hinglish description came
back as two clean English paragraphs. 940 tests.

### 4.29 The first day: a wizard, then one next thing

12 Sep 2026. Rajat: *"jaise hi ghuse sab samajh aa jaaye - kahan jaana hai,
kya karna hai, next kya hai. Main workflow taiyaar ho."* Gate: seller
recruitment - the first ten minutes decide whether the next Jaipur shop stays.

**References.** Meesho's supplier onboarding: a wizard - one screen, one job,
a step counter, no panel until done. Shopify's first-run Home: setup guide,
one step open at a time, progress bar; afterwards a Home that leads with the
single most urgent action. Seller Central's "Your seller journey" likewise.

**Built.** `Onboarding` wraps the seller panel: a shop with nothing listed
sees a 4-step wizard and nothing else - **1 The rules** (five lines + accept)
→ **2 Where the courier collects** (form on the same screen) → **3 Where the
money goes** (bank form, number typed twice) → **4 Your first product** (three
lines, one button) → *"Your shop is live"* with Copy-the-link. No skip; the
product form is the one page allowed through. A shop that has already listed
is never gated - Home's guide nags instead. Home is the dashboard first - **Next:** one line, one button, chosen in this order: an order to pack → pickup address →
bank account → an out-of-stock product → fewer than five products → share the
link; then the tiles; then, for a trading shop, setup as a **strip** - "3 of 5
left", a progress bar, the remaining steps as buttons - not a wall (Rajat,
later the same evening: "bidte hi setup form dikhana ajeeb hai"). The wizard's
steps other than the agreement carry "Do this later"; the strip keeps asking.
The product form's cards are numbered **1 Photos · 2 Words · 3 Category
· 4 Price and stock · 5 Details**, leads cut to one line, and the model
selector folded under "More" - the people who change it know to look.

### 4.30 Listing quality: the score, the fixes, the search words, and Google's own verdict

12 Sep 2026. Rajat: *"lalach deke madad bhi karni padegi - keywords, SEO,
Google pe upar aaye."* Gate: liquidity - Search Console said it plainly:
90 days, seven queries, all the brand name, no product word, 8 of 10 pages
not indexed.

**References.** Amazon's Listing Quality dashboard (a score with the next fix
on top), Etsy's listing score, Shopify's SEO preview; Search Console and
Merchant Center as the only data that is about *our* pages.

**Built.** One card at the top of the product form, `ListingQuality`:
1. **Score /100**, live from the form (`lib/listingScore.js`, mirrored in
   `backend/utils/listingScore.js` - fourteen checks, each a thing Google or a
   shopper reads: title words/colour/length, 1 and 3 photos, 90-word
   description with structure, category, colour, audience, size where the
   category needs it, brand or code, weight, three search words). The three
   biggest fixes on top, each a jump to its field, points shown.
2. **What people type** - `POST /ai/keywords`: 8-12 phrases an Indian shopper
   would type (type, colour, occasion, Hinglish spellings), green where the
   listing already carries them, the rest one tap into the new **Search
   words** field (tags), "Add all missing", and a title tip.
3. **How it looks in Google** - a result preview from title, category, price
   and the first line.
4. **Google, right now** (saved products) - `GET /seller/products/:id/google`:
   URL Inspection (indexed? state? last crawl), Merchant Center product
   status with Google's own issue text and help link, and the queries that
   showed this page. Own products only. Live for Pearl Maang Tikka: "not yet
   · URL is unknown to Google", Shopping approved, no queries - the honest
   starting line.

---

## 5. Structured data

GIVA's markup is the reference implementation for an Indian jewellery store and
we will match its shape: `Organization` + `Product` + `BreadcrumbList`, with
`ItemList` on the listing.

**Product / merchant listing** — required: `name`, `image`, `offers`.
Recommended and worth having: `brand.name`, `sku`, `mpn`, `description`,
`color`, `material`, `aggregateRating`, `review`, `category`.

**Offer** — required: `price`, `priceCurrency`. Recommended: `availability`,
`itemCondition`, `url`, `shippingDetails`, `hasMerchantReturnPolicy`.

**No GTIN, and that is fine.** Merchant Center: *"If you're the only seller of a
product or if your product is a store brand, it generally won't have a GTIN."*
We already send `identifier_exists: no`. Accept that seller-cluster experiences
are out of reach; product snippets, popular products and Images are not.

**The rule that governs all of it:** never let a fact exist *only* in schema.
searchVIU built a page with eight prices in eight locations and asked five AI
systems to find them — the price that existed only in JSON-LD **was found by
none of them**, Claude found zero of eight overall. And Ahrefs' difference-in-
differences study of 1,885 pages that added schema found **no citation uplift on
any platform** (AI Overviews actually −4.6%). Schema earns rich results and
feeds Merchant Center. It does not talk to AI. **Visible text does.**

---

## 6. Next.js 16 traps to avoid

Each of these is documented and each would cost a weekend to find:

- **Do the "does this product exist" check before any `await`** in `/products/[slug]`. Once streaming starts the response is committed to 200; a `notFound()` after that cannot become a 404 — Next injects `<meta name="robots" content="noindex">` instead and the docs warn *"some crawlers may label these responses as 'soft 404s'."*
- **Never put the LCP element inside a `<Suspense>`** — it cannot paint until the boundary resolves. Next's docs say so outright.
- **`next/image` needs `sizes`.** Without it the browser assumes `100vw` and downloads an oversized image, which is an LCP problem on exactly the mobile connections we care about.
- **`middleware.ts` is now `proxy.ts`** — rename the file *and* the export. Node runtime only.
- **`revalidateTag` takes two arguments now.** See §3.4.
- **Do not pin below 16.3.4.** 16.3.3 shipped two unauthenticated RCE fixes, one in the Image Optimization API.
- **Turbopack CSS ordering, issue #83941** — cascade order can differ between `next dev` and `next build`, open since Sept 2025, non-deterministic. This directly threatens Tailwind + shadcn. **Check the production build visually, not just dev.**
- **`next lint` is gone**; `next build` no longer lints. CI must run ESLint itself.
- Async request APIs are fully removed with no compatibility period, and the `upgrade` codemod does *not* migrate them.

---

### 6a. Asking "why" — the dialog behind every consequential action

Built 9 Sep 2026, in Rajat's order: read the old app, **set it aside**, study
the market, then map the old thing onto the market's answer.

**What I had shipped, and it was mine, not inherited:** `window.prompt()` and
`window.confirm()` in **nine places** - cancelling an order, refusing a return,
suspending a shop, recording a failed transfer, booking a courier, removing an
address. Browser dialogs cannot be styled or laid out, some browsers block them
outright, and on a phone a prompt is a system sheet with a tiny single-line
field - for text a seller is expected to write carefully, because a customer
will read it back.

**What the market does**

- **Named reasons first, free text second.** Flipkart's cancellation flow gives
  a list and a *"my reason is not listed"* box. A list is faster, reads back
  sensibly six months later, and can be counted. Free text alone produces "ok"
  and "not needed".
- **The button says what it does.** Nielsen Norman: label a confirmation with a
  verb and a noun - *"Cancel this order"*, never "OK" or "Yes". Vague labels
  make people map buttons to actions in their head, and that is where misclicks
  come from.
- **No "Are you sure?"** - it asks nothing the dialog has not already said.
- **Red only where something is destroyed.** Red on everything teaches people to
  ignore red.
- For genuinely dangerous operations NN/g suggests requiring a non-standard
  action (typing a name, say). **Not used here** - nothing in this panel is
  irreversible enough to earn that friction, and friction spent where it is not
  needed is friction ignored where it is.

**What survived from the old React app.** Its `ReasonModal` had two things worth
keeping and both are in the new one: a **minimum length**, because a one-word
reason makes a dispute impossible to settle afterwards; and a line telling
whoever is typing that **the other side will read it**, which changes what
people write.

**The result:** one `ActionDialog`, used by all nine. Reasons are written for
each action from what actually goes wrong here - "It never came back", "It came
back used or damaged", "A different item was sent back" for a refused return;
"Not dispatching orders", "Repeated cancellations" for a suspension.

Booking a courier is the interesting one: not destructive, but **irreversible in
the way that matters** - it spends real money from the Shiprocket wallet. So it
is confirmed, and deliberately not painted red.

**Not yet seen rendered in a browser.** It builds and lints, and it is a stock
shadcn Dialog, but every screen using it is behind a login I have not opened.

---

## 7. Order of work

Each step ships independently. `frontend/` stays live throughout.

| | Step | Why here |
|---|---|---|
| 1 | **Feed: add `color`, `gender`, `age_group`** | Not frontend, but it is live risk to 17 products in review. Do it first |
| 2 | Layout, header, footer, the six policy pages | Smallest surface, proves the shell |
| 3 | `sort` on the products API + a public delivery-estimate endpoint | Both pages need them; both are backend |
| 4 | `/products/[slug]` | The money page |
| 5 | `/shop` | How people reach it |
| 6 | `/` | New page, no existing behaviour to preserve |
| 7 | Port the 30 private routes | Mechanical: `'use client'`, `useNavigate`→`useRouter`, `<Link to>`→`<Link href>` |
| 8 | Cutover: point the domain at `web/`, delete `frontend/` | One copy of everything again |

**Not in this plan, deliberately:** payment, checkout logic, seller and admin
behaviour. Those pages get ported, not redesigned. The money paths are correct
and heavily tested; changing them while changing the framework would make any
failure impossible to attribute.

---

## 7a. This is two projects, not one — keep them apart

Half of what follows is **backend architecture**, not front end:

    User.role becomes a capability, not an identity
    the JWT changes shape
    roleMiddleware changes
    Google sign-in is a new auth path
    the products endpoint gains a sort parameter
    a public delivery-estimate endpoint appears

The other half is the interface. **They ship in separate commits.** If auth and
design change together and something breaks, there is no way to tell which one
did it - and auth is the part where a mistake logs the wrong person into the
wrong account.

---

## 7b. Third-party services — what we actually need

| Service | Verdict | Why |
|---|---|---|
| **Sentry** | **Yes** | There is no error tracking of any kind today. A 500 at checkout is invisible: Render's logs are ephemeral and nobody reads them. Free tier is 5,000 errors a month, which is more than this shop will produce. Smallest effort, largest blind spot removed |
| **Firebase (FCM)** | **Later, only for web push** | "Your order has shipped" as a browser notification. Free, but needs a service worker and a permission prompt, and it is worth nothing until there are orders to notify about. Not now |
| **Google Drive API** | **No** | Nothing to put in it. Product images are on Cloudinary, invoices are generated from the order, backups belong to Atlas. It would be a dependency in exchange for nothing |
| **Gemini** | **Already in** | Writes product descriptions. Free tier ran out at 16 products in one day, so the remaining 35 finish on a later day. Worth paying for only when drafting is a daily job rather than a one-off |

---

## 7c. The brand colour contradiction

`frontend/src/index.css` carries a comment saying:

> *"Marigold is kept deliberately - it is already the brand, and it is Jaipur's
> own colour, which is where this shop actually is."*

The values beneath it are **Tailwind blue** (`#2563eb`). At some point the ramp
was replaced and the comment was left behind, so the file argues for one colour
and ships another.

**Decision: go back to marigold.** Blue is the default every dashboard ships
with; it says "software". A warm gold says jewellery, and it sits with the
product photography instead of fighting it. The accessibility work in that
comment stands either way - the readable step is `-700`, not `-500`.

**The mark:** a cut stone - a table over a pavilion, two facet lines. Drawn as
SVG in `currentColor` so the header, a black invoice, a dark footer and the
favicon are one file rather than four that drift. `web/src/components/brand/Logo.jsx`.

---

## 8. Signing in

### 8.0 BUILT, 9 September 2026

Project `shopmaster-pro-508019`, client `ShopMaster Pro web`, origins
`https://www.shopmasterpro.in`, `https://shopmasterpro.in`,
`http://localhost:3000`. **No redirect URI** - the ID-token flow has no redirect
- and **the client secret is not stored anywhere**: verifying an ID token needs
only the client id, as its audience.

**No Google API had to be enabled.** The consent screen and an OAuth client are
the whole of it; the API Library is for other products.

What was built: `POST /auth/google` verifies the token with
`google-auth-library` and issues OUR session, the same one the password path
issues. Three cases - known Google account signs in, verified email links to an
existing account, nobody creates a customer. `User.googleId` is `sub`, never
email, and `password` became conditionally required so a Google account is not
forced to invent one.

11 tests. Two of them are the ones that matter:

- **A token issued for a DIFFERENT app is still a real Google token.** Without
  the audience check anybody who can get a token for their own app signs in here
  as that user.
- **`email_verified` must be true**, because accounts are LINKED by email:
  accepting an unverified address would let somebody claim one they do not own
  and walk into the account that has it.

And one found by running the real library: its own errors quote the token back -
*"Wrong number of segments in token: eyJ..."* - and that message was on its way
to the browser as a 401. It is logged now, and the person gets a sentence.

**Still to do:** the consent screen is in *Testing*, so only listed test users
can sign in and consent expires every 7 days. **Audience → Publish app → In
production.**

### 8.1 Google, on our own session — not NextAuth

**How it works.** Google Identity Services renders the button and One Tap; the
browser shows the accounts already signed in on that device. On success GIS
hands us an **ID token (a JWT)**. That token goes to `POST /api/auth/google` on
Express, which verifies it with `google-auth-library` (`verifyIdToken`, audience
= our client ID) and then issues **our own** session cookie, exactly like the
password path does today.

**FedCM is the transport, not a replacement.** Chrome now runs One Tap over
FedCM because third-party cookies are gone. The API we call is unchanged; what
changes is that the account chooser is drawn by the browser. Nothing to migrate.

**Key on `sub`, never on email.** `sub` is Google's permanent user id. Email can
change, and a Workspace admin can reassign an address to a different person —
matching on email is how one person ends up inside another's account. Store
`googleId = sub`; use email only to *link* to an existing account, and only when
`email_verified` is true.

**No NextAuth / Auth.js.** It would create a second source of truth for sessions
alongside the Express JWT we already issue, and every authorisation check in the
backend reads that JWT. Auth.js is also in maintenance mode — Better Auth took
over in Sept 2025 (Vercel acquired it July 2026). Adding a dependency in
maintenance to duplicate something that works is two mistakes.

**Email/OTP stays.** A link opened inside the Instagram or Facebook in-app
browser gets `403 disallowed_useragent` from Google — those webviews are blocked
outright. Instagram is where this shop's traffic will come from, so Google
sign-in can never be the only door.

**One manual step, and it is a hard gate:** the OAuth consent screen must be
published to **In production**. While it is in *Testing*, sign-in is capped at
100 users and consent expires every 7 days — customers would be silently logged
out each week.

### 8.2 What the screens are

| Screen | What it holds |
|---|---|
| Sign in | Google button first, then email + password. Not a modal — a real route, so it can be linked to and returned from |
| Create account | Same two paths. Nothing about selling appears here |
| Forgot password | Already exists; carried over |

There is no "sign up as a seller" choice anywhere on these screens. See section 9.

---

## 9. One account, two roles

### 9.0 BUILT, 8 September 2026 — and what the research actually said

Rajat asked whether the big shops do it this way before agreeing. The honest
answer is **split**, and two of the names he listed are not marketplaces at all:

| Platform | One account for buying and selling? |
|---|---|
| **Amazon** | **Yes.** Their own registration guide says you can create the selling account with the same email and password as your customer account, and Seller Central forums confirm the buyer account then stays linked to the seller account permanently |
| **Etsy** | **Yes**, explicitly: *"You'll use this account to run your shop and to buy from other makers on Etsy"* |
| **eBay** | **Yes** - personal to business is a one-way upgrade of the same account |
| **Flipkart** | **No.** Identity is keyed on mobile + email; a separate seller account needs a different mobile number |
| **Meesho** | **No.** The supplier panel is its own registration at supplier.meesho.com |
| **GIVA, Tanishq, V-Mart** | **Not applicable** - single-brand shops. They have no sellers, so they cannot be evidence either way |

So it was not settled by copying. What settled it were our own facts: the house
shop **sells here and buys here**, and its account was answered 403 by every
customer route. And a shopper who wanted to sell had to register again with a
second email, ending up with two order histories and two passwords for one
person. Amazon and Etsy show the model works at scale; Flipkart and Meesho show
that a second account is still possible for anyone who wants one - a different
email is still a different account here too.

**What was built**

- `backend/utils/capabilities.js` - buying is not a role (anybody signed in can
  buy); selling is a capability granted by the **Seller record**, which is the
  thing an admin already approves; admin stays a role.
- `roleMiddleware` asks what an account CAN DO instead of comparing `role` to a
  list. Same call sites, same downstream gates: `checkSellerStatus` still blocks
  suspensions and `requireApprovedSeller` still blocks unapproved listing.
- `POST /auth/become-seller` - selling added to an account that already exists.
  It creates the application; it does not approve anybody, and it does not touch
  `role`.
- `GET /auth/me` returns the capabilities, and the header, both guards and the
  /sell page draw from them.
- **An admin is deliberately NOT a shopper.** The platform's own account buying
  through the platform muddles every report that counts orders.

**A data leak this change would have caused, caught before it shipped:**
`inventoryController` scoped stock history with `req.user.role === "seller"`.
Once selling stopped being a role, a seller whose `role` still said "customer" -
now the normal case - would have fallen through to the ADMIN branch and been
handed **every other seller's stock movements**. The test is inverted now:
anybody who is not an admin sees only their own.

**Proved against a running server, not asserted:** a seller adds to a cart
(200, was 403); a customer is refused a seller route (403); applying returns
201, applying twice returns 409, and afterwards the account has `seller=true,
approved=false`, can OPEN the dashboard (200) but cannot list a product (403) -
and its cart still answers 200. 15 new tests, 821 in total.

### 9.1 The change

Today `User.role` is a single enum, so an identity *is* a role and one email
cannot both buy and sell. the house shop is a seller on this platform
and also a customer of it — the model contradicts the business it runs.

**Role becomes a capability, not an identity.** The `Seller` document already is
the capability record: it carries `isApproved`, `kycStatus`, `status`. Nothing
new needs inventing. The user has a seller capability if a Seller document
exists for them and is approved.

- The JWT carries the **active context**, not the user's permanent nature.
- `POST /api/auth/switch-context` re-reads the Seller record from the database
  and re-mints the token. It never trusts a context the client asks for.
- No endpoint reads a role from the request body. (OWASP calls the opposite
  pattern broken function-level authorisation; it is the most common way a
  marketplace gets a fake seller.)

**Evidence this is how it is done:** Etsy — *"You'll use this account to run your
shop and to buy from other makers on Etsy."* eBay: personal → business is an
account-type **upgrade**, one way. Auth0, Clerk and WorkOS all model this as a
membership record attached to a user, never as a field on the user. Nobody
ships `role: buyer | seller`.

### 9.2 What the interface does with it

One account, one sidebar, and the sidebar's contents come from what the account
can do:

- Customer only → orders, wishlist, addresses, and a single **"Sell on
  ShopMaster Pro"** entry at the bottom.
- Seller (approved) → a context switcher at the top of the sidebar. Switching is
  a page change, not a different login.
- Seller (pending) → the switcher shows, disabled, with the application status.
- Admin → unchanged; it stays a separate area.

### 9.3 Logged out

A visitor who has never signed in sees the customer sidebar and can browse
`/shop`, open any product, and add to cart. Sign-in is asked for at **checkout**
and nowhere earlier — a marketplace that demands a login before it shows a price
has no chance of a Google click converting.

> **Not researched.** The agent tasked with logged-out marketplace navigation
> died on a session limit. The above is a judgement call from how Amazon,
> Flipkart and Myntra behave, not from a written source. Cheap to change later.

---

## 10. Becoming a seller — an upgrade, not a signup

Reached from **"Sell on ShopMaster Pro"** inside an account that already exists.
The person is already signed in, so we ask only for what selling needs.

**Two tracks, because most small Jaipur sellers have no GSTIN:**

| Track | Who | What it means |
|---|---|---|
| **GSTIN** | Registered sellers | Normal. Sells anywhere in India |
| **Enrolment number** (Notification 34/2023) | Turnover under ₹40 lakh, PAN, no GSTIN | **Intra-state only** — a hard lock in code, not a warning in a paragraph. Rajasthan buyers only |

**A GST finding that closes off a route we discussed:** imitation jewellery is
**HSN 7117 — 3% GST, taxable, not exempt** (Notification 09/2025-CTR, Schedule
IV). The "sell only GST-exempt goods so no registration is needed" path does not
exist for this catalogue. Only lac/shellac, glass and plastic bangles are
nil-rated. **On the CA list.**

---

## 11. A CMS — not yet

Verdict: **premature.** ~50 products and six static pages do not justify one.
The trigger for a CMS is *a non-technical person who needs to publish*, not a
number of pages — and today the only publisher is the developer.

For the record, so it isn't re-researched: Sanity Free and Contentful Free are
both genuinely $0 and would work. Strapi Cloud has no free tier. Payload is MIT
and self-host only (and has joined Figma). None of that changes the verdict.

---

## 12. Hosting the Next app — what to create, when, and what it costs

### What exists today, and it is right

| Service | Type | Plan | Carries |
|---|---|---|---|
| `shopmaster-pro` | **Static Site** | Free | `shopmasterpro.in` + `www.shopmasterpro.in`, both verified, both with certificates. Apex redirects to www |
| `shopmaster-api` (Singapore) | Web Service | Free | `shopmaster-api-sg.onrender.com` |
| `shopmaster-api` (Virginia) | Web Service | Free | The old API. Delete once Singapore has run clean for a few days |

The DNS is two CNAMEs (`@` and `www`) at Hostinger pointing to
`shopmaster-pro.onrender.com`, with `216.24.57.1` as the A-record alternative.
That is exactly how Render's own documentation says to do it, and both are
showing *Verified · Certificate Issued*. **Nothing here was done wrong.**

The React app reads exactly two environment variables, and both are correct:
`VITE_API_URL` (the Singapore API) and `VITE_RAZORPAY_KEY_ID`. The Razorpay
**key id** is public by design — it is meant to be in the browser. The *secret*
is not here, and must never be.

### Why the Next app cannot simply take a free service

A static site is always on. A **free Web Service is not**: it spins down after
15 minutes of no traffic, and the next request waits ~50 seconds for it to wake.

Googlebot treats a server that takes 50 seconds as an unhealthy one, and it
crawls a shop with a handful of visitors a day at exactly the times it is
asleep. Moving to Next in order to be indexed better, and landing on a service
that is asleep whenever Google calls, would leave us **worse off than the
static site we already have**.

> *Recorded earlier and NOT re-verified today: that Render also serves a
> `Disallow: /` robots.txt for a spun-down free service. The cold start alone
> settles the decision, so this was not worth re-testing.*

**Static export (`output: 'export'`) is not the way out.** It would give up
exactly what we moved for: pages rendered per request, on-demand revalidation
when a price or stock changes, and the API proxying the product page needs.

### So the plan is

| When | What |
|---|---|
| **Now → the pages are built** | Nothing on Render. `npm run dev` locally is enough, and every page so far is static HTML anyway |
| **Optional, any time** | A **free** Web Service named `shopmaster-web`, on its `onrender.com` subdomain, **no custom domain**, so it can be opened on a phone. It must ship `noindex` while it is a preview: two copies of the shop in Google's index is a self-inflicted duplicate-content problem |
| **Cutover, October 2026 at the earliest** | Upgrade that service to **Starter (~$7/mo)** and move the domain to it. It cannot happen sooner: the card was removed from the workspace and Render will not accept a new one until **1 Oct 2026** |

### The cutover, in order — nothing here is guesswork

1. Next service on **Starter** and confirmed awake on its `onrender.com` URL
2. Its environment set: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_RAZORPAY_KEY_ID`,
   `NEXT_PUBLIC_SITE_URL=https://www.shopmasterpro.in`
3. `noindex` removed
4. Move `www.shopmasterpro.in` **and** `shopmasterpro.in` from the static site
   to the Next service; re-verify both, wait for both certificates
5. Watch Search Console for a week. **Keep the static site running** — it is
   free, and it is the way back if something is wrong
6. Only then delete `frontend/` from the repo

**The one thing that must not change across the cutover: the URLs.** Every
product URL, every category URL and all six policy URLs stay exactly as they
are. A redesign that also renames pages throws away whatever ranking those
pages have earned, and this shop cannot afford to lose any.

---

## 13. Where the work has actually reached

Updated as it moves. The order is section 7's.

| # | Step | State |
|---|---|---|
| 1 | Feed: `color`, `gender`, `age_group` | ✅ Live and verified — 17 items, 16 with a colour |
| 2 | Layout, header, footer, six policy pages | ✅ Built, all static. Not yet on a domain |
| 3 | `sort` on the products API + public delivery estimate | ✅ Built, 791 tests |
| 4 | `/products/[slug]` — the money page | ✅ Built and rendering live data. Server-rendered; price, stock, description and both JSON-LD blocks are in the HTML |
| 5 | `/shop` | ✅ Filters, server-side sort, removable chips, numbered pages, a real empty state. Filtered views carry `noindex, follow` |
| 6 | `/` | ✅ Hero with a CSS-only effect, categories from the live tree, newest products, the shop's real address, and the Organization record |
| 7 | Port the 30 private routes | ✅ **Done.** Customer, seller and admin - 36 pages, every React route mapped. See section 13a |
| 7a | Backend the interface needed | ✅ Google Sign-In, role-as-capability, become-a-seller, public seller pages, verified-buyer review check - all built and tested (sections 8.0, 9.0) |
| 7b | Things the React app never had | ✅ Search with suggestions (4.11), mobile drawer (4.6), panel sidebars (4.12), dark mode + new palette + jharokha mark (4.7, 4.9, 4.14), loading states (4.13), AI listing and photo tools for sellers (4.16), product form to the Shopify/Amazon standard, seller Dashboard/Orders/Settings to the same standard (4.19), `web/DESIGN.md` |
| 8 | Cutover - see section 12 | ☐ **The only thing left.** Blocked until Oct 2026 (paid Render web service). Production still serves the React app; `web/` runs on localhost only |

**Owed on the product page, and deliberately not faked:**

- **Verified-purchase badges.** The plan asks for them; the `Review` model has
  no such field. Rather than print a badge that means nothing, the reviews show
  name, date, rating and text only. Adding the flag is backend work: set it when
  the reviewer has a delivered order containing that product.
- **No image showing a piece worn, and no dimension slide.** Both are Baymard
  findings worth acting on and both need photography, not code.

Backend work that the interface needed (section 7a) - Google Sign-In,
role-as-capability, seller onboarding - is done; see the table above.

**Still open, and Rajat's call:** the seller RTO/performance page (when), a
buyer-protection line on the product page (copy), buyer-seller messaging
(large; later). The verified-purchase badge is a small backend flag and can be
done any time.

**22 Sep 2026 - the experience layer (E1-E4) and the sections editor (S2, S4),
built overnight on the 21 Sep decision.** References named per piece: card
(Myntra hover second image and quick add, Meesho/Zara tile "+", Amazon and
Flipkart rating line), cart drawer (Zara, Myntra, every Shopify theme; Baymard
on cart-confirmation revisits), gallery (Zara/Myntra in-place magnify, Baymard's
image-zoom finding, a black edge-to-edge lightbox), motion (Material/Apple
duration bands, Commerce-UI's motion-in-ecommerce: route rise, stagger, press,
fly-to-cart, one rationed celebration each for buyer and seller), discovery
(Amazon "recently viewed", Myntra "complete the look" at one shop's range),
editor (Shopify theme editor pickers + preview). Two ideas were dropped against
the system: a warm hero surface (DESIGN.md forbids warm UI hues) and automatic
photo clean-up (the media manager's human-in-the-loop rule). Two-step sign-in
(Shopify staff 2FA) and DPDP-style delete-and-retain landed the same night;
rows 2.65-2.67 and the Option A line in WHAT-IS-LEFT hold the details. Checked
at 1440 and 390, light, on dev data; the e2e smoke suite is green in CI.

---

## 13a. Before `frontend/` can be deleted

Rajat's plan, confirmed 7 Sep 2026: **the React app goes entirely.** `web/`
serves the domain, Render runs it, and `frontend/` is removed from the repo.

The React app answers **37 routes**. As of 8 September 2026, **every one of them
has a home** - `web/` has 36 pages, plus redirects for the paths that were
renamed. What follows is the mapping, so the deletion can be checked rather than
felt.

| React route | Next route | |
|---|---|---|
| `/`, `/shop`, `/products/:id`, 6 policy pages | same | ✅ server-rendered now |
| `/login`, `/register`, `/verify-otp` | `/login`, `/register` | ✅ verify is a step inside register |
| `/forgot-password`, `/reset-password` | same | ✅ **every password email links here** |
| `/customer/cart` → `/cart`, `/customer/checkout` → `/checkout` | | ✅ redirected |
| `/customer/orders`, `/customer/orders/:id` | `/orders`, `/orders/:id` | ✅ redirected |
| `/customer/orders/:id/bill` | `/orders/:id/bill` | ✅ Bill of Supply, print-styled |
| `/customer/addresses` → `/addresses` | | ✅ |
| `/customer/wishlist` → `/wishlist` | | ✅ |
| `/customer/dashboard` | `/orders` | ✅ redirected - that is what it was opened for |
| `/seller/dashboard` → `/seller` | | ✅ |
| `/seller/orders`, `/seller/orders/:id` | same | ✅ |
| `/seller/products`, `/seller/products/:id` | same, **plus `/seller/products/new`** | ✅ a seller can list a product at last |
| `/seller/earnings` | same | ✅ four numbers and the bank details |
| `/seller/settings` | same | ✅ pickup address, free delivery |
| `/seller/inventory-logs` → `/seller/inventory` | | ✅ |
| `/admin/dashboard` → `/admin` | | ✅ |
| `/admin/manage-sellers` → `/admin/sellers` | | ✅ approve, suspend, commission |
| `/admin/orders` | same | ✅ **and disputes, which had no screen before** |
| `/admin/payouts` | same | ✅ |
| `/admin/categories`, `/admin/coupons` | same | ✅ |
| `/admin/inventory-logs` → `/admin/inventory` | | ✅ |

**Old URLs are 308 redirects** in `next.config.mjs`. They are behind a login so
there is no ranking to lose - but a customer who bookmarked their orders page
and gets a 404 has no way to know the shop still works.

**What is NOT parity, and is deliberate:**

- **Toasts.** The React app popped a toast for every action. Here the answer
  appears next to the thing that caused it, in an `aria-live` region. A toast
  that has already faded is an error message nobody read.
- **`/customer/dashboard`.** A page of links to other pages. The header does
  that.
- **Size filter.** Never existed; now needed because clothing sellers are
  coming. Backend work, recorded in section 3.5a.

## 13b. What "moving to shadcn" actually meant

The move is not cosmetic and it is not a component library for its own sake:

- **Every button is `<Button>`**, with variants (default, outline, ghost, link,
  destructive) instead of nine different hand-written class strings that had
  already started to disagree with each other.
- **Every text field is `<Input>` / `<Textarea>` with `<Label>`**, so focus
  rings, invalid states and disabled states are defined once.
- **Native `<select>` is KEPT deliberately.** shadcn's Select is a rich Base UI
  component, and on a phone the native element opens the operating system's own
  picker - faster, familiar, and accessible without any work. A custom
  dropdown is worth it only where the options need pictures or grouping, and
  none of ours do.
- **The codemod that did it is recorded here because it went wrong once:**
  the first version matched `<button ... >` with a regex, and an `onClick`
  containing an arrow function has a `>` inside `=>`. It cut five files in
  half. The second version walks the tag, tracking quotes and brace depth, and
  only treats a `>` at depth zero as the end. Regexes cannot parse JSX.

---

## 14. The three panels, and who each one is for

> **Status, 12 Sep 2026.** Written 7 Sep as the research that decided the
> panels. The ❌ and ⚠️ cells in the tables below are **what was true that day**:
> every screen they list as missing has since been built (`/seller/products/new`,
> `/seller/earnings`, `/admin/sellers`, `/admin/orders` with disputes,
> `/admin/payouts`, `/admin/categories`, `/admin/coupons`). What is still open
> from this section — the RTO/performance page, POD evidence on the dispute
> screen — is in `WHAT-IS-LEFT.md`. The rules in 14.4 stand.


Written 7 Sep 2026, after Rajat pointed out - correctly - that this was the one
part of the plan with no research behind it. The customer research in section 4
was done; the seller and admin research died on a session limit and was recorded
as unverified in section 14. This closes that hole.

The audiences narrow at every step, and so does what each panel owes its user:

| Panel | Seen by | What it is judged on |
|---|---|---|
| Customer | Everyone, most of them from Google | Whether a stranger trusts it enough to pay |
| Seller | A handful of people, daily, for hours | Whether the day's work can be finished without leaving the page |
| Admin | Rajat, and later one or two others | Whether he can find out what happened, and put it right |

### 14.1 What the seller panels of Amazon, Flipkart and Meesho actually contain

Read from their own documentation and guides, not from memory:

- **Amazon Seller Central** — top navigation is Catalog, Inventory, Orders,
  Advertising, Reports, Performance; the left menu adds Pricing, Growth,
  Analytics, Shipments, Payments, **Account Health**, Brands and Learn.
- **Flipkart Seller Hub** — order management (accept, process, message the
  buyer), inventory and catalogue, and a payment/account-health overview.
- **Meesho Supplier Panel** — Orders sorted by state (new, dispatched,
  delivered, cancelled), Catalog with a price recommendation tool, **Payments
  with settlement schedule, TDS and reconciliation against bank credits**, and
  **Returns/RTO** with quality flags, where a high RTO rate demotes a listing.

**The shape common to all three: Orders → Catalogue → Payments → Returns →
Performance.** Everything else is theirs to sell (advertising, brand tools).

### 14.2 What we have, and what is missing

| Their section | Ours | Verdict |
|---|---|---|
| Orders by state | ✅ `/seller/orders`, per-fulfilment status, ship / cancel / return actions | Done |
| Catalogue | ⚠️ list + stock only | **Add/edit product is missing** - a seller cannot list anything without an admin |
| Payments / settlement | ⚠️ per-order payout state | **No payments PAGE**: no settlement list, no "what is coming and when", no reconciliation. `/seller/earnings` and `/seller/payout-details` exist and nothing calls them |
| Returns / RTO | ✅ actions in the order card | Done, but no separate view and **no RTO rate** |
| Performance / account health | ❌ | The one to copy last, and the one that matters when there are three sellers instead of one |
| Advertising | ❌ | Not ours to build. Deliberately never |

**The single largest gap is a seller cannot add a product.** Every one of the
three panels is built around that action; ours has an API for it (`POST
/seller/products`) and no screen.

### 14.3 The admin panel is a different job

Sharetribe and Mirakl describe the operator's panel as: **user management,
transaction monitoring, dispute handling, commission and product approval,
vendor onboarding, and settings**. Not a bigger seller panel - a *supervisor's*
panel.

Our API already has all of it, and none of it has a screen in `web/`:

| What an operator must be able to do | Our endpoint | Screen |
|---|---|---|
| Approve, reject, suspend, reactivate a seller | `/admin/sellers/*` | ❌ |
| Set one seller's commission | `PATCH /admin/sellers/:id/commission` | ❌ |
| Look at any order, and cancel one | `/admin/orders`, `/admin/orders/:id/cancel` | ❌ |
| **Decide a dispute** | `POST /admin/orders/:id/dispute/resolve` | ❌ |
| See who is owed money, and pay them | `/admin/payouts/payable`, `/admin/payouts`, mark paid/failed | ❌ |
| Categories | `/admin/categories` | ❌ |
| Coupons | `/admin/coupons` | ❌ |
| Platform analytics | `/admin/analytics` | ❌ |

**The order these get built, and why:**

1. **Payouts** - real money, owed to real people, and today it is settled by
   reading the database. Nothing else on this list can lose someone their
   earnings.
2. **Disputes** - the referee. A customer and a seller disagreeing has no
   resolution path in the new app at all.
3. **Sellers** - approve, suspend, set commission. Needed the day Rajat's friend
   applies, which is the reason this section exists.
4. **Orders** - look anything up, cancel when it has gone wrong.
5. **Categories and coupons** - housekeeping. Rare, and survivable by hand.
6. **Analytics** - last. It is the only one where being wrong costs nothing.

### 14.4 The rules all three panels share

- **The server decides, the panel draws.** Every button's existence comes from a
  flag the API sent - `canCancel`, `canReturn`, `canDeclareDelivered`. A button
  that promises what the API will refuse is worse than no button, and this
  codebase has shipped that bug twice already.
- **Server error text is shown verbatim.** "Wallet balance too low" is
  actionable; "something went wrong" has somebody pressing the same button all
  afternoon.
- **Money is shown per seller, never per basket.** In a split order the basket
  total is partly another seller's money.
- **Anything that spends money is a button with a confirmation** - booking a
  courier, booking a return pickup. Never a side effect of a status change.
- **noindex, nofollow on both panels.** Neither is meant for search, and every
  crawl of them is crawl budget this shop does not have.

---

## 15. What we could not verify

Written down so nobody later mistakes it for fact:

- **Jewellery return rate ~4%** — single unverified source, and commercially the most important number here. Measure it from our own orders before writing policy around it.
- **India mobile traffic share** — StatCounter read directly says 64.45% (Aug 2026); blogs routinely attribute 76–80% to the same source. Using ~65% as a conservative floor.
- **"Sticky add-to-cart lifts mobile conversion 5–12%"** and **"Baymard thumb-zone research"** — both are widely quoted and **neither exists**. We are adding the sticky bar because all three D2C competitors have it, not because of a number.
- **Delivery-date conversion lifts (+12% to +25%)** — all vendor case studies, no controlled research.
- **Legal Metrology (Packaged Commodities) Amendment Rules 2026**, in force 1 July 2026, reportedly require country of origin, net quantity, manufacturer name and address to be displayed by e-commerce entities, and possibly a country-of-origin *filter*. Melorra, Palmonas and Myntra all show such a block today. **The gazette text could not be retrieved. This is a question for a lawyer, and it is on the CA list.**
- **Logged-out marketplace navigation** - that research pass was cut off by a session limit and never returned findings. (The seller/admin panel research was re-run on 7 Sep and is now section 14.) What section 9.3 says about logged-out browsing is reasoning from competitor behaviour, not a sourced finding. Worth a re-run before the sidebar is built.

### 4.31 Admin → Google (12 Sep 2026)

**Reference:** Search Console's *Pages* report (counts on top, table sorted problems-first) and Merchant Center's *Needs attention* list, joined on our product id. **Goal:** liquidity — a product page Google has not indexed or Shopping has disapproved sells to nobody, and until today nobody could see which ones.

- `GET /admin/google/products` — one Merchant Center listing call + URL Inspection per product (6 at a time, per-URL memory 12 h, whole answer 6 h; first request answers `202 building`, the page polls). Three tiles (in the index / approved for Shopping / checked when + *Ask Google again*), then the table: product · seller · Google index (with Google's own coverage state) · Shopping (with the issue text and Google's "how to fix" link) · last crawl. Tabs *Needs attention* / *All products*.
- Honest about the cutover: today every row is "URL is unknown to Google" because the `/products/<slug>` addresses go live in October; the tile says exactly that instead of showing a red zero.
- Also today: Atlas Search behind the suggest box and the shop search (`utils/atlasSearch.js`, regex fallback), the Shopping | Selling | Admin RoleSwitch in both headers, `backupDb.js` / `ensureSearchIndex.js`, product schema names the shop as the seller (G4 verified).

### 4.32 The three navigations against the references (13 Sep 2026)

Rajat: the seller sidebar had become too thin; check admin and customer the same way. **References:** Meesho supplier panel, Flipkart Seller Hub, Amazon Seller Central's 2026 workspaces and Shopify admin for the seller; CS-Cart Multi-Vendor, Dokan and Mirakl operator for the admin; Amazon, Flipkart, Myntra and Meesho account menus and apps for the customer (table and sources in WHAT-IS-LEFT §3a).

- **Sidebar UI** (`PanelNav`, `PanelIdentity`, `PanelShell`): identity block on top (shop name / "Platform admin" — Shopify's store block), grouped headings, **count badges** fed by `/seller/nav-counts` and `/admin/nav-counts` every minute (Orders 2, Returns & issues 4 — Shopify/Meesho), sub-items under the active parent (Products → All · Photo studio · Stock history; the tab row now shows only on phones), Account group **pinned to the bottom** (Shopify's Settings), active item with a left accent bar plus the tint.
- **Seller — 9 items in 5 groups:** Home · Selling (Orders, **Returns & issues**) · Catalogue (Products, **Promotions**) · Money (Payments) · Account (**Performance**, Settings, **Help & rules**). New pages: `Issues.jsx` (returns / disputes with the 72-h clock / delivery problems), `Promotions.jsx` (seller-funded coupons, live at checkout, on /coupons and in the Google feed), `Performance.jsx` (Amazon Account Health: seven numbers against the rulebook, graded), `Help.jsx` (rules in one screen, eight questions, WhatsApp/email/phone).
- **Admin — two additions:** Catalogue → **Products** (every seller's catalogue with the listing score; Weak / Out of stock / Hidden), People → **Customers** (orders, spend, cancels, disputes, a stated flag rule, block/unblock with a reason).
- **Customer:** header = search · ♥ · bag · account (no "Shop"/"Contact" words); account menu in Flipkart's order (Orders, Saved, **Coupons**, **My reviews**, Addresses, **Account**, **Help**); new pages `/account` (name, password, **delete my account** — DPDP erasure, anonymised), `/reviews`, `/coupons` (public), `/help`; **bottom tab bar** on phones (Home · Shop · Saved · Bag · You) — the Flipkart/Meesho/Myntra app pattern.
- Backend: `controllers/panelController.js`, `utils/performance.js` (+ tests), `PATCH/DELETE /auth/me`, `POST /auth/change-password`, `GET /public/coupons`, `User.isBlocked` honoured by login and the auth middleware.

### 4.33 Shop filters (13 Sep 2026)

Rajat: the filter rail was a text list - "bakwaas tarika, mazaa nahi aa raha". **Reference:** Myntra's left rail and Flipkart's, Amazon's 2023 price slider, Baymard's filtering study. Built: folding sections with an on-count pill; checkbox-look rows that are still links (URLs stay shareable and crawlable); counts in quiet grey; **colour swatches** from a name→colour map (multicolour as a conic wheel), ring when selected; sizes as pill chips; **price as a two-thumb slider** (two native range inputs on one track, no library) with the typed boxes under it, applying on release/Enter; ratings as five stars; options with zero results not shown (dead-end rule). Applied chips are tinted with an × icon. **Phones:** a "Filters · N" button beside Sort opens the same panel in a left sheet (Myntra/Flipkart app); picking an option closes it.
- **Correction the same morning (Rajat):** category showed checkboxes but allowed one pick — a control lying about itself. Now: **category is a tree** (Amazon "Department" / Flipkart rail): inside a department only that branch shows, current in bold with an accent, "‹ All categories" above; the subcategory chip row above the grid stays on phones only. **Colour and size are real multi-selects** (`color=Gold,White`, server `$in`), rows with a checkbox + swatch; **rating is a radio** (one "at least N"). Every control's shape now says how many you may pick.
- **Dependent facets (13 Sep):** already the case — every facet is counted with all the other filters applied except its own, per category; zero options hide. Added the missing one: **rating counts** (`ratings: {4, 3}`) with the same rule, so "4★ & up" greys out with a 0 instead of leading to an empty page. Changing category clears refinements (previous note).

### 4.34 The category tree and who tends it (13 Sep 2026)

**Research:** Google Product Taxonomy (the 21 top levels Merchant Center classifies by), Flipkart / Meesho / Myntra / Amazon India department menus, and what Jaipur makes. **Result:** 23 main categories, 168 sub-categories (`backend/config/taxonomy.js`) - the Indian marketplace spine (Women's / Men's / Kids, Jewellery, Footwear, Bags, Watches, Beauty, Health, Electronics, Home & Kitchen, Furniture, Sports, Toys, Books, Grocery & Gourmet, Pets, Automotive, Garden, Musical Instruments) plus three the others do not lead with and Jaipur does: **Handicrafts & Art** (blue pottery, block prints, marble, lac, miniatures), **Puja & Festive**, **Gifts**. Every branch carries Google's own category path; the Merchant feed now sends `google_product_category` and a parent > leaf `product_type`. Storefront strips and tiles show only categories with products, so the wide tree costs nothing until it fills.

**Who manages:** the admin (create / rename / hide / Google path). A seller picks a leaf in the product form (type-to-search) and, if it is missing, files a request under the picker - name, main category, one line; the admin sees it on Categories with Create / Decline and the seller sees the answer in the same spot. Amazon, Flipkart and Meesho keep the taxonomy in the platform's hands for the same reason: two sellers naming one thing two ways breaks browsing and Google.

### 4.35 Get found on Google - the seller's workspace for the outside world (13 Sep 2026)

**Why:** everything set up for the house shop in September took the admin two evenings in twelve tabs. Rajat: a second seller cannot do that, and without it Google gives them nothing - so make it a guided workspace, short and sweet, benefits first, in order. **References:** Shopify's "Online store → Preferences" and its Google & YouTube channel checklist, Amazon's Account Health and Listing Quality dashboards, Etsy's Shop Manager "Marketing → SEO" tips, Google's own GBP setup flow.

**The split (the honest part):** the PLATFORM owns the plumbing for every shop - server-rendered pages with Product schema, sitemap, Search Console/URL Inspection, the Merchant feed with Google product categories, the promotions feed, Customer Reviews, Analytics. The SELLER owns the ten things only they can do. The page (`/seller/grow`, CATALOGUE group) shows both: a score ring and the one next step (`Do it`), the ten steps with **ticks measured from their data** (`controllers/growController.js`: listings ≥ 80, 3+ photos, search words, an About ≥ 80 chars, profile links, city shown, 10 reviews, a video, a live promotion, a GBP link), each with the benefit, the two-minute how, and a link into the panel; the **ten-step Google Business Profile guide** with a copy button for the shop URL; a copyable WhatsApp review message; the weekly habits; and "Already done for you".

**What it needed underneath:** `Seller.about / links / showLocation` (Settings → *Your shop on the web*, `#web`; links validated by host - a "facebook" link must be facebook.com), the public shop page shows the About, the city (never the address) and the profile chips, and emits an **OnlineStore JSON-LD with `sameAs`** - the one line of structured data that is about the seller, not the platform. the house shop's page now carries its Instagram and GBP links and "Jaipur, Rajasthan". Verified live: score 24 → 64 after About, links and city were set.

**Admin's side:** unchanged and platform-level - `/admin/google` (index, Shopping, traffic, speed), Merchant Center, Search Console, GA4, the feeds. The admin never fills a seller's About; the admin watches the numbers.

### 4.36 Built for who actually runs it (13 Sep 2026)

Rajat: he works Monday–Friday and manages on weekends; a family member - a 1970s-generation shopkeeper, at home, on a phone, new to this - runs the house shop day to day. Both are "the seller"; he is also the admin. Four things followed:

- **The seller's phone buzzes** (`utils/notifySeller.js`): new order, return requested, dispute opened → an email in Hindi then English with one button to the order. The template had existed since the React days and nothing sent it.
- **Saturday 8 AM digest to the admin** (`jobs/weeklyDigest.js`, cron Asia/Kolkata; `GET /admin/digest` to preview): the week in numbers, then "needs you this weekend" with links. Read over tea; open the panel only when something does.
- **Hindi in the seller panel** (`lib/i18n.js` + `i18n.hi.js`, no library - `t('Orders')` with the English as the key and as the fallback; हिं/EN toggle in the panel bar, remembered per device). Done so far: nav, identity, page headers, Home, order actions, product form labels and the AI button. Untranslated strings simply stay English - the rest follows page by page.
- **सीखें / Learn** (`/seller/learn`): five lessons in Hindi (English under the toggle) - an order came in; adding a product from a photo; a return; when the money comes; asking for and answering reviews - each in five steps with the button that does it. Meesho's Learn and Amazon's Seller University do this with video; text loads on any phone.

### 4.37 Settings - configuration out of the code (13 Sep 2026)

Rajat: "har chhoti cheez ke liye code me na aana pade" - and it is how every platform is built (Shopify Settings, WooCommerce Options, Magento Configuration): a settings document behind an admin page, the code holding the defaults, the hierarchy admin > seller > customer. Built: `models/PlatformSettings` (one document) with five blocks - **Who we are** (name, contact, address, hours, GSTIN), **Where else we are** (sameAs links), **Seller rulebook** (the eight numbers; saving a change **bumps the agreement version** and every seller accepts again - `config/sellerRules` is now a live object loaded from the document), **Switches** (COD, same-day, seller signup, free-delivery threshold, representative shipping rate - enforced by the API, not only hidden), **Announcement bar**. `/admin/settings` (pinned at the bottom of the admin nav), `GET /public/settings` for the storefront (5-min cache). Consumers so far: Footer, Contact, Help, the home page's trust block and Organization schema, the announcement bar above the header, checkout's COD option, the /sell page, the Merchant feed's shipping rate. Hindi toggle scoped to the seller panel only.

### 4.38 Ask ShopMaster - the assistant that learned the platform (13 Sep 2026)

Rajat: not a dictionary of canned answers - it must learn the architecture and the data itself; hard-coded text only as the floor. References: Shopify Sidekick (starter chips, answers that link to the page that does the thing), Amazon Seller Assistant (reads the seller's own orders and payouts before answering), Flipkart's help bot (Hinglish, short). Built as **retrieval + tools**, the pattern every one of those uses under the hood:

- **Knowledge index** - `backend/indexKnowledge.js` cuts the docs (CLAUDE, WHAT-IS-LEFT, FRONTEND-PLAN, project rules, DESIGN), the policy pages' prose, the seller panel's Help/Learn/Grow copy, the taxonomy, `config/knowledge.js`, and the *explanatory comments* of the backend and panel code into ~450 chunks; embeds them with Gemini `gemini-embedding-001` (768 dims, free); stores them in `KnowledgeChunk` with an **audience** wall (`everyone` / `seller` / `admin` - FRONTEND-PLAN and ops material are admin-only; `private/`, `.env`, credentials never indexed). Atlas Vector Search index `knowledge_vec` (the second of the three free slots); MongoDB text index on the same chunks is the fallback when a question cannot be embedded. Re-run after editing a doc or a comment: only changed chunks are re-embedded (hash), retags are free.
- **Tools** - `utils/ai/tools.js`: Gemini function calling over read-only lookups scoped by the session, never by the model's argument (`getOrder`, `myRecentOrders`, `myPayouts`, `productScore`, `myPerformance`, `platformSummary`, `findSeller`, `listCategories`, `searchKnowledge`, `webSearch` = a grounded Gemini call). A role only hears of its own tools. `utils/gemini.js#generateWithTools` runs the loop (≤6 rounds, model turn echoed whole for thought signatures).
- **Prefetch** - `utils/ai/assistant.js#contextFor`: the asker's most likely facts before the model runs; also the whole context when the fallback model (Pollinations nano, no tools) has to answer on a Gemini 429.
- **Floor** - `config/knowledge.js`: the platform in plain sentences with the live rulebook numbers and the page map per role.
- **Surfaces** - `/seller/ask` (nav, under Account), `/admin/ask` (chat + the 90-day log with each answer's lookups and passages, filter by role / not-helpful), customer on `/help` when signed in. `components/assist/{AskPanel,Answer,HelpAsk}`. Every answer shows *Checked: your payouts, the web…* - trust comes from seeing the source. Thumbs up/down → `AssistLog.helpful`. `aiLimiter` on the routes.
- **Measured** - seller payout question 16 s, dispute question 14 s, admin seller+platform 10 s (two tool calls). Verified live 13 Sep as the seller account, the customer test account and the admin.
- **Four roads, one budget (13 Sep evening)** - Gemini's free day ran out at 18:30 and Groq's chat models turned out to allow 8,000 tokens a *minute* (our full prompt is ~6,500). So: Gemini (tools, full prompt) → Groq gpt-oss-120b (tools, compact prompt ~3,500, 2 rounds) → Groq compound-mini (70k/min, no custom tools, its own search) → Pollinations nano (compact). Groq's rate-limit headers are remembered per model and a road that cannot fit is skipped without a call. Whatever the road, the answer's script is checked and rewritten when wrong.
- **Language chip** - हिंदी · Hinglish · English on the panel bar and inside the chat; हिंदी and Hinglish pin the script, English answers as written ("kaise ho" → Hinglish). Same chip drives the mic (Hinglish = heard as Hindi, transliterated to roman) and the read-aloud voice.
- **Answer shape** - Rajat: "pinpointed, no faltu baat, wholesome". First line is the answer, then only its specifics, one next step; no greetings, emoji, "happy selling", dashboard tours; small talk gets one line. `npm run eval:assistant` grades nine cases by code; 8/9 clean on the worst-case roads.

### 4.39 Fair Returns - the policy matrix (13 Sep 2026, decided; built with 2.19 and 2.29)

Rajat: "saman bahut tarah ka, nuksaan bahut tarah se; seller bhi jhooth bol sakta hai; no-return, exchange-only, return-refund sab chahiye; tight karo." References: Myntra/Flipkart tamper tags ("no tag, no return"), Amazon/Flipkart non-returnable hygiene categories with the legal exception, Shiprocket QC-returns and OTP delivery, Consumer Protection (E-Commerce) Rules 2020.

**A. Return mode per product** (seller picks inside the admin's per-category allowance; shown on the product page, at checkout, on the order and in the email): **R** return/refund or exchange (7 days, tag/seal intact, unused) · **X** exchange only · **N** no return (hygiene: earrings, nose pins, innerwear, cosmetics; custom/engraved; made-to-order; perishable). **Always, whatever the mode**: wrong / damaged / defective / not-as-described → replacement or refund - the law, not a seller choice. Category defaults: non-pierced jewellery R, pierced N, clothing R/X, footwear R (box), electronics R (seal), cosmetics N, custom N.

**B. Claim type → evidence → who pays**
| Claim | Customer evidence | Seller / platform evidence | Cost falls on |
|---|---|---|---|
| Not received though "delivered" | raise within 48 h | courier POD; **OTP delivery above ₹2,000** | courier/platform if POD weak; customer if OTP-delivered |
| Damaged in transit | box + item photos within 48 h | **Pack proof** photo, courier weight | courier/platform (not the seller, when pack proof is clean) |
| Wrong / missing item, empty box | **unboxing video** (required above ₹2,000, asked for below) | pack proof; courier manifest weight vs product weight | whoever's evidence loses |
| Defective | photo/video | listing, pack proof | seller |
| Not as described | listing vs item photo | listing | **seller** + listing flag; second time → suspension review |
| Change of mind | tag-intact confirmation | - | customer (return courier); modes R/X only |
| Size | - | - | exchange; courier on the customer (X) |

**C. The item comes back wrong** (worn, broken, swapped): seller marks OK / not-OK **with photos within 48 h**; compared with pickup-QC photos and pack proof. Abuse proven → no refund, item returned to the customer at their cost, risk +2. Seller claim without photos → not accepted (the seller-lies case). No evidence either side → **≤ ₹500: platform goodwill once per customer per 90 days**; above that the admin rules for the side with more evidence.

**D. Both sides can lie - two scores.** Customer risk: return %, refused returns, lost disputes, RTO, empty-box claims → warn → prepaid-only → returns need approval → block (reason shown). Seller risk: lost-dispute %, not-as-described flags, refusals the admin overturned, pack-proof missing % → warning → longer payout hold → suspension review. Both live in the rulebook (numbers editable in /admin/settings) and in the Trust queue (2.22).

**E. Amount tiers.** < ₹500 fast-track (goodwill once) · ₹500–5,000 evidence required · > ₹5,000 OTP delivery + unboxing video + admin review · ₹20,000+ (real gold) insured courier - after cutover.

**F. Time and transparency.** Raise inside the window (damage 48 h) · seller replies in 72 h (rulebook) · admin rules in 5 days · refund 5–7 working days · every ruling written on the order for both · appeal within 7 days via /help · 48 h acknowledgement / 30 days resolution (law) · the assistant explains all of it in the person's language; the decision agent (2.19) drafts rulings from exactly this evidence.

### 4.40 Long pages, read at a glance (15 Sep 2026)

**What hurt.** Rajat, on Grow and the product form: "pages bahut neeche jaate
hain, at a glance samajh nahi aata, gabrahat hoti hai". Measured before
touching anything: Grow was 5.7 screens on a desktop and 7.7 on a phone
(1,900 words, seven cards); the product form 5.0 phone screens; the header
overflowed 304 px at 390 because the role switch and the language toggle
never left it.

**References.** NN/g on progressive disclosure (summary first, detail on
demand; an accordion halves a mobile form's perceived length - Baymard).
Shopify's product page folds "Search engine listing" behind Edit and keeps
the status in the header. Seller Central tabs its long forms and puts the
count on the tab ("Unfulfilled (3)"). Linear's collapsible groups carry
counts. Amazon's Listing Quality Dashboard is the model for the health bar:
prioritised by impact, one next fix, never a wall of advice.

**Built.** Two primitives and four applications.

- `panel/Fold` - a card with a chevron, a one-line **summary** shown while it
  is closed ("3 photos · first is the main one", "₹450 · 5 in stock · return
  + refund"), a badge slot, `defaultOpen`, `foldOnPhone` (sections after the
  first two start closed under 640 px), the choice remembered per section in
  localStorage, and a listener for `smp:reveal` so a fix link that targets a
  field inside a closed fold opens it before the page scrolls.
- `panel/PanelTabs` - tabs with the key in the URL (`?tab=google`), counts on
  the tab, a scrolling pill row on phones; Suspense-wrapped so callers need
  not remember `useSearchParams`.
- **Product form.** The five-thing quality block that sat before the form
  ("ye likhawat samajh nahi aati") became a **health bar**: a ring with the
  score, one word (Not ready / Getting there / Good / Great), ONE next fix
  with its points and "Fix →", and "All N" for the rest. The words, the
  Google preview and Google's verdicts moved to a folded **7 · Google**
  section at the end, for when there is something to check. Sections
  1–7 are Folds with summaries; Q&A is 6, marked Optional and closed.
  Phone: 5.0 → 2.9 screens.
- **Grow.** Five tabs - Do now (count) · On Google (count) · Fields · Market
  · Guide & routine; done steps fold behind "{n} done - show". 5.7 → 2.5
  desktop screens, 7.7 → 4.4 on a phone.
- **Header.** Role switch and language live in the phone sheet; the account
  is an icon under 640 px. scrollWidth 375 at 390.
- **Products list.** Rajat: "pata nahi chal raha ki product edit ho sakta
  hai". The row now says so: pencil beside the name on hover, an **Edit**
  button and a ⋯ menu (Add a size · View in shop · Hide from shop / Show in
  shop with an Undo toast - rule 6) at the row's end; a product without a
  photo shows a dashed "add photo" tile, not a blank square; and any listing
  under 80 carries "54/100 · Add a photo +10" as a link that opens the
  editor on that fold (`#photos`, `#details` … - the form reads the hash and
  fires `smp:reveal`). On a phone the actions wrap under the row.

- **Settings, both panels.** Seller: Shop · Pickup address · On the web ·
  Notifications - one form, one save bar under every tab; a dot marks the tab
  holding an unsaved change and the bar says "Changed: On the web" so a tab
  you left cannot lose work. Old `#web` links from Grow still land: a tab
  lists its `anchors`, PanelTabs switches to the owner and scrolls. Admin:
  Business · Rulebook vN · Switches · Announcement, the same dot. 5.6 → 1.5
  phone screens.

**Hindi and Hinglish, same day.** Every new label went through `t()` - the
band words, Next / Fix / All N, the 16 fix texts from `listingScore`, the
section summaries, the products list (tabs, badges, Edit, the menu), the
Settings tabs and save bar, the Grow tabs. ~85 rows in each dictionary.

### 4.41 Applying to sell, and approving - the big marketplaces' way, sized for us (15 Sep 2026)

**What the references ask.** Amazon.in: PAN, GSTIN (or an exempt category),
bank proof, an address proof under 60 days, then a video KYC showing the
original PAN and Aadhaar; 2-5 days. Flipkart: GSTIN, PAN, bank, pickup
address, a signature scan, in an 8-step hub finished in one sitting; most
failures are the GST name not matching the PAN or the bank holder. Meesho:
PAN, Aadhaar, bank, and a GSTIN *or* the GST portal's Enrolment Number for
shops without one (notification 34/2023: sell within the state, under
₹40 lakh). The Consumer Protection (E-Commerce) Rules 2020 make the
marketplace show every seller's legal name, address, contact and GSTIN.

**What we built.** "Amazon's strictness, Meesho's ease":

- **/sell is three steps** (`ApplyToSell`): the shop (name as on the board,
  what it sells, city + PIN, phone, a photo of the board); identity (legal
  name, PAN, then GSTIN / enrolment number / neither, each with the one
  line on what it allows); the agreement. Every field says *why* it is
  asked - the law, the courier, the payout. A GSTIN is checked as it is
  typed (mod-36 check digit, state, the PAN inside it - `lib/kyc.js`, a
  mirror of `backend/utils/kyc.js`) so the Flipkart failure happens in the
  field, not a day later. Bank details are not here: they gate the first
  payout, not approval.
- **`ApplicationStatus`**: submitted / asked-for (the admin's exact
  sentence, and the fields to fix it) / turned down (reason, resend) - on
  /sell and at the top of a waiting seller's dashboard. Amazon's
  "verification pending → additional information required", without the week.
- **/admin/sellers** is a Shopify-shaped index: tabs with counts (Waiting ·
  Selling · Suspended · Turned down · All), one row per shop, a status pill,
  agreement, commission edited in place (the "future orders only" hint said
  once, there), the 30-day cancel figure grey until ten orders (Amazon's
  Account Health withholds judgment on small samples), ⋯ for the rest. A
  waiting row opens on **Before you approve**: the kyc checks as ticks /
  warnings / dashes, duplicates on other shops, what the model read on the
  board, the buyer record, the photo - and Approve · Ask for… · Turn down.
  Ask sends the typed sentence to the shop's bell and mail; the shop fixes
  it and is back in the list.
- **Public seller page**: "Sold by <legal name> · GSTIN …" and
  `legalName` / `taxID` in the OnlineStore schema. The PAN is never public.

**AI, exactly once.** The board photo is read by Gemini lite: "board reads
'the house shop's" / "not a shop". That is the video-KYC question answered
without a call. No OCR (we type the number and verify it - stronger than
reading a photo), no face match, no "risk score" (six sellers; a number
would be theatre). Duplicates are a query.

**Fixed on the way.** The row state read `Seller.status` (default "active"),
so every shop showed Approve; the sidebar clipped Settings on short screens.

### 4.42 What the law asks a marketplace to show (15 Sep 2026)

Rajat: "humesha sahi ho, legally, ethically, koi ungli na uthaye." Audited
the site against the Consumer Protection (E-Commerce) Rules 2020 (with the
2026 amendment, effective 1 Jan 2027), the Legal Metrology (Packaged
Commodities) Rules 2011 and the DPDP Act 2023. Four things were missing and
are now built; the rest was already right.

- **Grievance officer** (rule 4(4)-(5)): a named person with designation and
  contact, on the platform; complaints acknowledged in 48 hours, resolved in
  a month. Settings → Business has the four fields; Contact, Privacy and Terms
  print them, with the National Consumer Helpline (1915) as the next door.
- **Seller of record** (rule 6(5)): every shop page now says "Sold by <legal
  name> · <business address> · GSTIN … / not registered under GST · Complaints:
  grievance officer". The address was a deliberate omission before ("city only,
  never the address" - home-based sellers); the law does not exempt them and
  Amazon prints it, so it is shown, and the Pickup address card tells the
  seller so in plain words. The phone stays private.
- **Country of origin** on every listing (rule 6(5)), **net quantity** and
  **manufacturer / packer / importer** for packed goods (Legal Metrology rule
  6(10)) - three fields under Details with the why in the hint, printed in the
  product facts. Handmade, unpacked goods need only the country.
- **/how-we-rank** (rule 5(3)(e)): the ranking parameters in plain words -
  newest by default; search by name, then words/brand/colour, then
  description; the four sorts; no paid placement; no seller preferred,
  including any connected to the operator. Linked from the footer with the
  other policies. When the ranking code changes, this page changes.

Checked and left alone: total price with breakup before payment; free
cancellation before dispatch; the return promise per item at checkout and on
the invoice; stock counts are real, so "only N left" is not a dark pattern;
the invoice is issued in the seller's name (§4.41); nothing in listing or
search boosts any seller.

### 4.43 The seller's invoice number, and the tax invoice when there is tax (15 Sep 2026)

Reference: Amazon's customer invoice (seller's serial, HSN, CGST/SGST or IGST
columns, "place of supply") and Flipkart's; the rule behind both is CGST
Rule 46. Gate: trust and cutover - the first GST-registered Jaipur shop
that applies must be approvable without the platform printing a wrong
document in its name; and every invoice, registered or not, needs a serial
a customer can quote and a shop can file.

- **One series per seller** (`utils/invoice.js`): `<prefix>/<FY>/<00042>`,
  prefix from the shop's initials fixed on first use, counted on the Seller
  with an atomic `$inc`. Issued once, when the order is confirmed - COD at
  placement, prepaid when the payment lands - so an abandoned Razorpay
  attempt never burns a number. If issuing fails the sale still stands; the
  Invoice page issues on first open. The production move restarts the count.
- **Tax facts on the product** (`hsn`, `gstRate`) - two fields under Details
  that only a registered shop sees; nothing anywhere asks an unregistered
  seller to register (Rajat, 15 Sep: "GST apn ne nahi le rakhi, dusron ko
  force nahi karenge"). Stamped on the order line with the seller of record.
- **The document**: unregistered → "Invoice", no tax column, footer says so.
  Registered → "Tax Invoice", HSN per line, taxable value, CGST+SGST at home
  or IGST across a border (GSTIN state vs delivery state), tax taken OUT of
  the inclusive price so the customer's total never moves; "reverse charge:
  No". Discounts now show per line and the totals add up.
- Seller's order page shows the number; the ledger keeps credit notes and a
  GSTR-1 CSV for the day a registered seller needs them.

### 4.44 The return tag (15 Sep 2026)

Reference: Myntra's and Flipkart's "no tag, no return" tag; Meesho's
supplier panel prints per-order paperwork. Gate: trust - Fair Returns
already asks the customer to confirm "tag intact", but the seller had
nothing to put ON the piece, so the promise had no object.

`/seller/orders/:id/tag` prints one card per unit - shop, order number,
item, "piece 1/2", and the rule for that line's return mode in Hindi and
English (R: back only with the tag on and unbroken; X: exchange only; N: no
change-of-mind return, damaged or wrong always). Cut, tie on with the seal
Rajat is ordering, then the pack-proof photo with the tag showing - the
two together are the evidence. No barcode (the seller reads the order
number themselves), no PDF library (the browser prints). The panel chrome
hides on print. Learn lesson 2 walks the two minutes.

### 4.45 Compliance page, catalogue sweep, eval trend (19 Sep 2026)

Built in one sitting from the "no-blocker" list while Rajat was away, each
against a reference already in this plan.

- **/compliance** - the E-Commerce (Amendment) Rules 2026 duties in one
  place: the Dark Patterns Guidelines' 13 named patterns, one line each on
  what this site does (written against the code, not aspiration), the two
  extra duties (no own-brand promotion from consumer data, no bundled
  fees), and the annual self-audit certificate rendered from three Settings
  fields. Reference: how Flipkart's and Amazon.in's legal pages state
  rule-by-rule compliance; ours is shorter and names the code paths.
  Contact page fixed on the way: the platform sells nothing itself.
- **Catalogue sweep** (Thursday) - Amazon's Listing Quality dashboard and
  Shopify's "products needing attention", as a weekly push instead of a
  page: the three worst facts per seller with the edit button, under the
  same Growth switch as Monday's note. Deterministic; no model.
- **Eval trend** on /admin/ask - twelve weekly bars of the assistant's
  fixed exam (code-graded), the road that answered, and the failing cases
  in words; the thing to read after a prompt change. Weekly rather than
  nightly because eleven real answers are a slice of a free Gemini day.
- **/admin/google** - the four free Google doors (GA4 insights, Search
  Console Insights, Product Studio, GBP suggested replies) listed on the
  Outside card so nobody buys a wrapper for them.
- **RETURN_KIND_REQUIRED** - the 2.29 cutover switch as an env flag, tested.

### 4.51 The status in the customer's words, and a date from day one (20 Sep 2026)

Rajat, after the ₹1 test: "logistics ke status dekh lena - kitne dikhate
hain, professional format kya hota hai, skill bhi use kar lena." Both
skills were run: `/frontend` (gate, references, checklist) and
ui-ux-pro-max (its SKILL.md loaded, nine searches). References: Baymard's
six tracking details and its finding that the delivery DATE is the first
thing looked for (41% of sites show a speed instead); Amazon's four steps
(Ordered · Shipped · Out for delivery · Delivered); Flipkart's (Order
Confirmed · Shipped · Out for Delivery · Delivered); Shopify's order status
(Confirmed · On its way · Out for delivery · Delivered). ui-ux-pro-max
added: a status never by colour alone, a compact label never wraps, async
data must not move the layout, shadcn badges as a variant map.

What was wrong: a paid order read "Pending" in the list (the database's
word) while its mail said "confirmed"; the same states had three colour
schemes in three files; "Out for delivery" was a grey hint, not a step;
until the courier scanned, the page had no date at all - and the "Order
placed" band invented one (+7 days); an abandoned UPI screen appeared in
My orders as a ₹1 "Pending" order.

Built: one vocabulary (`lib/orderStatus`) and one badge
(`common/StatusBadge`) for every surface; the third step turns into "Out
for delivery" on the courier's word; the checkout quotes a date for
standard delivery (the PIN estimate: ready-to-ship days + transit) and
stamps it on the order, so "Arriving by Wednesday" is there from the first
minute, the courier's own date replaces it, and "Running late" appears
when either passes; the date block holds its height; unpaid attempts are
not listed. Left out on purpose: a fifth step (four is what all three
references use and what 390 px holds), a map (no courier here gives
coordinates).

### 4.50 The address, PIN code first (19 Sep 2026)

Rajat picked it from the open list: "hnn". Reference: Amazon India's
address form (mobile, PIN, then flat/building, area, landmark - city and
state filled from the PIN), Flipkart and Meesho the same; Baymard's
checkout research puts the address form second among abandonment points
and finds a typed state is the field most often wrong. Google Places (G16)
wants a card; India Post's PIN directory wants nothing and fixes the three
errors that break a courier booking - PIN/city mismatch, wrong state,
misspelt locality - so the `/api/pincode` lookup built on 12 Sep is now
wired into the form, and the server repeats it (`utils/addressCheck`).

Six digits typed: city and state fill themselves (editable), the localities
show as a hint, an unknown PIN is said out loud and blocks save, and the
courier check tells the person here - not after paying - that nobody
delivers there yet. +91 / leading 0 phones become ten digits. A landmark
line, because that is what a Jaipur delivery boy reads; it travels to
Shiprocket (address_2), Borzo and the order page. India Post down: type it
yourself, nothing blocked. Who loses without it: the customer a week, the
seller the NDR/RTO charge, the courier the trip - one typo, three losers.

### 4.49 Ready to ship in N days - the maker's promise (19 Sep 2026)

Rajat, on hearing the one seller-side gap the settings audit found: "hnn
kardo agar aur bade log bhi aesa karte hai." They do: Etsy's processing
time is on every listing ("Ready to ship in 3-5 business days"), Amazon's
handling time is per SKU and its late-shipment rate is graded against it,
Flipkart and Meesho stamp a dispatch-by date on every order. The rulebook
said two working days for everyone, which is right for a shelf and wrong
for a name pendant. A made-to-order seller either ate the late mark or did
not list - and hand-makers are the sellers Jaipur actually has.

The shape follows the three: the seller states it per product (a select,
standard or 3-30 working days, with the honest-number hint); the customer
sees it under the price, in the PIN-code date and in the checkout ETA
before paying; same-day is not offered for something not yet made; the
order line freezes the promise; the seller's queue shows the date, red
once passed; the performance card grades against that date, not the
rulebook's. Nobody loses: the customer knew, the seller has the time they
asked for, the platform's late-dispatch rule still means what it says.

### 4.48 Two things the operator and the seller manage themselves (19 Sep 2026)

Rajat: "UI pe sab cheez ka management kar rakha hai na jo necessary hai -
baad me code me matha marne me dikkat aati hai - reference bhi le lena."
Audit of admin Settings against Shopify's Settings list, Amazon Seller
Central's Settings and Sharetribe's Console: identity, rulebook, switches,
announcement, commission, categories, coupons, moderation and notification
preferences were already there. Two gaps had a date on them.

**Home page from Settings.** Reference: Shopify's theme sections and
Amazon's storefront, cut to a festival's needs - the first screen's three
lines and one featured strip. A "collection" on Shopify is a saved filter,
so the strip is any /shop link the admin filtered on the site and pasted;
it switches itself off after a date. Empty boxes mean the built-in copy.
Diwali is 8 Nov, the cutover is October: the first festival should not
need a developer.

**A shop on a break.** Reference: Etsy's Vacation Mode (listings leave
search, the shop page says "taking a short break", the switch has a
return date) and Seller Central's Holiday settings. Without it a seller
turns forty products off by hand, forgets to turn them on, or leaves them
on and pays late-dispatch penalties for orders nobody could pack. Ours:
one switch, a date up to 60 days, a line for customers; lists hide the
shop, its pages stay up with the note and a disabled buy button, checkout
refuses in words, and it reopens by itself the day after. Orders already
placed keep their dispatch clock - the card says so before the switch
goes on. Built for every seller; the house shop simply needs it first.

### 4.47 The cookie choice, the pixel that waits for it, share cards, the bag reminder (19 Sep 2026)

Rajat: "ab jo bhi apne faede ki cheez hai karo - scope define kardo."
Six free things, each with a market reference, none of them an ad.

**Cookie choice.** Reference: Shopify's own privacy banner and Amazon.de's
cookie bar - a bottom card that does not block the page, two buttons of
equal weight, one plain line, a link to the notice. Not a wall, not a
"manage partners" tree: the DPDP Act 2023 reads a nudge as no consent, and
Baymard finds a modal costs more visitors than any tag returns. One
cookie, `smp_consent`, because the API must know too (the server-side
Purchase to Meta must not leave for a "necessary" visitor). Shows only
when a tag is configured on a real host; "Cookie choices" in the footer
reopens it. GA4 runs Google's Consent Mode v2: denied by default
(cookieless pings, counted and modelled), granted on accept.

**Meta Pixel + Conversions API.** Reference: every D2C store on Shopify
ships both from day one; Meta's own guidance (and its ~13% more attributed
purchases with the server copy). The point is not ads today - it is that
retargeting and lookalikes are built from what the pixel has already seen,
so an audience exists the day an ad is ever bought. Loads only after
"Accept all"; the four standard events mirror the GA4 ones from the same
helper; Purchase carries the order id as eventID so the browser and server
copies count once. Hashed identifiers only, token in the request body.

**Share cards.** Reference: Flipkart/Meesho's one brand card for anything
that is not a product; Etsy's shop cards (name, city, a strip of products).
A WhatsApp forward is judged by its card, and the home page, /shop and the
policies showed a bare grey link. `next/og`, brand gradient, jharokha mark;
each shop gets its own card - built for every seller equally.

**Bag reminder.** Reference: Amazon, Flipkart, Myntra all send the plain
"still in your bag" a day later; Baymard's 70.2% abandonment average;
Klaviyo's benchmark (highest revenue per mail of any flow). One note,
20-48 hours after the last touch, at most once a week, only live in-stock
items at today's price, and **no coupon** - a discount in the reminder
teaches people to abandon the bag to get one. Its own notification
category with its own switch. Daily from Actions, 10:15 IST.

**Left on purpose:** referral programme, paid ads, WhatsApp Cloud API
(the Business app on the shop's number does the job at this size), phone
OTP. Raised, recorded, not built.

### 4.46 Sessions - the login's life after login (19 Sep 2026)

Rajat, reading the audit of our auth against the standard for a
marketplace that handles money and three roles: "yeh foundation hai,
sabse pehle banana chahiye tha." It was a seven-day JWT in localStorage
that logout only deleted from the browser. References: OWASP Session
Management Cheat Sheet (never a token in script-readable storage; short
access + revocable refresh; destroy on logout), Amazon's "re-enter your
password" before a payment method changes and its Manage Your Devices,
Shopify's session extension, Auth0/Supabase refresh-rotation defaults.

- Cookies, not storage: the API sets `smp_at` (1 h) and `smp_rt` (30 d,
  path /api/auth) as httpOnly Secure SameSite=Lax. They are first-party
  because the Next app proxies `/api/*` to the API service - which also
  retired the dev-only `/dev-api` phone hack. The session store in the
  browser keeps only the drawing copy (name, role, capabilities).
- Refresh rotation with reuse detection; `tokenVersion` on the user so
  "sign out of every device", a password change or a reset kills every
  token at once; `X-Requested-With` required on cookie writes.
- Step-up: money and identity actions answer `401 reauth`; `useReauth().run`
  wraps the call, a small dialog asks for the password, a ten-minute cookie
  comes back and the call is retried. Applied to bank details (seller and
  onboarding), payout paid, dispute resolve, commission change.
- Account page: "Where you are signed in" - devices with browser/OS, since,
  last used; sign out one or all. New-device sign-in mail; ten wrong
  passwords lock the account fifteen minutes and mail the owner.
- The old React app keeps working on header tokens until it is deleted;
  the sign-in body still carries `token` for it.

### 4.52 One control for every "choose from a list" (24 Sep 2026)

Rajat, reading the product form: *"multi-select input with dropdown search
using multiple checkbox full component -> one ui component used for many?
clean and clear?"*

**What was there.** Four ways to ask the same kind of question: a native
`<select>` for 21 product types, nineteen fabric chips in a row, a text box
that asked the seller to type `Rose Gold/Green` with a slash, and search words
as one long comma-separated string. Two of those produced data our own code
could not read - the colour filter splits on `/`, and so does Google, so a
comma-typed colour fell out of both the shop's filter and the feed.

**The references.** Amazon Seller Central and Flipkart's listing form answer a
long attribute list the same way: type-to-filter, a tick against what is
chosen, chosen values as chips in the field. Shopify admin's tags field is the
same control with values you invent. NN/g's control table
(nngroup.com/articles/toggle-switch-guidelines) decided the rest: radio for
mutually exclusive, checkbox for independent-and-applied-on-save, a switch
only where the change takes effect immediately - which is why "I pay the
delivery" stays a checkbox.

**Built.** `web/src/components/ui/picker.jsx` on Base UI's Combobox, with three
dials: `multiple`, `max`, `allowCustom`. It now answers the category template's
facts (select and multi), "What is it?", Colour (max 3, joined with `/` by us,
not by the seller) and Search words (chips, Enter to add). `DESIGN.md` records
which control answers which question.

**Two things the browser found.** Enter inside the field submitted the whole
form (the picker now cancels the default); and "None" could sit beside
"Kundan" - now exclusive in the control *and* in `cleanAttributes`, because the
AI writer and the API reach the same field. `preference` (Vegan, Cruelty-free,
Paraben-free…) is no longer capped at three: those are independent claims, not
a taxonomy Google slashes together.

### 4.53 Two bugs from a phone screenshot: a 13-pixel sentence, and a "Not now" nobody remembered (24 Sep 2026)

Rajat, with a screenshot of the seller Home: *"ye card hai jisme get a buzz
wala ... responsive nhi hai kya"* and *"kae baar not now kar diya, everytime i
open fir se dekh jata hai. aese hi aur bhi galtiyan dekh lena."*

**The squeeze.** `flex flex-wrap items-center` with a `flex-1 min-w-0`
paragraph and buttons beside it does not wrap: flex shrinks the paragraph
first, so on a 360px screen the notification card's message was a **13px
column reading one word a line**. Prose next to buttons needs a breakpoint
(`flex-col … sm:flex-row`), not `flex-wrap`. Fixed in `PushToggle` (compact),
`AgreementBanner` (a 107px column of the same kind, on every panel page), the
Grow header strip, and the admin Trust queue's return rows.

**The nag that would not die.** The refusal was a seven-day note in
`localStorage` - which is empty again the moment the panel is opened from a
link inside another app, in a private tab, or on a second phone. It now lives
on the account (`User.promptsOff`, `POST /auth/prompts/off`, carried back with
`capabilities` on `/auth/me`), and saying "Not now" means never again on Home;
Settings still has the full control. Proved by wiping browser storage and
reloading: the card stayed gone.

**And the first-visit tour, which had the same fault.** Rajat, right after:
*"seller admin wagerha first time aate hai to guide wale ... vo yaad rehte hai
kya"*. It did - in localStorage only, so the coach marks would have started
over on the same person in another browser. `Tour` now reads the same
`promptsOff` (keys `tour_seller`, `tour_admin`) and writes to it on "Got it"
or "Skip"; localStorage stays as the instant answer while `/auth/me` is in
flight, so a returning seller never sees a flash of step one. It sits on the
**User**, not the Seller, because the admin has no Seller record - one place
for every "this person has already answered" flag. Proved the same way: tour
finished, browser storage wiped, reload - it did not start again.

**Found while sweeping (the same screenshot's question, "aur kahi ho rahi
ho").** An audit run at 360px over the seller panel and the storefront - any
prose block under 190px tall enough to be wrapping, plus anything wider than
the viewport - turned up one more: the **storefront header scrolled the whole
page sideways by 42px**. Three groups wanted 371px of a 313px row. The mark now
gives way before the controls do, the wordmark is a shade smaller on a phone,
and the header no longer repeats the **Bag** that the bottom bar already
carries below `md` (the same destination in two chromes at once was what ran
the row out of room; the fly-to-cart animation aims at whichever target is
visible). Everything else measured clean: orders, products, payments,
settings, issues, home, shop, a product page, cart, account - overflow 0.

### 4.54 Reading the outside web: where it is worth it, and where it is not (24 Sep 2026)

Rajat gave the project its own Firecrawl key (his personal account, free plan,
1,000 credits a month) and asked the right question: *"kaha sach me use hai,
kaha pe faltu hai"* - faltu meaning any job another AI here already does as
well or better.

**Four measurements decided it, not opinion.** Gemini's `url_context` tool is
free and good: it read a Meesho product page and returned the title, the price
(₹217) and the fabric, correctly. It could not open amazon.in at all
(`URL_RETRIEVAL_STATUS_ERROR`), and asked for the product's photographs it
returned an empty list - it reads text, it does not hand back image URLs.
Firecrawl got the same Amazon page in six seconds with 92 images and the price,
for one credit. Twice during the tests Gemini's free tier answered 429/503.

**So the rule, written into `utils/research`:** a question about us goes to the
database, Search Console and Merchant Center; a question about the market with
no address goes to Gemini's grounded search; an address we were handed goes to
Gemini first (free); and Firecrawl runs only when that page keeps Google out or
when the photographs are the point.

**Where it is switched on:** the import below; and next, the category recipe
(facet options *and* a photo recipe per category - the `SCENES` table in
`imageGen` is fifteen hand-written lines today), the weekly brief's reality
leg, and a `readWeb` tool for the assistant.

**Where it is deliberately NOT:** the listing writer (the product is in front
of the seller), keywords (Search Console's real queries beat any page), the
Google coach (Google's own API is authoritative), the catalogue sweep (every
check there is a fact about a document - it is model-free on purpose),
moderation, evals, the knowledge base, and "where do we rank" (Search Console
again, and scraping a SERP is against Google's terms).

**Built: "Already selling this somewhere else?"** A field at the top of a new
listing. The seller pastes the link to their own listing on Meesho, Amazon,
Flipkart or Instagram; the page is read once, the facts and up to five
photographs come back as a DRAFT in the form, the pictures re-hosted on our
Cloudinary rather than hot-linked. Nothing is saved until the seller presses
Save, and every gate (honest price, required facts, photo rules) still applies.
Measured on the two real pages: Meesho gave name, ₹217, Khadi Cotton, five
highlights and four photographs; Amazon gave name, ₹357, MRP ₹1,400, Green,
Brass, five highlights and five photographs, in nine seconds.

Three things the build had to learn, each from a failure in front of the
browser: `includeTags: ['img']` keeps only the images and throws the price
away; the first 6,000 characters are the menu on Meesho, so the first rupee
sign is the anchor; and one big question (facts + attribute enums + choose five
URLs from forty) is too much for the free lite model - split in two, both
answers came back.

### 4.55 Two things a real import taught in ten minutes (26 Sep 2026)

Rajat imported two Amazon listings on the live site. Both worked; both showed
something the local tests could not.

**The photographs were of the wrong colour.** Five came across and two were a
different variant of the same necklace - Amazon lists every variant's
thumbnail further down the page. The window is now anchored on the PRICE, not
on a percentage of the page: a gallery and a buy box live together, and the
colour strip, "customers also bought" and the footer come after. The first
attempt (first 40% of the page) was Amazon-shaped and threw away every Meesho
photograph, because Meesho's menu alone is 6,000 characters.

**The second import came back as "Trending duck toy".** Amazon had answered
the product URL with its own home page - title "Online Shopping site in
India", no Atasi, no price - and the model described what it found. A wrong
listing filled in silently is worse than an honest failure, so the page now
has to prove it is the one that was asked for: the id from the address
(Amazon's `/dp/<ASIN>`, Meesho's `/p/<id>`) must appear in what came back. If
it does not, the cached copy is thrown away and the page is fetched once more
through a real browser (Firecrawl's stealth proxy, five credits, never the
first attempt); if it still is not the right page, the seller is told to try
again in a minute. Amazon does this when it is busy - it served us the product
page happily an hour earlier.

**On variants**, which Rajat spotted himself by diffing two URLs: on Amazon
each colour is its own ASIN and its own address, so one link is one variant,
which is exactly how a listing here is one product. Nothing to change. What
could be built later is the offer that follows from it - "this shop has nine
more colours of this, bring them in as sizes/colours of one listing?" - which
is our `variantGroupId` road. Parked in WHAT-IS-LEFT §4.

### 4.56 Nobody loses a half-filled form (26 Sep 2026)

Rajat: *"cancel ya back karte waqt ekdum se ho jata hai, kuch puchhna nahi
hota - seller ne itni info bhari aur galti se back ho gaya to uski mehnat
bekar."* True, and on a phone the back GESTURE is the likely accident.

Three guards, one dialog. A signature of the form (fields, photo sources,
video intent) is taken when the page settles and compared on every render -
cheap, because the photographs' base64 is cut to 64 characters. While it
differs: `beforeunload` covers the tab being closed, reloaded or taken off the
site; a sentinel history entry catches the in-app Back, which `beforeunload`
never sees; and Cancel asks instead of leaving.

The dialog offers three answers, and the first is the kind one - **Save for
later**, the draft road that already exists - then "Leave without saving" and
"Keep editing". Shopify's admin and Amazon's listing form both ask before
leaving; neither offers to save it for you, which is the one thing we can do
better.

### 4.57 The mark: the jharokha goes, a shop inside a bag arrives (26 Sep 2026)

Rajat: *"mai sach batau to apni site ka icon kabhi pasand aaya hi nahi"* — and
then plainly, *"jharokha hi nahi pasand hai"*. Sixteen days after 4.9 shipped
it. He was right and 4.9's own third argument was the tell: an arch and a
ledge survive being small, but what they survive AS is a generic window. A
marketplace is not a building.

**The research, before any drawing.** Flipkart's mark is a shopping bag with a
blue *f* in it; Shopify's is a bag with an *S* cut out of it. Amazon, Myntra,
Meesho, Ajio and Nykaa are wordmarks or abstract letters with no icon-only
mark at all. So the bag is the right idea and *bag plus a letter* is taken
twice over by the two closest references. What makes it ours is what is
**inside** the bag: a scalloped awning and two shutters — a shop front. That
says the thing the product is, which is not one shop but many in one place.

**Nine generated, four drawn, one chosen.** The nine came from
`flux-1-schnell` on Pollinations (free, unlimited) purely to find the concept;
Rajat picked the awning-in-a-bag. It was then rendered properly in 3D by
FLUX.2 klein-9b on Cloudflare's daily neurons — no spend at any point.

**Why it stayed a render.** Apple's app-icon guidance (8 Jun 2026) says the
opposite: *"let the system handle blurring and other visual effects"*, *"avoid
soft and feathered edges"*, *"prefer vector graphics"*. That is correct for
iOS 26, whose Liquid Glass adds its own depth to flat layered art — and it is
the wrong constraint for us, because the Play Store icon is a flat 512×512
raster with no system depth and most of this shop's buyers are on Android.
Raised once, overruled, built as asked.

**Fixing the colour, which was the real complaint** — *"theme color match hi
nahi kar raha"*. The render had invented `#5E3A7E` and `#ED2A7B`; neither is a
token. Rather than re-roll the dice, the render is recoloured hue by hue onto
the tokens with **every pixel's lightness left alone** — lightness is what the
3D actually is, so the shading and the shadow survive a change of palette.
The ground is found by flooding in from the middle of each edge of the
*original* render: there the tile and the awning sit sixty degrees apart, and
after the recolour they sit one degree apart, at which point the flood walks
in through the ends of the awning and eats the shop front. It did, once.

**The shade.** Four grounds, then six pinks, then rose against magenta, each
printed with two measured numbers: white bag against ground (WCAG asks 3:1 for
icon graphics) and how far the awning stands clear of the tile — below about
1.3× the shop front dissolves at 32px. Rajat: *"rehndo pink hi badiya hai,
purple hata do"*, then *"magenta"* — and then, once magenta was actually on
the site rather than on a comparison card, *"jaipur pink kar do, log ko vo
zada theek laga"*. Which is the right instinct and the reason the page shows
every candidate in a real header and on a home screen: magenta reads sharper
and more generic-digital, and it is the one shade on that page that does not
belong to the Pink City.

**Final: `#C2186F` → `#7E0F4F`**, awning and shutters `--brand-rose #E03B8A`,
bag white. 10.2:1 bag-on-ground, 2.50× awning separation. One colour
deepening into itself, which is why it holds its hue at 16px where a two-stop
ground muddies.

**The finish**, because a flat tile of colour is not an icon: a specular
sheen, a rim light — bright along the top edge, dark along the bottom, which
is the thing that makes a tile read as an object — a bloom from the light
source, and a vignette into the far corner.

Jaipur did not leave; it moved from the shape to the colour, which is where it
was always doing the work. The city was painted terracotta in 1876 to welcome
a visitor and that is why the world calls it the Pink City — that pink is now
the whole tile instead of a light inside an arch.

**Still open:** the `.arch` utility in `globals.css` (E1, 22 Sep) is a page
motif, not the mark, and was left alone. `scripts/brand/generate-logo.mjs`
keeps its jharokha prompts as the record of how 4.9 was made.

### 4.58 What a listing actually owes, and to whom (26 Sep 2026)

Rajat asked for the `*` required marker, then asked the better question behind
it: *"ye konsi dikkaton ko dekh ke lagana chahiye aur konsi literally nahi"* -
and then the method: *"pehle problem identify karo, phir uska solution duniya
me dhoondho, har tarah ke factors ka alag alag sol, phir combine."*

**The problem, from our own code.** Eleven things read a product, and they
have different rulebooks: the model (refuses a save), the shopper, our search,
the Merchant feed, `productSchema.js`, `faqs` for AI answers, **our own
assistant** (`ai/assistant.js` literally selects name, price, stock, images,
description, tags, category, colour, gender, ageGroup, brand, weight -
which is the "AI ko bhi dikkat hoti hai" Rajat had noticed), Shiprocket,
`invoice.js`, the sitemap and returns.

**Each factor, researched separately.**
- **Google Search** requires only `name`, `image`, `offers`. Brand, colour,
  size, sku are *Recommended*. So stars "for SEO" are mostly unnecessary.
- **Merchant Center** is the strict one, and demands the page and the feed
  agree.
- **Google AI**: *"no additional AI-specific technical requirements"* -
  snippet-eligible is AI-eligible.
- **ChatGPT**: `OAI-SearchBot` (search visibility) is a different crawler from
  `GPTBot` (training); blocking the wrong one costs shopping visibility.
- **Perplexity** ranks partly on completeness - availability, reviews,
  pricing, specifications - so completeness is an AEO lever, not just taste.
- **Amazon's Listing Quality Dashboard** separates *required/compliance*
  (country of origin, material, safety) from *recommended/discoverability*,
  does NOT block listing, and suppresses below roughly 70/100.
- **Baymard**: 42% of users judge size from the images; wearables need a human
  model - which prices our 20 single-photograph listings.
- **Legal Metrology Amendment 2026**, in force 1 Jul 2026: imported goods need
  a searchable AND sortable country-of-origin filter. Architecture, not a
  field.

**Combined, three conclusions.**

1. **Do not add more stars.** A star must mean "the system refuses this now",
   or it teaches sellers to ignore all stars. Six qualify: title, description,
   category, price, stock (the model's `notWhileDraft` set) and photographs
   (which `submit` already refuses).

2. **Do not copy Amazon's suppression.** It is the right mechanism at Amazon's
   scale and the wrong one at ours: weight is missing on 24 of 28 live
   products, so a real threshold would hide most of the catalogue tomorrow.

3. **Fix the promise we were already making.** The form said *"above 80 is
   where listings start to show"* and nothing anywhere implemented it - there
   is no score gate in the feed or the controllers. Sellers learn a warning is
   empty and then ignore the rest, which is the likeliest reason 24 listings
   have no weight. Changed to *"above 80 means nothing important is missing"*,
   in English, Hindi and Hinglish.

**And the audit was over-reporting.** `scripts/audit-listings.js` flagged all
28 products for a missing manufacturer and net quantity. `models/Product.js`
had already settled that on 15 Sep: Legal Metrology rule 6(10) covers
PRE-PACKAGED goods - "handmade jewellery is not pre-packaged; boxed
electronics, cosmetics and food are". The check now follows the category, and
`general` is left alone rather than guessed at. 198 findings became 131, and
the legal ones went from 26 to **6 real ones**, all of them Rahul's
electronics and beauty.

**Left for the sellers, not for code:** weight on 24 products (the courier
bills the real weight either way) and photographs on Rahul's 20 single-image
listings. Neither can be invented here.

### 4.59 The button goes to its field (27 Sep 2026)

Rajat, reading the form he had just been shown: *"aur google and search word
me confuse hu mai"*. He was right, and it was not his confusion - it was a
split we had built.

**What was wrong.** The **Search words** field lives in *6 · Details*. The
**"Suggest search words"** button, the words it finds and their evidence
badges lived in *8 · Google*, two cards further down and folded shut. Pressing
the button added words to a field you could not see, in a card you had already
scrolled past. Section 8's lead line tried to explain it in words - *"the words
it suggests are added to Search words up in Details"* - which is the tell: a
layout that needs a sentence of explanation is the wrong layout.

**The two ways out, and why this one.** Either the field moves down to the
button, or the button moves up to the field. Moving the field is the bigger
change and the worse one: Mummy already knows where Search words is, and
*8 · Google* is marked **Optional** and folded - a required-ish field would
have gone into a card people are told they may skip. So the button moved.
Nothing anyone has learned changed position.

**What it is now.**
- *6 · Details* → under the Search words chips, a tinted box: **"Words people
  actually typed"**, the Suggest button, and the chips with their G / S / ≈ /
  AI badges. Tapping a word drops it into the field 40 pixels above, where you
  watch it land. The heading changed too - "What people type to find this" was
  the *field's* label and repeating it made the box look like a second place
  to type.
- *8 · Google* → the Google preview and, for a saved product, Google's own
  verdicts. A pure read-out. The rail already treats it as one (`done:
  undefined`, §4.58), so the chip and the card now agree.

Reference: **Shopify admin** puts every assist for a field inside that field's
block, and the only thing it folds away is *Search engine listing* - a preview,
exactly what section 8 has been reduced to. `ListingQuality` grew a third part,
`part="words"`, beside `bar` and `google`; the same component still owns the
one definition of what counts as filled, so the box, the score and the rail
cannot drift apart.

### 4.60 The search-words field was eating words (27 Sep 2026)

Rajat, editing a live listing: *"mai yaha search word me kuch word likhta hu
to kaafi saare words gayab ho jate hai, back karta hu to kaafi word hat jate
hai galti se bhi ekdum se, fir ctrl se wapas bhi nhi aate."* Two separate
defects, one of them written into `Picker` on 24 Sep and one inherited from
Base UI. Neither had anything to do with the screenshot he was looking at.

**Defect 1 - the cap was deleting, not capping.** `commit()` ended with
`list = list.slice(0, max)`, and `commit` runs on EVERY value change including
a removal. The listing he was on carries **22** search words from the AI
backfill against a cap of **13**. So removing one word took the list to 21 and
the slice then silently threw away eight more. The comment in `ProductForm`
promising *"it never deletes a seller's word on its own"* described a
behaviour the code did not have - it was written as an intention and never
checked. The cap now stops NEW words only: the ceiling is whichever is larger,
`max` or what the field already held, so an over-cap listing stays whole and
can only shrink one word at a time. 7 live listings were exposed to this.

**Defect 2 - Backspace deleted a word per keypress, and keyboards repeat.**
Base UI's `ComboboxInput` removes the last chip the moment Backspace lands on
an empty input. Auto-repeat fires roughly thirty times a second, so a
Backspace held half a second past the end of a word walks backwards through
the whole list - and with defect 1 compounding it, the field emptied in about
a second. Ctrl+Z does not reach a chip, so there was no way back.

Every reference says the same thing, and it is *select first*:
- **Material 3**, chips accessibility: a chip *"can be removed by selecting it
  and pressing the Delete key"*.
- **Angular Material**'s chip list already behaves this way - *"when you press
  BACKSPACE, the last chip will be selected"* (angular/components#18659).
- **eBay**'s design system: a removal moves focus to the adjacent chip rather
  than running past it.

Base UI already had the machinery - its chips are focusable and a focused chip
removes itself on Backspace - so the fix uses it rather than replacing it: the
first Backspace only moves focus to the last chip (and gives it a red focus
ring, because it is now one keypress from deletion), the second removes it.
Auto-repeat is dropped in both the input and the chip, so a held key can never
take a second word however long it is held. `event.preventBaseUIHandler()` is
Base UI's own way to stand its handler down.

**And the way back.** House rule 6 says undo after removing; this field did
not have one. Removing search words now raises a toast carrying **Undo**, the
same shape MediaManager and FieldAssist already use. Every one of these words
was either researched from real searches or typed by someone who knows the
market - it is the last field in the form that should lose things quietly.

**Verified in the browser** against the real component on a throwaway page,
since `web/` has no unit runner: removing one chip of 22 leaves 21 (was 13);
one Backspace on the empty input removes nothing and focuses the last chip;
the second removes exactly one; 25 auto-repeat events remove nothing; typing a
word still adds it under the cap and is refused at it without losing anything.
No e2e test was added - `playwright.config.js` deliberately keeps the suite to
the five paths a deploy must not break, and a UI test of a chip field in the
deploy gate buys less than it risks.

**Nothing was lost.** Read from production read-only: the listing still holds
all 22 words, last written 26 Sep 14:46 - the damaged form was never saved.

### 4.61 A numbered card is a promise to fill it (27 Sep 2026)

Rajat, looking at the form the day after the Suggest button moved: *"if
something isn't a product filling step then why even it is here - preview is
another thing, it is either show in relevant thing on side."*

He is right, and §4.59 only went half way. Moving the button out of *8 · Google*
left the card honest about its contents but still **numbered**, still a chip in
the rail, still sitting in a sequence of things you fill. The number was the
lie. The rail had already been forced to work around it - a chip with
`done: undefined` so it would not be counted - which is the tell that the
sequence was carrying something that did not belong to it.

**Shopify does keep a "Search engine listing preview" in its product form, and
that is not a contradiction** - theirs earns the place because it carries
editable **Page title** and **Description** overrides (help.shopify.com,
*Adding and updating products*). It is a field group with a preview attached.
Ours is derived entirely from what the seller already typed. A preview of a
field belongs beside that field; a report of what Google did is not part of
authoring at all.

**So the card is gone, and its two halves went where they belong.**
- **The Google result preview** now sits inside *2 · Words*, directly under the
  description. It mirrors the name and the description as they are typed -
  which is the only moment it teaches anything - and it renders nothing until
  there is a name.
- **Google's own verdicts** (indexed, Shopping status and issues, what people
  typed) ride inside the health bar's **"All {n}"** panel. That was the second
  correction of the evening: they first went in as a strip of their own under
  the bar, and Rajat rejected it on sight - *"faltu noisy nahi karna UI ko -
  only if user wants, with a button"*. The same finding as 15 Sep: a listing is
  usually fine, so a permanent row saying so earns nothing and costs attention
  every time. Inside a panel the seller opens on purpose, it costs nothing.

**The form is now seven numbered steps and every one of them can be filled and
ticked.** The rail reads 3/7 instead of 3/7-with-an-eighth-chip-that-never-lit.
Verified in the browser at 1440: no eighth card, seven chips, the preview under
the description, and nothing from Google visible until "All 8" is pressed.

The fuller home for per-product read-outs is a report page of its own -
specced in WHAT-IS-LEFT §3b.

### 4.62 A page per listing, and three sentences instead of a paragraph (27 Sep 2026)

Two things in one evening, both Rajat's.

**First, the paragraph.** The Google verdicts, moved into the health bar's
"All {n}" panel by §4.61, printed like this:

> Indexed:
> not yet · URL is unknown to Google. Google finds new pages within a few
> weeks; a complete listing is indexed sooner.
> Google Shopping:  not in feed
> Not shown in any Google search in the last 28 days.

*"Ye sab text noisy sa feel hota hai, kuch samajh nahi aata, aisa lagta hai
faltu keede makode chal rahe hain, padhne ka man nahi karta."* The diagnosis
is specific, not taste: the label and its answer were on different lines so
nothing lined up, the answer and its explanation were glued into one sentence
so there was no short answer to find, and the last line had no label at all.
Three questions answered as a paragraph.

**Google's own tools answer in three parts** - Search Console's URL Inspection
gives an icon, a verdict of three or four words ("URL is not on Google"), then
one plain line underneath; Merchant Center's product page uses a status chip
the same way. So `components/seller/GoogleStatus.jsx` is three rows, each an
icon, an answer in colour, and one short sentence: **Google search** · **Google
Shopping** · **Words people searched**. Problems and the query table sit below,
only when there are any.

**Second, the page.** *"Ek about page ho seller ke paas bhi product ka, jisme
bare hue product ki report."* Researched, and it is a real pattern with a real
split by seller size - **Etsy** gives every listing its own Stats with traffic
sources; **eBay** hangs prompts off the listings table; **Amazon** has per-ASIN
rows inside account dashboards and no page at all; **Shopify** keeps product
analytics in Reports. A page per product is a small marketplace's move, cheap
for us and useless at Amazon's scale. Full research in WHAT-IS-LEFT §3b.

`/seller/products/[id]/report` now holds: what it sold and earned, how often
the page was opened, stock left · the listing score with every fix as a link
into the editor · the Google preview · the rewritten Google status. Reached
from the health bar in the editor ("See how this listing is doing →", which is
Rajat's "isko clickable page bana de") and from the row menu in All products.
**Edit is for the facts of the product; the report is for what happened to it.**

**The view counter, and the bug that nearly shipped.** It first counted inside
the API's `getProduct` - and a test wrote a row, so it looked right. It was
wrong by however many people share one cached page: `web/src/lib/api.js`
fetches the product through Next's cached fetch, so the API is reached once
per revalidate window for the whole world. A hundred shoppers would have read
as one, and a number a seller cannot trust is worse than none. It is now a
beacon from the page itself (`components/product/ViewPing`), one per page
load, which also drops every crawler that does not run JavaScript.

Counted honestly: not the seller's own looks at their own listing (the beacon
carries the cookie and the API checks), not a StrictMode double-render, not a
cancelled order in the money figures. Rows are per day in **IST**, because a
view at 01:00 in Jaipur belongs to that day - `summariseViews` is a pure
function so the window arithmetic is tested (`tests/productViews.test.mjs`,
7 tests) rather than reasoned about.

Verified in the browser: three shopper visits count three; the seller's own
two visits count zero; one page load fires exactly one beacon. 1342 backend
tests green.

**The three that were missing, added 28 Sep 2026.** Etsy's Stats is views, a
trend, traffic sources and favourites; ours had the first one only.

- **The trend.** `summariseViews` returns a point for every day in the
  window, the empty ones included - drawn from only the days that HAVE rows,
  two spikes with a quiet week between them read as one flat, healthy line,
  which is a lie told with true numbers. One `<polyline>` over a fixed
  viewBox: no chart library for twenty-eight numbers, and it scales to any
  width with no resize listener. The scale starts at zero.
- **Where the visits came from.** Five bars - shared · search · our own pages
  · typed · elsewhere. The bucket is decided **in the browser** and only the
  word is sent, so the referring URL never reaches us; the API takes it
  through an allow-list rather than sanitising it. Views from before today
  have no bucket, and the page says "of 40 visits, 12 are split here" rather
  than drawing the rest as direct. Bars, not a pie, because five shares are
  read off a row of bars in one glance.
- **Saved.** The number that explains views without sales.

### 4.63 The cap was refusing the seller's own knowledge (27 Sep 2026)

Rajat tested the Search words field the way a seller would, and found the
worst kind of bug - one where the product is working exactly as built.

He meant to type **artificial**. He typed **artifcial**. The field was at
13/13, so the `Add "artifcial"` row was disabled and did nothing; no message
said why, and nothing offered the right spelling. *"Na to add kar pa raha, na
koi AI theek karega... agar add nahi hoga to fir kya karu? Is hisaab se to
seller ne confidence loss kar diya."*

**The cap was the real fault, and it was backwards.** The AI's suggestions had
filled all 13 places, and the field then refused the one thing we said we
wanted most - a word the seller knows and we do not. Advice was crowding out
the person. Etsy's 13 is *their platform's* hard limit; ours is only advice,
so `Picker` gained `softMax` beside `max`: it counts and it advises
("4 words · 13 is a good number") and it never blocks. `max` stays for the
fields where Google really does take three values.

**And a hard cap must say why where the finger is.** A disabled row now
carries "remove one first" on the row itself, not in a line under a field
nobody is reading while the list is open.

**"Did you mean" - the cheapest honest half of the coach.** Before a typed
word is accepted it is checked by edit distance against every word already on
the page: the seller's own other words, and everything the suggester found
from Google, from our own search box and from the model. A near-miss is
offered above the list - *"Did you mean **rose gold**? People really type this
one"* - and never forced; "Add your word as typed" stays right under it.
Phrases are compared word by word, so "necklase" finds "necklace set" and
"artifcial" would find "artificial jewellery" once that phrase is among the
evidence. Under five letters nothing is offered, because at that length
almost everything is one edit from something.

**What it deliberately cannot do yet.** It only knows words we have evidence
for on that page. Rajat's own "artifcial" was not corrected in his test,
because nothing in that listing's evidence contained "artificial" - the
honest outcome, and exactly the gap the full coach closes with a real lexicon
and the Search Console join (WHAT-IS-LEFT §3). Guessing at a word nobody has
typed is how a helper starts being wrong, which costs more confidence than
staying quiet.

Verified in the browser: at 13 words a typed word is accepted, not refused ·
"rose golld" offers "rose gold" · accepting it adds no duplicate · keeping
your own spelling still works · the line reads as advice, not as a wall.

### 4.64 Let the seller say it (27 Sep 2026, Rajat's idea)

§4.63 corrected the seller one chip at a time, against words we already had
evidence for. Rajat tested it with his own failing word and it did nothing -
*"yaha tumne ye necklace testing ke liye galat type kiya, to ab AI kaha hai?"*
Fair. A corrector that only knows words it has already seen is not much of a
corrector.

His answer inverts it, and it is better than mine:

> *"Ek input box hi de do. Jo bolna chahega bol dega, usse phir search
> keywords generate ho jaenge... khud bolna hai to AI usme se theek karke
> suggest kar dega. Likhne ka bolne ka dono ho."*

Instead of policing single words, take the **whole sentence** - Hindi,
Hinglish, misspelt, spoken - and let the model read what was *meant*. A seller
who cannot spell "artificial" can still say *"artifcial jwellery ka ring hai,
rose gold colour, pearl lga hua hai, shadi aur party me pehnte hai"*, and
every clause of that is knowledge we do not have.

**What it does.** A box under the suggestions, with a microphone. The sentence
goes to `/seller/ai/keywords` as `sellerWords`; the model is told the seller
knows this market better than it does, to fix the spelling and keep the
meaning, and to return each phrase **with what the seller said**. Those come
back badged **★** and sorted **first** - ahead of Google, ahead of the model -
because a list that buries the seller's own words under twelve machine guesses
teaches them that speaking up changed nothing. Hovering a ★ word says where it
came from: *You said "artifcial jwellery ka ring hai" - Fixed spelling and
shortened to search phrase.*

**Speaking costs nothing.** The browser's own `SpeechRecognition` (Chrome, on
Android and desktop) does `hi-IN` for free, with no key and no account, and
nothing passes through us. That is why **Sarvam stays parked** - the reason to
buy Hindi voice just went away. Where the browser cannot listen the microphone
is simply not drawn; typing is always the way in, never the fallback nobody
mentions. Interim results are on, so words appear while they are still being
spoken - four silent seconds reads as "broken" and people stop.

**Proved with one real Gemini call**, on Rajat's own failing sentence:
`artifcial → artificial ring ★` · `rose gold colour → rose gold ring ★` ·
`pearl lga hua hai → pearl ring ★` · `shadi aur party me pehnte hai →
wedding ring ★`. Four phrases from a sentence with three misspellings in it,
all first in the list, each one tap from the field.

This is the half of the search-word coach that needed no lexicon: the seller
supplies the vocabulary, so we never have to guess at a word nobody typed.
What is still owed is the evidence beside it - "buyers type jhumka, seen 12
times in searches that reached your shop" - which needs the Search Console
join (WHAT-IS-LEFT §3).

### 4.65 The WhatsApp setup belongs in the panel, not in a chat (27 Sep 2026)

Rajat set his mother's WhatsApp Business up on her phone at 1am, and I was
answering it a message at a time - here is the description, here is the link,
here are the six catalogue rows. Halfway through he stopped me: *"Poora setup
kar do catalog ka jisse mujhe dikkat na aae... site pe UI pe system."*

He is right, and it is the same mistake as the Grow page was built to fix: the
first seller's setup took the admin two evenings in twelve browser tabs, and a
second seller cannot repeat that. WhatsApp is where an Indian shop's customers
already are, so it belongs beside Google, not in my chat history.

**What it can and cannot do.** The free WhatsApp Business app has no import
and no API - every field is typed on a phone by hand, and nothing we build
will press those buttons. What the panel CAN do is remove every chance of
getting one wrong. `Grow` gains a **WhatsApp** tab that generates, from the
shop's own data, with one-tap copy and the exact menu path under each:

- the **business description**, which now names what the shop actually sells
  by reading its own categories ("Earrings, necklaces & pendants, rings and
  bangles & bracelets") - a generated profile that says "quality products at
  best price" is the reason nobody reads generated profiles;
- the **website** field (the shop page, not the marketplace home - the person
  messaging you wants your things);
- a **greeting** and an **away message** in Hinglish, both carrying the shop
  link, because a buyer at 1am should not meet silence;
- the **wa.me chat link**, built from the pickup phone, with a warning to
  change it in Settings first if WhatsApp lives on another number;
- the **catalogue**, every live in-stock product with a photo: a short name
  (a title written for Google is cut off on a phone), the price, the product
  code, and the **link**;
- the five **labels** that turn a chat list into an order list, and one
  warning not to sign up for the paid Business Platform API.

**The link on each catalogue item is the point of the whole tab.** A shopper
who taps it lands on the product page here, so the order carries an order
record, a courier booking and returns cover - and it counts as a view on that
listing's report (§4.62). An order agreed inside a chat has none of that.
Which is also why there is no "sell on WhatsApp instead" anywhere on the page,
and why the offered "Chat on WhatsApp" button stays parked on the SHOP page
only, never on a product page: Amazon, Flipkart and Meesho all keep seller
chat off the buy path, and a seller who takes the order in chat loses the
protection the platform exists to give.

Only live, in-stock, photographed products are listed - a catalogue offering
something sold out costs more than a short one.

**Corrected twice within the hour, from Rajat's own screen** - which is the
argument for him sending screenshots rather than me reading a blog about the
app. First the menu, then the form itself.

The "Add item" form turned out to have a field I had not covered at all and
one I had guessed wrong about. **Country of Origin is REQUIRED** - we already
hold it (`countryOfOrigin`, which the E-Commerce Rules made us collect), so
the panel now says which value to choose. **Sale Price** is a second field:
WhatsApp's Price is the struck-out one and Sale Price is what is charged, so
an MRP above our price maps to Price=mrp / Sale=price, and a product without
an MRP leaves Sale Price empty - inventing a struck-out price to make a
discount look bigger is the thing Legal Metrology and Google both punish.
**Item name allows 150 characters**, which settled a guess: I had been cutting
names at 42 on a theory about phone screens, and they now go across whole, the
same words the customer searched for. Description (5000) and Item code are
copy buttons too, and sold-out items get "Hide this item" rather than delete.

**Also corrected from the menu screenshot.** The menu paths were
written from the old app: WhatsApp Business in September 2026 has a **Tools**
tab, not Settings → Business tools, and **Labels no longer exist - they are
"Lists"**. Instructions that send a seller to a menu that is not there are
worse than none, so every hint now names the real path, and the card that
listed five labels now explains Lists, Instagram & Facebook (worth it, free),
Advertise and Meta One (paid, skip) and **Payments (leave off - money taken in
a chat has no order record, no courier booking and no returns cover)**.

Added in the same pass, because the screen showed it: **Quick replies**, the
five answers a jewellery shop types all day - collection, COD, delivery,
returns, custom order. Each one points back at the product page rather than
stating a policy in the chat: the page is the promise the customer was shown,
and a rule typed from memory at 1am is how a shop ends up owing something it
never offered.

### 4.66 Two doors to one job (27 Sep 2026)

Rajat, an hour after the WhatsApp tab went in: *"Do teen jagah WhatsApp
catalogue ka likha hai site me, mujhe kaha jaana hai, kya karna hai?"*

He was right and it was my fault. A `WhatsAppCatalog` dialog had sat on **All
products** since 19 Sep - the whole list as a paste-able message, and a
Commerce Manager CSV - and I built the new tab without noticing it. Two doors
to one job is worse than either door alone, and the person who has to choose
between them is the one who knows least about why there are two.

They are one now. The old dialog's two genuinely useful outputs - **copy the
whole list as one message** (for a status update or a broadcast) and
**download the CSV** (Meta Commerce Manager's columns, which are Google
Merchant's columns, so one file serves both) - moved into the WhatsApp tab's
catalogue card. `WhatsAppCatalog.jsx` is deleted, and the button on All
products is now a link to the tab.

Worth recording because it also answers "type or import": the CSV imports a
whole catalogue at once but needs the WhatsApp account linked to a Meta
Business account first. For the six items the house shop has live, typing them
in is quicker than the linking. The panel says so rather than leaving the
seller to find out.

### 4.67 The phone check, and the bug it had been hiding (27 Sep 2026)

Everything built through the night had been looked at on a 1440px laptop.
Mummy uses a phone, so the last job before dawn was 390px across ten seller
pages. One of them overflowed - and chasing it found a latent bug older than
anything built tonight.

**What went wrong, in layers.**
1. The WhatsApp tab pushed a 390px phone out to 453px. The first guess -
   long shop URLs not wrapping - was wrong: a plain `<h2>` was 453px too, so
   the *container* was wide, not the content.
2. `PanelShell` lays its pages out as **flex items**, and a flex item's
   default `min-width: auto` will not shrink below its content's minimum. The
   tab strip's minimum is the sum of its tabs, because each is `shrink-0
   whitespace-nowrap`. So `overflow-x-auto` never got its chance: instead of
   the strip scrolling, the whole page grew. **It had been latent since the
   tabs were built on 15 Sep** - five tabs fitted, and the sixth did not.
   `min-w-0` on the PanelTabs root.
3. That exposed the next layer. Grid items have the same `min-width: auto`
   rule, and a 60-character shop URL set the floor at 495px. Worth writing
   down because it is the part that is easy to get wrong: **`break-words`
   does not fix this.** Overflow-wrap changes how text *wraps*; it does not
   change what the browser counts as the element's minimum width. `min-w-0`
   on both grid columns does, and only then does `break-words` get to work.
4. With the page finally able to shrink, the **Guide** tab revealed its own
   overflow, from the review message's long link. Pre-existing, invisible
   until now, fixed with the same pair.

**Ten pages verified at 390px** - all six Grow tabs, the listing report, the
product form, All products and Orders: no horizontal scroll on any.

The lesson worth keeping: a page that will not shrink usually is not the
fault of the thing you just added. `min-width: auto` on flex and grid items
is the default, and it is almost never what a responsive layout wants.

### 4.68 A shop gets a name in the URL, and a way to be asked (27 Sep 2026)

Two of the three things left over from the WhatsApp night, both Rajat's yes.

**The short link.** A shop lived at `/sellers/6a93cf88fbb4f39f4a6d5618`, and
that string was about to go into a WhatsApp Business profile, a Google
Business Profile, an Instagram bio and onto parcel slips. Nobody types it and
it makes a family shop look like a database row. Shops now have a slug and
live at **`www.shopmasterpro.in/charming-jewels`**.

*The reserved list is the whole risk.* The link is at the ROOT, so a shop's
slug and a page of the site share one namespace. Next gives a static route
priority over a dynamic one, so a shop that minted the slug "cart" would not
break /cart - it would be quietly unreachable, with Settings showing the
seller a link that goes somewhere else. Nothing throws; the seller finds out
from a customer. So `utils/sellerSlug` refuses every route we have, every
policy page, everything a browser asks for on its own (`robots`, `_next`,
`well-known`), and a generous list of pages we have not built - losing "blog"
as a slug costs a shop nothing, losing /blog costs a rebuild. 11 tests.

*Both URLs still work, and only one is canonical.* `/sellers/<id>` is what
product pages link to and what Google already indexed, so it renders the same
view rather than redirecting - but the canonical on both is the short link.
Verified: both 200, both canonical to `/charming-jewels`, a nonsense path
404s, and `/cart` still wins.

A shop whose name yields nothing usable - Devanagari only - simply has no
slug and keeps the id URL. `slugify` returning '' is a real case, not an edge.

**Chat on WhatsApp, on the shop page only.** An order agreed inside a chat has
no order record, no courier booking and no returns cover, so the button must
never sit beside a Buy button competing with it. On the SHOP page it does the
opposite job: this is where a shopper decides whether a stranger in Jaipur is
real, and being able to ask is what settles that. Amazon, Flipkart and Meesho
all keep seller chat off the buy path. Verified: rendered on the shop page,
zero matches on a product page.

*No API, no BSP, no bill.* `wa.me` is a plain link. The WhatsApp Business
Platform - Gupshup, Twilio, WATI - exists to send business-initiated
messages, and is a different decision (WHAT-IS-LEFT §3d).

*The number is opt-in.* `Seller.whatsapp`, typed in Settings knowing it will
be public, and deliberately NOT `pickupAddress.phone`, which is a courier
contact the public endpoint has always withheld. It is kept out of `links`
too: those are URLs published as schema.org `sameAs`, and a phone number is
neither a URL nor a profile.

### 4.69 The shop page put its paperwork in front of its stock (30 Sep 2026)

Rajat, on his own phone at one in the morning: the first screen of
`/charming-jewels` is text and nothing else, and people do not read that much
— they leave.

He was right, and the research is not close. NN/g: **79% of users scan** a new
page rather than read it, only 16% read word by word, and more than **42% of
viewing time goes to the top 20%** of a page whatever its length. Baymard is
blunter for mobile commerce — the buying content belongs above long brand copy,
and anything that pushes the primary content off the first screen is a
**navigation failure**, their words.

What was on that first screen: the shop's name, three meta lines, the About
paragraph, two link chips, the seller-of-record line with the GST standing, and
the entire returns paragraph. Seven blocks. Not one product.

**Why this page in particular.** It is where the Google Business Profile's
*Website* button lands. Somebody arriving has just read the name, rating and
hours in the panel and tapped through to see the goods; the panel's 233
interactions all funnel here. The page answered with paperwork.

**What it is now.** The same shape the visitor just used in the panel — name,
the few facts that decide trust (rating, product count, city), an action row,
then the goods:

- the header keeps the name, the break note, and a single meta line. *Selling
  here since* moved down: it is trust detail, not a deciding fact
- **Chat on WhatsApp and the profile links are one action row**, the way the
  panel puts Website / Directions / Call together. WhatsApp stays on the shop
  page and never on a product page, for the reason in 4.68 — a deal agreed in
  a chat has no order record, no courier booking and no returns cover
- the product grid comes next, on the first screen on a 390px phone
- **About this shop** now holds the About, selling-since, the seller-of-record
  line and the returns paragraph, under the products. None of it was dropped:
  the legal line is what the Consumer Protection (E-Commerce) Rules 2020 ask a
  marketplace to show, and the returns line answers the real question about
  buying from a stranger. Both are read by people who have already decided to
  look, and they read better there than in front of the stock

**One thing the audit caught.** The action row's buttons were 36px tall.
That passes WCAG 2.2's 24px web minimum and fails our own checklist, which
asks for 44px on the customer side — `min-h-11` now, with the 8px between them
that adjacent touch targets need. Where two rules disagree, the stricter one is
ours.

**Not verified in a browser.** `next dev` is banned on this machine and
Playwright is not pointed at the live site, so this went out on lint plus a
structural check of the deployed HTML. It wants a real look on a phone.


### 4.70 A warning that is always on is the background (30 Sep 2026)

Rajat: *"seller aese bhi hote hai ki kisi ke paas har product sirf 1 hi hota
hai"* — and for that seller "Warn me at 10" fires on every product they own,
for ever.

**What the market does.** Shopify has **no built-in low-stock flag at all**;
it comes from apps, which set a threshold **per product**, and Shopify's own
low-stock reports default to *"less than 10 units"* — the same 10 we had.
Nobody ships a separate off switch, because the threshold is its own: nothing
holding stock can sit at or below zero, so **0 means the warning never fires**.

**Why it did not already work.** Typing 0 was allowed by the form and thrown
away by every reader: `product.lowStockThreshold || 10` turns 0 into 10, and
the product page's `|| 3` did the same. The identical falsy coercion that made
the shop page call a full shop empty a few hours earlier — `Number(0) || 10`
is 10, and missing is not the same answer as zero.

**What changed.** `thresholdOf` in `utils/availability` (and its mirror in
`lib/availability`) keeps 0 as an answer and only falls back when the field is
genuinely absent; `state` is never `low` when the threshold is 0, while `out`
is still always said, because running out is a fact and not a warning. The
three hand-written comparisons — the seller's badge, the shopper's *"Only n
left"*, the admin's global list — now all ask the same function, and the
admin's Mongo query counts `stock - reserved` like everything else instead of
the raw shelf.

**And the label finally says what it does.** The field had no hint at all,
while the `weight` field beside it explains itself. It now reads: *"0 = never
warn me. Below this your product list says Low, and the product page tells
shoppers how few are left. Leave 10 if unsure."* That second sentence admits
something the label had never mentioned — this one number also decides whether
a **shopper** is told how few are left. A seller switching off their own
warning is switching that off too, and they should know before they do.

Left for later, in §4 of the open list: splitting the two jobs into two
controls. At three sellers that is a cure ahead of the disease.


### 4.71 Both sides can see the proof; only one side could read the other's case (2 Oct 2026)

Rajat asked for OTP on every delivery - *"kam se kam proof rahega ki deliver kiya
hai"* - and then the harder half: *"customer bol de andar khali tha to?"*

Two complaints, and they need different answers. **An OTP proves the parcel
reached that person. It says nothing about what was inside it.** Shiprocket
offers neither as a seller setting (checked: Shipment Features, the VAS page,
Courier Selection, and their own documentation), so the question became what we
already have.

**Most of it, as it turned out.** `fulfilment.podUrl` - the courier's delivery
photo - is captured on every tracking sweep. `fulfilment.packProof` - the
seller's photo of the packed item with its tag, taken before the courier - has
an endpoint, a picker in the seller panel, a place in the admin's order view, a
seat in `receiptVerdict`, a line in the decision agent's brief, and a
`packProofRate` in `utils/risk.js` that flags a shop below 50%. Both sides are
already asked to show their working.

Two things were wrong, and this entry is both.

**One. The customer could not see the delivery photo.** The seller could, the
admin could, the decision agent was told about it. The buyer - the person
standing in a hallway wondering where the parcel went - was the only one who
could not. Amazon shows it on the order, and most of what it answers never
becomes a complaint: a family member took it in, or it went to a neighbour, and
seeing the doorway reminds them. It now sits under the stepper on a delivered
parcel, with the date, a full-size link, and a plain line pointing at
*Something's wrong* if the door is not theirs. Neutral wording: it is a record,
not an argument.

**Two. The buyer was being sent the seller's defence.** This was the real find.
`getOrderDetails` and `getMyOrders` replied with the whole Order document, so
every field of a fulfilment reached the customer - including
`disputeSellerNote`, `disputeSellerEvidence`, the seller's `packProof`, their
`receiptCheck`, the `cancelPenalty` that seller had been charged, and
`disputeBrief`, which is the decision agent's recommendation and confidence
**written for the admin**. A buyer arguing a dispute could read the other side's
case and the advice the admin had been given, before the admin had decided.

**It was never a decision - git says so.** `res.json({ order })` was written on
**6 Dec 2025**, when a fulfilment carried a status, an AWB, a courier and some
dates, and sending the whole document was a fair thing to do. The sensitive
fields all arrived together **nine months later**, on 13 Sep 2026, in the Fair
Returns commit (`949bb26`) that gave disputes two sides. Nobody reopened the
December line, so each new field quietly joined a payload written long before it.
The proof that nobody meant to send them: **no customer page reads any of them** -
the seller panel draws `packProof`, the admin panel draws it, the buyer's pages
never did. They were only ever in the JSON, where a network tab shows them.

This is the same illness as the four hand-written copies of the low-stock
threshold found on 30 Sep: a decision made once, and copies that grow afterwards
with nothing joining them back up.

`utils/parcelView.js` now shapes it, as an **allowlist** rather than a denylist -
and that choice is the whole point. A denylist would leak the next field somebody
adds, on the day they add it, exactly as this one did. An allowlist keeps a new
field private until somebody decides otherwise. Eleven tests in
`tests/parcelView.test.mjs`; the full suite is 164 files / 1567 tests, green.

**Three. The warning moved to where the decision is.** The Pack proof panel asks
before shipping, but a seller scrolling past it to *Book courier and ship* got no
signal at the one second it still mattered - once the parcel is with the courier
the photo can never be taken. The warning now sits under that button when the
proof is missing, in the same bargain the panel strikes: the shop is not blocked,
it is told what it is giving up.

### 4.72 GA4 was counting the shop as its own customers (2 Oct 2026)

Rajat opened Analytics and Merchant Center and asked whether the numbers were
real. They were not.

**What the property actually said.** 183 sessions in a month, and the shape gave
it away: **Direct 65%**, averaging **24 events and 4m 51s per session**. The most
viewed page on the whole site was *"Products · Seller · ShopMaster Pro"*. No
shopper types a URL and then performs twenty-four actions. It was Rajat and his
mother working in the panels, on the live site, all day. Organic Search (52
sessions, 21 events each) is partly the same - he searches his own shop on Google
to check it. The only traffic that looks like strangers is Referral: 7 sessions,
38 seconds, 9 events. So of 183 sessions, perhaps ten were real.

And the same doubt reaches Merchant Center, which reported its **first click
ever** (1). There is no internal-traffic filter there at all, so that click is
very possibly his own.

**Why the obvious fix was the wrong one.** GA4 ships an Internal Traffic filter,
and it matches on **IP**. Rajat asked the question that killed it: *"kya pata
kaunse device me chalenge"* - his laptop, his phone, his mother's phone, mobile
data, a home connection with a changing IP. An IP list is stale the week it is
written.

**So the filter is a path, not a device** - and, after Rajat pushed back, a
**label rather than a deletion.** The first version simply did not send the
event. He refused it: *"bhale hi jhel lenge apna traffic, lekin pata nahi chalega
ki apni site pe kaun kitna aata hai - dhokha nahi hona chahiye."* He was right; a
dropped event is gone, and there is then no way to check the rule is not hiding
real people.

`isInternalTraffic` in `lib/analytics.js` now decides, and `GoogleAnalytics.jsx`
**still sends the page_view**, carrying `traffic_type: 'internal'`. Two ways in,
because the path alone misses the bigger half: anything under `/admin` or
`/seller`, **and** any page at all while a seller or admin is signed in - which
covers the shop's own people browsing the storefront, something no path check
could catch.

**And the GA4 filter stays in Testing, deliberately.** The property already had a
data filter on exactly this parameter. Checking Google's behaviour reversed the
obvious move: **Testing marks matching events and keeps them; Active discards
them permanently**, from reports and from BigQuery, irreversibly. Setting it
Active would have reintroduced the very loss Rajat objected to. Left in Testing,
every event is stored and labelled, and both views - everything, or customers
only - are a dimension away.

`GoogleAnalytics.jsx` had already refused to load on localhost for exactly this
reason - its comment reads *"a day of building pages never counts as forty
visitors"* - but the panels are used on **production**, where that guard never
reached. Half the defence existed; this is the other half.

**The trap in it**, worth keeping in mind for anything similar: `/sellers` is the
public shop directory and `/sell` is the public "become a seller" page. A plain
`startsWith('/seller')` would have silently stopped counting two real storefront
pages. Each panel root is therefore matched exactly or with its trailing slash,
and the predicate was checked against all fifteen cases including those two.

Ecommerce events were checked and are **not** at fault: `view_item`,
`add_to_cart`, `begin_checkout` and `purchase` all fire correctly from
`lib/analytics.js`. Key events reading 0 simply means nothing has been bought yet.

### 4.73 Nothing on the site could be checked by a stranger (2-3 Oct 2026)

The footer could say who we are and where. A buyer who had never heard of the
shop could read all of it and verify none of it - a name, an address and a phone
number are what anyone can type.

ShopMaster Pro took its Udyam (MSME) registration on 2 Oct 2026 -
**UDYAM-RJ-17-0692439** - and that is the first thing on this site anybody can
turn back into the business themselves, at udyamregistration.gov.in →
Print/Verify. It matters to both sides of a marketplace: a buyer deciding
whether to pay a stranger, and a seller deciding whether to hand that stranger
their stock.

**Where it goes, from what Indian businesses actually do.** The convention is
to print it exactly where a GSTIN would sit - so: the footer's identity block
(every page) and the Contact page's address block. Those happen to be the same
two places Razorpay's website check and Google Merchant Center read, so one
change serves the stranger and the reviewer.

**Where it deliberately does not go: the seller's invoice.** There the SELLER is
the supplier and we print on their behalf - Amazon, Flipkart and Meesho all work
this way, the seller's name and GSTIN on the bill, the platform named only as
the channel. The operator's registration has no business on it (CLAUDE.md rule
one). The first draft of this change would have put it there. The place it DOES
belong is the commission invoice the platform owes each seller, which does not
exist yet (WHAT-IS-LEFT 2.85).

**It is not a GSTIN and never fills that field.** Udyam says the business
exists; a GSTIN says it is inside the tax system. Where a form asks for a GSTIN
the answer stays "not registered", which is what the shop pages already say.

Stored in admin Settings, not in code, and empty by default - the block does not
render until an admin saves a number, so nothing is ever invented.

**The map had to move first.** The Contact page searched Google for
`<legal name>, <address>`, which only worked because the operator's legal name
in Settings is "Charming Jewels" - a shop with a Business Profile. The operator
is a proprietorship, so its legal name is a PERSON, and Google finds nothing for
"Rajat Mittal, C-13 Hari Marg". Correcting the legal name - which the Udyam
certificate now settles, and which the footer needs because "A marketplace
operated by Charming Jewels" tells another seller their platform is a competing
shop - would have quietly emptied the map. It now searches the address alone,
which is the better query anyway: this is the PLATFORM's contact page, and
pinning a seller's Business Profile on it was the conflation being removed.

### 4.74 The seller had nowhere to put the one listing they already had (3 Oct 2026)

**Reference:** Justdial's own "claim your listing" flow, and the way Amazon,
Flipkart and Meesho seller profiles accept external profile URLs. Nothing
invented - the PLATFORM's settings have carried a Justdial field since the
start (`PlatformSettings.links.justdial`); only the seller side lacked one.

**Goal:** seller recruitment and trust. `links` exists for exactly one job -
every value is published as schema.org `sameAs` on the shop page, which is the
claim *"this website and that listing are one business"*. Google believes a
shop faster when the site it is reading already matches a listing it trusts.

**What was wrong.** A seller had five fields: Instagram, Google Business,
Facebook, YouTube, website. Those are the global profiles. The directory a
small Indian shop is most likely to be on - often a listing it never created
itself - was missing. Found on 3 Oct while clearing Charming Jewels' three
profile links off the *platform's* schema, where they had been telling Google
the marketplace and the jewellery shop were one entity. Two of the three had a
home to move to on the seller side. The Justdial one did not, so the fix for
one problem had no landing place for part of it.

**Built.** `Seller.links.justdial` on the model; `justdial:
/(^|\.)justdial\.com$/` in the host whitelist in `applyShopSettings`, so it is
checked exactly like every sibling rather than being the one field that would
publish any URL under the shop's name; the field in the seller panel's *"Your
shop on the web"*, placed above *"Your own website"* because far more sellers
have a Justdial page than a site of their own; the same field in the admin's
Edit shop dialog, since both doors run through one function; and an icon and
label on the shop page (`BookText`, "On Justdial") so it does not render as a
bare lowercase key.

`sameAs` needed no change - `buildShopSchema` reads `Object.values(links)`, so
the new field reached the shop page's structured data by itself. The test
asserts that journey end to end anyway: a link that saves but never reaches
`sameAs` would be worth nothing, and the two halves live in different files.

Five tests, RED first: stored and normalised, bare host accepted, a non-Justdial
URL refused by name, emptying is a change but emptying twice is not, and the
value arrives in `sameAs`.

### 4.75 The admin could read the answer but not the verdict on it (3 Oct 2026)

**Reference:** the LLM observability tools the market names - LangSmith,
Langfuse, Phoenix/Arize, Braintrust - all show the same three things on one
row: what was asked, what came back, and what the grader said about it. We had
the first two on /admin/ask and threw the third away.

**Goal:** trust, and the honest answer to "how do you know the assistant is any
good?" The weekly eval (2.23) is the OFFLINE exam - eleven fixed questions in
the lab. It cannot see what real people are being told.

**What changed.** `answerGate` already judges every live answer on its way out,
and `AssistLog` already kept the question, answer, model, lookups, passages,
time and the reader's thumb. The verdict was computed and dropped. It is now
stored (`quality`), with how much the answer had to read (`via`, `chunks`), and
both are printed under the answer when a row is opened - the gate line in amber
so a repaired answer is findable by eye down a hundred rows.

They sit on the same line **on purpose**: an answer the gate had to repair that
also found nothing to read is a retrieval problem wearing a model problem's
clothes, and the two are only legible together.

Nothing about what the person is told changed - the gate had already decided
that before this line runs. This only stops the reason being forgotten, and it
is what turns the log into evaluation on live traffic rather than a transcript.

### 4.76 The invoice carried the whole shop around it (4 Oct 2026)

Rajat printed an invoice and sent the PDF back: two pages, and the first one
had the search box, the category strip, "Abha" and a footer of policy links
wrapped around the bill. *"bill bill ki tarah kyu nhi, baaki other cheez kyu
aa rahi header footer pe."*

**What was actually wrong.** `Bill.jsx` had been styled for paper since the
day it was written - `print:` classes throughout - and says so in its own
header: the browser makes the PDF, so the page *is* the layout, and no PDF
library was ever wanted. That reasoning was sound. What nobody had hidden was
the chrome the ROOT layout wraps around every storefront route, and the bill
is a storefront route. Right intent, wrong output, which is why it survived
so long: every `print:` rule in the file was working.

So `ShopChrome` - which already knew the panels are not the shop - learned
that `/orders/<id>/bill` is a **document, not a page**. Hidden on screen as
well as on paper: a document that looks like a document is the one a person
keeps. Two pages became one, 197 KB became 95 KB.

**Then the second half of the complaint.** *"asli pdf download hona chahiye
download button pe."* Print gives a PDF but only through a dialog; it never
gives a FILE with the invoice number on it, ready to attach to an email. So
`GET /customer/orders/:id/invoice.pdf` now builds one with pdfkit and sends
it as an attachment named `CJ-26-27-00007.pdf` - the invoice's own serial, so
the number on the document and the name of the file are the same number.
2.8 KB of real text, against 95 KB of printed picture.

**The cost, named.** The invoice is now drawn twice, and a bill has real legal
weight: tax invoice vs plain invoice, HSN, CGST/SGST vs IGST. Two renderers
drift, and a customer holding two different numbers is the whole danger. Three
things hold them together: the split is still computed once in
`utils/invoice.js` and merely printed by both; `sellersOfRecord()` was lifted
out of `getOrderDetails` so one assembler answers "who is the supplier" for
page and file alike; and every assertion in `tests/invoicePdf.test.mjs`
compares the file against the PAYLOAD the page is sent, never against a figure
the test worked out for itself. 8 tests.

Both buttons stayed. Print is the one that works on any device and is what the
page was built for; Download is the one people ask for.

### 4.77 An order nobody sends, and money that is asked for twice (27 Dec 2026)

**Late orders.** A shop could leave an order unsent and nothing on the site said
so to anybody. Now the shop is reminded before the dispatch date, the customer
and the shop are told on the late day, the shop is warned again, and an order
still unsent after `cancelLateAfterDays` is called off by itself with a full
refund. That number ships as 0 = never; the admin sets it to 7 after reading
the first dry run. It costs the shop nothing. Meesho
closes such an order a day after its dispatch date; a week is gentler because
our shops are few and small. When the platform's own courier wallet is the
reason, nobody is given a cancel date and both sides are told it is our delay.
Code: `utils/lateDispatch.js`, `jobs/lateOrders.js`; `?dry=1` counts and sends
nothing.

**Refunds.** Each request to Razorpay is written down before it is sent, with
its own key, so a repeat is the same refund and not a second one (Razorpay's
own idempotency rule). A refund that cannot go yet is queued, and the admin's
bell says it goes by itself: one sent by hand as well would pay twice. A part
refund follows the price the customer paid after the coupon.

**One hand at a time.** Cancel, courier booking, cash taken by hand and the
refund job each hold the order while they change it (`utils/orderClaim.js`).

**Proof and its limit.** 2,035 tests, none of them on a real database. Before
the automatic cancel is switched on, its dry run is read once.
