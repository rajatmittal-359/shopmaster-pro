// backend/controllers/adminController.js
const { sendError } = require('../utils/apiError');
const { lowStockMatch } = require('../utils/availability');
// Mail bodies are plain sentences typed by the admin - escaped once, here.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mongoose = require('mongoose');
const User = require('../models/User');
const sendSafeEmail = require('../utils/sendSafeEmail');
const { commissionChangedEmail } = require('../utils/emailTemplates');
const Seller = require('../models/Seller');
const Category = require('../models/Category');
const Product = require('../models/Product');
const Order = require('../models/Order');
const { cancelOrderFor } = require('../utils/cancelOrder');
const { lateOrdersFilter, daysLate } = require('../utils/lateDispatch');

/**
 * SELLER MANAGEMENT
 */

/**
 * A seller as the shops list may show it. The page never drew the account
 * number or the PAN, but every load of it sent them to the browser for every
 * shop (27 Dec 2026); a payout asks for its own shop's account, with the
 * password.
 */
const withoutMoneyDetails = (s) => {
  const { bankDetails, ...rest } = typeof s?.toObject === 'function' ? s.toObject() : s;
  const pan = String(rest.application?.pan || '');
  return pan ? { ...rest, application: { ...rest.application, pan: `••••••${pan.slice(-4)}` } } : rest;
};
exports.withoutMoneyDetails = withoutMoneyDetails;

/**
 * No shop sells until the courier knows where to collect from. A marketplace
 * order that nobody can pick up is late from its first minute, and that is
 * found out only when it has been paid for (27 Dec 2026).
 */
const noPickupYet = (seller) =>
  seller.isPlatformOwned || seller.pickupAddress?.shiprocketNickname
    ? null
    : 'The courier does not know this shop yet. Ask the shop for its pickup address and phone, add it in Shiprocket (Settings, Pickup addresses), then put the name you gave it there under "Edit shop details for them", Shiprocket pickup nickname. After that this button works.';

const accountMail = (subject, text) => ({ subject, text, html: `<p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1f2937">${esc(text)}</p><p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px;color:#6b7280">ShopMaster Pro</p>` });

// Get all pending sellers (awaiting approval)
exports.getAllSellers = async (req, res) => {
  try {
    const allSellers = await Seller.find({})
      .populate("userId", "name email isVerified createdAt")
      .sort({ createdAt: -1 })
      .lean();

    // Account health beside each shop - the number the rulebook reviews on -
    // and which agreement they accepted. Same helper the seller's own
    // dashboard uses, so admin and seller see one figure.
    const { cancelStatsFor } = require('./sellerController');
    const sellerRules = require('../config/sellerRules');
    const { applicationFacts } = require('../utils/applicationFacts');
    const sellers = await Promise.all(
      allSellers.map(async (s) => ({
        ...withoutMoneyDetails(s),
        // The rate that will actually be charged, and whether it is the platform's.
        commissionRate: (await require('../utils/commission').rateFor(s)).rate,
        commissionIsDefault: (await require('../utils/commission').rateFor(s)).isDefault,
        cancellations: await cancelStatsFor(s.userId?._id || s.userId),
        agreementUpToDate: s.agreement?.version === sellerRules.version,
        // What the admin should know before approving (plan 2.19 / 2.40 - facts, no verdict).
        application: await applicationFacts(s),
        checks: require('../utils/kyc').applicationChecks(s),
        duplicates: s.isApproved ? [] : await require('../utils/application').duplicates(s).catch((err) => { console.error('duplicates check failed for', s._id, err.message); return null; }),
        applicationState: s.application?.status || '',
        infoRequested: s.application?.status === 'needs_info' ? s.application.infoRequested : null,
        board: s.application?.boardRead?.at ? s.application.boardRead : null,
        shopPhoto: s.application?.shopPhoto || '',
        legalName: s.application?.legalName || '',
      }))
    );

    res.json({ count: sellers.length, sellers, agreementVersion: sellerRules.version });
  } catch (error) {
    sendError(res, error);
  }
};


// Approve seller
exports.approveSeller = async (req, res) => {
  try {
    const { sellerId } = req.params;

    const applicant = await Seller.findById(sellerId);
    if (!applicant) return res.status(404).json({ message: 'Seller not found' });
    const missing = noPickupYet(applicant);
    if (missing) return res.status(400).json({ message: missing });

    const seller = await Seller.findByIdAndUpdate(
      sellerId,
      { isApproved: true, kycStatus: 'verified', 'application.status': 'approved', 'application.reviewedAt': new Date(), 'application.infoRequested': { reason: '', at: null } },
      { new: true }
    ).populate('userId', 'name email');

    if (!seller) {
      return res.status(404).json({ message: 'Seller not found' });
    }

    // The moment a shop waits for (plan 2.40): bell, push and mail, with the next step.
    setImmediate(() => require('../utils/notify').notify({ userId: seller.userId?._id || seller.userId, role: 'seller', category: 'account', title: `${seller.businessName} is approved 🎉`, body: 'Your products can go live now. Add the first one.', url: '/seller', tag: `seller-approved-${seller._id}`, mail: { subject: `${seller.businessName} is approved on ShopMaster Pro`, text: 'Your shop is approved. Your products can go live now - add the first one at /seller.', html: `<p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1f2937">${esc('Your shop is approved. Your products can go live now - add the first one at /seller.')}</p><p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px;color:#6b7280">ShopMaster Pro</p>` } }).catch((err) => console.error('approve notify failed:', err.message)));

    // Turned down earlier and approved now: its products come back at once.
    require('../utils/hiddenSellers').forget();

    res.json({
      message: 'Seller approved successfully',
      seller: withoutMoneyDetails(seller),
    });
  } catch (error) {
    sendError(res, error);
  }
};

// Reject seller
exports.rejectSeller = async (req, res) => {
  try {
    const { sellerId } = req.params;

    const reason = String(req.body?.reason || '').trim().slice(0, 400);
    const seller = await Seller.findByIdAndUpdate(
      sellerId,
      { isApproved: false, kycStatus: 'rejected', 'application.status': 'rejected', 'application.rejectReason': reason, 'application.reviewedAt': new Date() },
      { new: true }
    ).populate('userId', 'name email');

    if (!seller) {
      return res.status(404).json({ message: 'Seller not found' });
    }

    // Said to the shop, with the reason, and the door left open: they may fix and resubmit.
    const rejectBody = reason ? `${reason} - you can update the application and send it again.` : 'You can update the application and send it again.';
    setImmediate(() => require('../utils/notify').notify({ userId: seller.userId?._id || seller.userId, role: 'seller', category: 'account', title: `Application not approved · ${seller.businessName}`, body: rejectBody, url: '/sell', tag: `seller-rejected-${seller._id}`, mail: { subject: `Your ShopMaster Pro application - not approved this time`, text: `${rejectBody} Update it at /sell.`, html: `<p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1f2937">${esc(`${rejectBody} Update it at /sell.`)}</p><p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px;color:#6b7280">ShopMaster Pro</p>` } }).catch((err) => console.error('reject notify failed:', err.message)));

    require('../utils/hiddenSellers').forget();

    res.json({
      message: 'Seller rejected',
      seller: withoutMoneyDetails(seller),
    });
  } catch (error) {
    sendError(res, error);
  }
};
/*
 * Ask the applicant for one thing (plan 2.40) - Amazon's "additional
 * information required", without the week. The application moves to
 * needs_info, the shop gets a bell + mail naming exactly what, and the
 * moment they update it is back in the queue.
 */
exports.askSeller = async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim().slice(0, 400);
    if (reason.length < 4) return res.status(400).json({ message: 'Say what you need from them - one line.' });
    const seller = await Seller.findOneAndUpdate(
      { _id: req.params.sellerId, isApproved: false },
      { 'application.status': 'needs_info', 'application.infoRequested': { reason, at: new Date() } },
      { new: true }
    ).populate('userId', 'name email');
    if (!seller) return res.status(404).json({ message: 'No pending application with that id' });
    setImmediate(() => require('../utils/notify').notify({ userId: seller.userId?._id || seller.userId, role: 'seller', category: 'account', title: `One thing before approval · ${seller.businessName}`, body: reason, url: '/sell', tag: `seller-ask-${seller._id}`, mail: { subject: `One thing before your shop is approved - ${seller.businessName}`, text: `${reason} - update the application at /sell and it comes straight back to us.`, html: `<p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1f2937">${esc(`${reason} - update the application at /sell and it comes straight back to us.`)}</p><p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px;color:#6b7280">ShopMaster Pro</p>` } }).catch((err) => console.error('ask notify failed:', err.message)));
    res.json({ message: 'Asked', seller });
  } catch (error) {
    sendError(res, error);
  }
};

/*
 * Edit a shop's public details on its behalf (plan 2.42) - the same rules as
 * the seller's own Settings, plus a record and a bell to the seller naming
 * every field that changed. Not the bank account: money details are the
 * seller's alone to type.
 */
exports.getSellerShop = async (req, res) => {
  try {
    const s = await Seller.findById(req.params.sellerId).select('businessName about links showLocation offersFreeShipping pickupAddress adminEdits aiUnlimited homeTreatment isPlatformOwned commissionRate').lean();
    if (!s) return res.status(404).json({ message: 'Seller not found' });
    res.json({ shop: { businessName: s.businessName, about: s.about || '', links: s.links || {}, showLocation: Boolean(s.showLocation), offersFreeShipping: Boolean(s.offersFreeShipping), pickupAddress: s.pickupAddress || {}, aiUnlimited: Boolean(s.aiUnlimited), homeTreatment: Boolean(s.homeTreatment), isPlatformOwned: Boolean(s.isPlatformOwned), commissionRate: (await require('../utils/commission').rateFor(s)).rate }, adminEdits: (s.adminEdits || []).slice(-5).reverse() });
  } catch (error) {
    sendError(res, error);
  }
};

exports.editSellerShop = async (req, res) => {
  try {
    const seller = await Seller.findById(req.params.sellerId);
    if (!seller) return res.status(404).json({ message: 'Seller not found' });
    // This switch sets the commission to 0%, and the commission asks for the
    // password (routes/adminRoutes). The rest of the form does not need it.
    const { homeTreatment } = req.body || {};
    if (homeTreatment !== undefined && Boolean(homeTreatment) !== Boolean(seller.homeTreatment)) {
      let confirmed = false;
      require('../middlewares/requireRecentAuth')(req, res, () => { confirmed = true; });
      if (!confirmed) return undefined;
    }
    const { applyShopSettings } = require('./sellerController');
    const live = await require('../utils/liveSettings').liveSettings().catch(() => null);
    const platformRate = live?.rules?.defaultCommissionPct ?? require('../config/sellerRules').defaultCommissionPct ?? 8;
    const r = await applyShopSettings(seller, req.body || {}, { adminOnly: true, platformRate });
    if (r.error) return res.status(400).json({ message: r.error });
    if (!r.changed.length) return res.json({ message: 'Nothing changed', changed: [] });
    const note = String(req.body?.note || '').trim().slice(0, 200);
    seller.adminEdits = [...(seller.adminEdits || []).slice(-19), { at: new Date(), by: req.user._id, fields: r.changed, note }];
    await seller.save();
    if (r.changed.some((c) => c.startsWith('break '))) require('../utils/hiddenSellers').forget();
    const editBody = `${note ? `${note} - ` : ''}Check it under Settings. If this was not asked for, write to us.`;
    // Awaited, so the admin is told what actually reached the seller.
    const sent = await require('../utils/notify').notify({
      userId: seller.userId,
      role: 'seller',
      category: 'account',
      title: `Admin updated your ${r.changed.join(', ')}`,
      body: editBody,
      url: '/seller/settings',
      tag: `admin-edit-${seller._id}-${Date.now()}`,
      mail: { subject: `ShopMaster Pro updated your ${r.changed.join(", ")}`, text: `${editBody} Settings: /seller/settings.`, html: `<p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1f2937">${esc(`${editBody} Settings: /seller/settings.`)}</p><p style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px;color:#6b7280">ShopMaster Pro</p>` },
    }).catch((err) => ({ inApp: false, mailed: false, error: err.message }));
    res.json({ message: `Saved - ${r.changed.join(', ')}. ${sent.inApp ? 'Bell sent' : 'Bell failed'}${sent.mailed ? ', mail sent' : sent.inApp ? ', mail per their preferences' : ''}.`, changed: r.changed, aboutHeld: Boolean(r.aboutHeld), notified: sent });
  } catch (error) {
    sendError(res, error);
  }
};

// Suspend seller
exports.suspendSeller = async (req, res) => {
  try {
    const { sellerId } = req.params;
    const reason = String(req.body?.reason || '').trim().slice(0, 400);
    // The shop reads it, so there has to be one.
    if (reason.length < 4) return res.status(400).json({ message: 'Say why, in one line. The shop is told this.' });

    const seller = await Seller.findById(sellerId);
    if (!seller) {
      return res.status(404).json({ message: 'Seller not found' });
    }

    seller.status = 'suspended';
    seller.suspensionReason = reason;
    await seller.save();
    require('../utils/hiddenSellers').forget();

    // They used to find out from a panel that no longer opened.
    const stopped = `${seller.businessName} is paused on ShopMaster Pro: ${reason}. Your products are hidden and no new orders come in. For orders you already have, please keep the parcels ready: we book the courier for you and write to you about each one. Reply to this mail to tell us what has changed, and we will look at it again.`;
    setImmediate(() => require('../utils/notify').notify({ userId: seller.userId, role: 'seller', category: 'account', title: `Your shop is paused · ${seller.businessName}`, body: reason, url: '/seller', tag: `seller-suspended-${seller._id}-${Date.now()}`, mail: accountMail(`Your shop is paused · ${seller.businessName}`, stopped) }).catch((err) => console.error('suspend notify failed:', err.message)));

    return res.json({ message: 'Shop suspended. They have been told why.', seller: withoutMoneyDetails(seller) });
  } catch (error) {
    return sendError(res, error);
  }
};

// Activate seller
exports.activateSeller = async (req, res) => {
  try {
    const { sellerId } = req.params;

    const seller = await Seller.findById(sellerId);
    if (!seller) {
      return res.status(404).json({ message: 'Seller not found' });
    }

    const missing = noPickupYet(seller);
    if (missing) return res.status(400).json({ message: missing });

    seller.status = 'active';
    seller.suspensionReason = '';
    await seller.save();
    require('../utils/hiddenSellers').forget();

    const open = `${seller.businessName} is open again on ShopMaster Pro. Your products are back in the shop and new orders can come in. Please check your stock first.`;
    setImmediate(() => require('../utils/notify').notify({ userId: seller.userId, role: 'seller', category: 'account', title: `Your shop is open again · ${seller.businessName}`, body: 'Your products are back in the shop. Please check your stock first.', url: '/seller', tag: `seller-activated-${seller._id}-${Date.now()}`, mail: accountMail(`Your shop is open again · ${seller.businessName}`, open) }).catch((err) => console.error('activate notify failed:', err.message)));

    return res.json({ message: 'The shop is open again. They have been told.', seller: withoutMoneyDetails(seller) });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * CATEGORY MANAGEMENT
 */

/**
 * Create a category.
 *
 * TWO RULES, both of them about a category being a place products can live.
 *
 * 1. A MAIN CATEGORY IS A CONTAINER, NOT A SHELF.
 *    Products must sit on a leaf (see sellerController.validateLeafCategory),
 *    so a main category with no subcategories is a dead end: it shows up in the
 *    shop filter and nothing can ever be listed under it. Creating one now
 *    takes its subcategories with it, in the same request.
 *
 * 2. A CATEGORY HOLDING PRODUCTS CANNOT BECOME A PARENT.
 *    Nothing used to stop this. Give a subcategory to a category that already
 *    has products and those products are instantly sitting on a non-leaf - the
 *    exact state the leaf rule exists to prevent - and the seller cannot save
 *    an edit to them any more without moving them first. Move the products,
 *    then add the subcategory.
 */
exports.createCategory = async (req, res) => {
  try {
    const { name, description, parentCategory, googleProductCategory } = req.body;

    // Names of the subcategories to create alongside a new main category.
    const subcategories = Array.isArray(req.body.subcategories)
      ? req.body.subcategories.map((n) => String(n).trim()).filter(Boolean)
      : [];

    if (!name) {
      return res.status(400).json({ message: 'Category name is required' });
    }

    if (parentCategory) {
      const parentExists = await Category.findById(parentCategory);
      if (!parentExists) {
        return res.status(400).json({ message: 'Invalid parent category' });
      }

      // Max 2 levels.
      if (parentExists.parentCategory) {
        return res.status(400).json({
          message: 'Cannot create subcategory under another subcategory. Maximum 2 levels allowed.',
        });
      }

      // Rule 2.
      const held = await Product.countDocuments({
        category: parentCategory,
        isDeleted: { $ne: true },
      });
      if (held > 0) {
        return res.status(400).json({
          message:
            `"${parentExists.name}" already has ${held} product(s) listed directly in it. ` +
            'Move them into a subcategory first, then add subcategories here.',
        });
      }
    } else if (subcategories.length === 0) {
      // Rule 1.
      return res.status(400).json({
        message:
          'A main category needs at least one subcategory. Products are listed in subcategories, ' +
          'so a main category on its own is a heading nothing can go under.',
      });
    }

    const category = await Category.create({
      name,
      description,
      parentCategory: parentCategory || null,
      googleProductCategory: googleProductCategory || null,
      createdBy: req.user._id,
    });

    // Children are created after the parent so they inherit the right
    // ancestors. One that collides with an existing name is reported rather
    // than silently dropped.
    const created = [];
    const skipped = [];

    for (const childName of subcategories) {
      try {
        const child = await Category.create({
          name: childName,
          parentCategory: category._id,
          createdBy: req.user._id,
        });
        created.push(child);
      } catch (err) {
        skipped.push(childName);
        if (err.code !== 11000) throw err;
      }
    }

    await category.populate('parentCategory', 'name');

    res.status(201).json({
      message: skipped.length
        ? `Category created. These already existed and were skipped: ${skipped.join(', ')}`
        : 'Category created successfully',
      category,
      subcategories: created,
      skipped,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: 'Category already exists' });
    }
    sendError(res, error);
  }
};

exports.getCategories = async (req, res) => {
  try {
    const categories = await Category.find()
      .populate('createdBy', 'name')
      .populate('parentCategory', 'name')
      .sort({ name: 1 })
      .lean();

    // How many products sit in each one, counted in a single pass. Without
    // this the admin is asked to delete a category with no idea what is in it,
    // and an empty branch is invisible.
    const counts = await Product.aggregate([
      { $match: { isDeleted: { $ne: true } } },
      { $group: { _id: '$category', n: { $sum: 1 } } },
    ]);
    const productCount = new Map(counts.map((c) => [String(c._id), c.n]));

    const withCounts = categories.map((c) => ({
      ...c,
      productCount: productCount.get(String(c._id)) || 0,
    }));

    const mainCategories = withCounts.filter((c) => !c.parentCategory);
    const subCategories = withCounts.filter((c) => c.parentCategory);

    res.json({
      count: withCounts.length,
      mainCategories: mainCategories.length,
      subCategories: subCategories.length,
      categories: withCounts,
    });
  } catch (error) {
    sendError(res, error);
  }
};


// Update category
// Update category
exports.updateCategory = async (req, res) => {
  try {
    const { categoryId } = req.params;
    const { name, description, isActive, parentCategory, googleProductCategory, returnMode, returnModesAllowed } = req.body;

    // ✅ Validate parent if changing
    if (parentCategory) {
      if (parentCategory === categoryId) {
        return res.status(400).json({ message: 'Category cannot be its own parent' });
      }

      const parentExists = await Category.findById(parentCategory);
      if (!parentExists) {
        return res.status(400).json({ message: 'Invalid parent category' });
      }

      // ✅ Prevent creating 3-level hierarchy
      if (parentExists.parentCategory) {
        return res.status(400).json({ 
          message: 'Cannot set a subcategory as parent. Maximum 2 levels allowed.' 
        });
      }

      // ✅ Prevent circular reference (if this category has children)
      const hasChildren = await Category.findOne({ parentCategory: categoryId });
      if (hasChildren) {
        return res.status(400).json({ 
          message: 'Cannot convert a parent category to subcategory. It has existing subcategories.' 
        });
      }
    }

    // findByIdAndUpdate bypasses the pre('save') hook, so the materialized
    // path and slug are computed explicitly here to stay consistent.
    const update = { name, description, isActive };
    if (googleProductCategory !== undefined) update.googleProductCategory = googleProductCategory || null;

    /*
     * Fair Returns (§4.39): the admin decides, per category, which return
     * modes a seller may promise and which is the default - earrings and
     * innerwear are N by law of hygiene, sarees are R. The set can never be
     * empty and must contain the default; a product whose mode falls outside
     * the new set is read as the category default from then on
     * (utils/returnPolicy.effectiveReturnMode) - nothing is rewritten.
     */
    if (returnMode !== undefined || returnModesAllowed !== undefined) {
      const MODES = ['R', 'X', 'N'];
      const current = await Category.findById(categoryId).select('returnMode returnModesAllowed').lean();
      if (!current) return res.status(404).json({ message: 'Category not found' });
      const allowed = returnModesAllowed !== undefined ? [...new Set((Array.isArray(returnModesAllowed) ? returnModesAllowed : []).filter((m) => MODES.includes(m)))] : current.returnModesAllowed?.length ? current.returnModesAllowed : MODES;
      const mode = returnMode !== undefined ? returnMode : current.returnMode || 'R';
      if (!allowed.length) return res.status(400).json({ message: 'At least one return mode must be allowed' });
      if (!MODES.includes(mode)) return res.status(400).json({ message: 'returnMode must be R, X or N' });
      if (!allowed.includes(mode)) return res.status(400).json({ message: `The default (${mode}) must be one of the allowed modes` });
      update.returnMode = mode;
      update.returnModesAllowed = allowed;
      update.returnModeSetByAdmin = true;
    }
    if (parentCategory !== undefined) {
      update.parentCategory = parentCategory || null;
      update.ancestors = await Category.buildAncestors(parentCategory || null);
    }
    if (name) update.slug = Category.slugify(name);

    const category = await Category.findByIdAndUpdate(
      categoryId,
      update,
      { new: true, runValidators: true }
    ).populate('parentCategory', 'name');

    if (!category) {
      return res.status(404).json({ message: 'Category not found' });
    }

    res.json({
      message: 'Category updated successfully',
      category,
    });
  } catch (error) {
    sendError(res, error);
  }
};

// Delete category

// Delete category
exports.deleteCategory = async (req, res) => {
  try {
    const { categoryId } = req.params;

    // ✅ Check if category has products
    const productsCount = await Product.countDocuments({ category: categoryId });
    if (productsCount > 0) {
      return res.status(400).json({
        message: `Cannot delete category. ${productsCount} products are using it.`,
      });
    }

    // ✅ Check if category has subcategories
    const subCategoriesCount = await Category.countDocuments({ parentCategory: categoryId });
    if (subCategoriesCount > 0) {
      return res.status(400).json({
        message: `Cannot delete category. It has ${subCategoriesCount} subcategories. Delete them first.`,
      });
    }

    const category = await Category.findByIdAndDelete(categoryId);

    if (!category) {
      return res.status(404).json({ message: 'Category not found' });
    }

    res.json({
      message: 'Category deleted successfully',
    });
  } catch (error) {
    sendError(res, error);
  }
};


/**
 * ORDER OPERATIONS (read-only platform visibility)
 *
 * The admin previously had no order endpoint at all, so the platform operator
 * could not investigate a disputed order. Seller and customer order routes stay
 * scoped as they are; this is an additional admin-scoped view, not a relaxation
 * of those boundaries.
 */

// Get platform orders (paginated, optionally filtered)
exports.getAllOrders = async (req, res) => {
  try {
    const { status, paymentStatus, needsMe, find, page = 1, limit = 20 } = req.query;

    const filter = {};
    if (status) filter.status = status;
    if (paymentStatus) filter.paymentStatus = paymentStatus;
    // One order, from an alert's link or typed in: by id or by its number.
    const wanted = typeof find === 'string' ? find.trim().slice(0, 40) : '';
    if (wanted) Object.assign(filter, mongoose.isValidObjectId(wanted) ? { _id: wanted } : { orderNumber: wanted.toUpperCase() });

    /*
     * The orders waiting on a human.
     *
     * A disputed order was indistinguishable from any other in this list, so
     * the one screen that could settle an argument gave no hint that an
     * argument existed. Meanwhile the money sits held, which is fair to nobody
     * if nobody looks.
     */
    const now = new Date();
    const late = lateOrdersFilter(now);
    if (needsMe === 'true') {
      const argued = {
        $elemMatch: {
          $or: [
            { disputeStatus: 'open' },
            { returnStage: { $in: ['requested', 'picked'] } },
            /*
             * A replacement owed and not sent. It holds the seller's money the
             * same way an open return does, but the return itself reads
             * 'received' - so without this an exchange a seller had quietly
             * stopped acting on would appear settled to everyone except the
             * customer waiting for a parcel.
             */
            { replacementStage: 'due' },
            /*
             * A courier the seller could not book. Included because the seller
             * may simply have given up - and the commonest cause, a flat
             * Shiprocket wallet, is not something they can fix at all. If
             * nobody else can see it, nobody does.
             */
            { bookingFailedReason: { $ne: null }, status: { $in: ['pending', 'processing'] } },
          ],
        },
      };
      // And a parcel its seller has simply not sent by the promised date.
      // And money a person still has to send: see markRefundSent.
      filter.$or = [{ fulfilments: argued }, late, { 'items.refundStatus': 'owed' }];
    }

    const numericLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const numericPage = Math.max(Number(page) || 1, 1);

    const skip = (numericPage - 1) * numericLimit;

    const rows = (where, createdAt, from, many) =>
      Order.find(where)
        .populate('customerId', 'name email')
        .populate('items.sellerId', 'name email')
        .populate('shippingAddressId', 'phoneNumber street landmark city state zipCode')
        .sort({ createdAt })
        .limit(many)
        .skip(from);

    const total = await Order.countDocuments(filter);
    let orders;
    if (needsMe === 'true') {
      // Late parcels first, the longest wait on top; the rest after them, newest
      // first. Two groups read one after the other, so a page can span both.
      const lateOnly = { $and: [filter, late] };
      const lateTotal = await Order.countDocuments(lateOnly);
      const first = skip < lateTotal ? await rows(lateOnly, 1, skip, numericLimit) : [];
      const left = numericLimit - first.length;
      const rest = left > 0 ? await rows({ $and: [filter, { $nor: [late] }] }, -1, Math.max(skip - lateTotal, 0), left) : [];
      orders = [...first, ...rest];
    } else {
      orders = await rows(filter, -1, skip, numericLimit);
    }

    // The shop beside each parcel, with a number to ring: a late parcel is
    // settled by a phone call, and this list named neither side of it.
    const sellerIds = [...new Set(orders.flatMap((o) => (o.fulfilments || []).map((f) => String(f.sellerId))))];
    const shops = sellerIds.length
      ? await Seller.find({ userId: { $in: sellerIds } }).select('userId businessName pickupAddress.phone application.phone').lean()
      : [];
    const shopOf = new Map(shops.map((s) => [String(s.userId), { name: s.businessName, phone: s.pickupAddress?.phone || s.application?.phone || null }]));

    res.json({
      orders: orders.map((o) => {
        const order = o.toObject ? o.toObject() : o;
        return {
          ...order,
          fulfilments: (order.fulfilments || []).map((f) => ({ ...f, daysLate: daysLate(order, f, now), shop: shopOf.get(String(f.sellerId)) || null })),
        };
      }),
      total,
      currentPage: numericPage,
      totalPages: Math.ceil(total / numericLimit),
    });
  } catch (error) {
    sendError(res, error);
  }
};

// Get a single order in full (admin sees every seller's items, unlike the
// seller view which filters items down to that seller's own)
exports.getOrderById = async (req, res) => {
  try {
    const { orderId } = req.params;

    if (!mongoose.isValidObjectId(orderId)) {
      return res.status(400).json({ message: 'Invalid order id' });
    }

    const order = await Order.findById(orderId)
      .populate('customerId', 'name email')
      .populate('items.sellerId', 'name email')
      .populate('items.productId', 'name images')
      .populate('shippingAddressId');

    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    res.json({ success: true, order });
  } catch (error) {
    sendError(res, error);
  }
};

/**
 * PLATFORM ANALYTICS (STEP-6 ENHANCED)
 */

exports.getAnalytics = async (req, res) => {
  try {
    // ---------- BASIC COUNTS ----------
    // `ordersToday` really is today. The dashboard used to label the all-time
    // order count "Orders Today / Last 24 hours", which was simply false - it
    // read 10 while the newest order was a week old.
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [approvedSellers, pendingSellers, totalProducts, totalOrders, ordersToday] =
      await Promise.all([
        Seller.countDocuments({ isApproved: true }),
        Seller.countDocuments({ isApproved: false }),
        Product.countDocuments({ isDeleted: { $ne: true } }),
        Order.countDocuments(),
        Order.countDocuments({ createdAt: { $gte: dayAgo } }),
      ]);
    
    /**
     * Two different numbers, and the dashboard was showing the wrong one.
     *
     *   grossSales  everything customers paid - other sellers' money included
     *   revenue     the platform's own take, which is the commission
     *
     * "Platform Revenue: Rs18,496" was gross sales. The platform's actual
     * earnings on that are the commission alone - and Rs0 of it on the family
     * shop's own sales, which are set to 0%. Reading one as the other
     * overstates what the business earns by an order of magnitude.
     *
     * Commission is summed from the snapshot already on each order line
     * (utils/commission.js); nothing is recalculated here. Cancelled lines are
     * excluded because they were refunded.
     */
    const [grossAgg, commissionAgg] = await Promise.all([
      Order.aggregate([
        { $match: { paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Order.aggregate([
        { $match: { paymentStatus: 'paid' } },
        { $unwind: '$items' },
        { $match: { 'items.status': { $ne: 'cancelled' } } },
        { $group: { _id: null, total: { $sum: '$items.commissionAmount' } } },
      ]),
    ]);

    const grossSales = grossAgg[0]?.total || 0;
    const commissionEarned = Math.round((commissionAgg[0]?.total || 0) * 100) / 100;
    
    // ---------- REVENUE BY DAY (LAST 7 DAYS) ----------
    const now = new Date();
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(now.getDate() - 6); // today + last 6 days
    
    const revenueByDayAgg = await Order.aggregate([
      { 
    $match: { 
      paymentStatus: { $in: ['paid', 'completed'] },  // ← yaha
      createdAt: { $gte: sevenDaysAgo }
    }
  },
      { 
        $group: { 
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' }},
          total: { $sum: '$totalAmount' },
          count: { $sum: 1 }
        }
      },
      { $sort: { '_id': 1 }}
    ]);
    
    const revenueByDay = revenueByDayAgg.map(d => ({
      date: d._id,
      total: d.total,
      orders: d.count,
    }));
    
    // ---------- TOP SELLERS BY REVENUE ----------
    const topSellersAgg = await Order.aggregate([
        { 
    $match: { 
      paymentStatus: { $in: ['paid', 'completed'] }   // ← yaha
    }
  }, // ✅ Includes COD after delivery
      { $unwind: '$items' },
      { 
        $group: { 
          _id: '$items.sellerId',
          revenue: { $sum: { $multiply: ['$items.price', '$items.quantity'] }},
          itemsSold: { $sum: '$items.quantity' }
        }
      },
      { $sort: { revenue: -1 }},
      { $limit: 5 },
      { 
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'seller'
        }
      },
      { $unwind: '$seller' },
      { 
        $project: {
          _id: 1,
          revenue: 1,
          itemsSold: 1,
          sellerName: '$seller.name',
          sellerEmail: '$seller.email'
        }
      }
    ]);
    const topSellers = topSellersAgg;
    
    // ---------- GLOBAL LOW STOCK LIST ----------
    // Counted the way every other surface counts it (utils/availability):
    // against what can be promised, not the shelf, and skipping the sellers
    // who set the threshold to 0 because they stock one of everything and a
    // permanent warning tells nobody anything.
    const lowStockProducts = await Product.find({
      isActive: true,
      ...lowStockMatch(),
    })
    .populate('sellerId', 'name email')
    .populate('category', 'name')
    .sort({ stock: 1 })
    .limit(10);
    
    const lowStockGlobal = lowStockProducts.map(p => ({
      _id: p._id,
      name: p.name,
      stock: p.stock,
      lowStockThreshold: p.lowStockThreshold,
      sellerName: p.sellerId?.name,
      sellerEmail: p.sellerId?.email,
      category: p.category?.name,
    }));
    
    // ---------- RESPONSE (BACKWARD COMPATIBLE) ----------
    res.json({
      // old structure (AdminDashboard.jsx already use karta hai)
      sellers: {
        // Every seller on the platform, plus the two states separately. `total`
        // used to be the approved count alone, so the dashboard read 4 while
        // Manage Sellers listed 5.
        total: approvedSellers + pendingSellers,
        approved: approvedSellers,
        pending: pendingSellers,
      },
      products: totalProducts,
      orders: totalOrders,
      ordersToday,

      // What the platform actually earns: commission, not what customers spent.
      revenue: commissionEarned,
      grossSales,
      
      // new advanced analytics (future UI use ke liye ready)
      revenueByDay, // ✅ Now includes COD
      topSellers, // ✅ Now includes COD sellers
      lowStockGlobal,
    });
  } catch (error) {
    sendError(res, error);
  }
};

/**
 * The platform calling off an order.
 *
 * The admin could LOOK at orders and do nothing about them - there were two
 * read endpoints and no way to act. That is the one role that has to be able
 * to act: when a seller has gone quiet, when a customer cannot get through to
 * them, when something has plainly gone wrong, somebody has to be able to
 * refund the customer and close it.
 *
 * The whole order goes, not one seller's part: an admin stepping in is the
 * platform overriding everyone, and leaving half of it live would be a worse
 * outcome than either cancelling or not.
 */
exports.cancelOrderAsAdmin = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { reason } = req.body || {};

    if (!mongoose.isValidObjectId(orderId)) {
      return res.status(400).json({ success: false, message: 'Invalid order id' });
    }
    if (!reason || String(reason).trim().length < 3) {
      return res.status(400).json({
        success: false,
        message: 'A reason is required - it is shown to the customer and kept on the order',
      });
    }

    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    // Only a parcel still with its shop is cancelled, so only its courier matters here.
    const truth = require('../utils/deliveryTruth');
    if ((order.fulfilments || []).some((f) => ['pending', 'processing'].includes(f.status) && truth.hasCourier(order, f))) {
      return res.status(409).json({
        success: false,
        message: 'A courier is booked for this order. It has to be called off before the order can be cancelled.',
      });
    }

    const result = await cancelOrderFor(order, {
      by: 'admin',
      actorId: req.user._id,
      reason: String(reason).trim(),
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, message: result.message });
    }
    return res.json({ success: true, message: result.message });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * "I have sent this refund."
 *
 * A cash order has no payment to reverse, so its refund is a transfer somebody
 * makes from a bank app (utils/settleReturn marks it `owed`). It stays on the
 * admin's list until the reference is recorded here; the customer then hears it.
 */
exports.markRefundSent = async (req, res) => {
  try {
    const { orderId } = req.params;
    if (!mongoose.isValidObjectId(orderId)) return res.status(400).json({ success: false, message: 'Invalid order id' });
    const reference = typeof req.body?.reference === 'string' ? req.body.reference.trim().slice(0, 60) : '';
    if (reference.length < 4) return res.status(400).json({ success: false, message: 'Enter the UTR or UPI reference of the transfer - it is the only proof it was sent.' });

    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    const lines = order.items.filter((i) => i.refundStatus === 'owed');
    if (!lines.length) return res.status(400).json({ success: false, message: 'No refund is waiting to be sent by hand on this order.' });

    const amount = Math.round(lines.reduce((n, i) => n + (i.refundAmount || 0), 0) * 100) / 100;
    for (const item of lines) Object.assign(item, { refundStatus: 'completed', refundId: reference, refundedAt: new Date() });
    await order.save();
    setImmediate(() => require('../utils/notifyCustomer').refund(order, amount, true));
    return res.json({ success: true, message: `Recorded: ₹${amount} sent. The customer has been told.` });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * Booking the courier for a shop.
 *
 * For a shop that has packed the parcel and cannot press the button itself.
 * Done from the admin's own login, with a reason, so the order never says the
 * seller did something they did not (utils/bookParcel keeps who and why).
 */
exports.shipOrderAsAdmin = async (req, res) => {
  try {
    const { sellerId } = req.body || {};
    const reason = String(req.body?.reason || '').trim().slice(0, 300);

    if (typeof sellerId !== 'string' || !mongoose.isValidObjectId(sellerId)) {
      return res.status(400).json({ success: false, message: 'Say which shop the parcel is from' });
    }
    if (reason.length < 3) {
      return res.status(400).json({ success: false, message: 'A reason is required - the shop reads it and it is kept on the order' });
    }

    const { status, body } = await require('../utils/bookParcel').bookParcel({ orderId: req.params.orderId, sellerId, by: 'admin', actorId: req.user._id, reason });
    return res.status(status).json(body);
  } catch (error) {
    return sendError(res, error);
  }
};

const returnsUtil = require('../utils/settleReturn');

/**
 * The referee.
 *
 * WHY THE ADMIN NEEDED ANY OF THIS
 *   The admin could look at orders and cancel them. That was all. So when a
 *   customer said "it never arrived" and a seller said "I delivered it", there
 *   was nobody who could decide - no way to correct a wrong record, no way to
 *   stop the seller's payout while it was argued about, and no note left behind
 *   of what was decided or why.
 *
 *   Amazon's A-to-z Guarantee is the shape this follows: the buyer raises it,
 *   the seller answers with evidence, and the PLATFORM decides - then debits
 *   whoever was at fault. The one thing that makes it work is that the money is
 *   still on the platform when the decision is made, which is why an open
 *   dispute holds the payout (see utils/deliveryTruth.js).
 *
 * Every resolution is written onto the order with a reason. An admin who can
 * change a record silently is not a referee, they are a third party with a
 * motive nobody can audit.
 */
exports.resolveDispute = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { sellerId, inFavourOf, resolution, goodsReturned } = req.body || {};

    if (!mongoose.isValidObjectId(orderId)) {
      return res.status(400).json({ success: false, message: 'Invalid order id' });
    }
    if (!['customer', 'seller'].includes(inFavourOf)) {
      return res.status(400).json({
        success: false,
        message: "inFavourOf must be 'customer' or 'seller'",
      });
    }
    const note = String(resolution || '').trim();
    if (note.length < 3) {
      return res.status(400).json({
        success: false,
        message: 'Please record why you decided this. It is shown to both sides.',
      });
    }

    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const open = (order.fulfilments || []).filter(
      (f) =>
        f.disputeStatus === 'open' &&
        (!sellerId || String(f.sellerId) === String(sellerId))
    );
    if (!open.length) {
      return res
        .status(400)
        .json({ success: false, message: 'There is no open dispute on this order' });
    }

    const now = new Date();

    // Written first, so the save that records the refund also closes the dispute.
    // Closed by a later save, a failure between the two left it open to be decided,
    // and paid, again. Refused below, nothing is saved.
    for (const f of open) {
      f.disputeStatus = inFavourOf === 'customer' ? 'resolved_customer' : 'resolved_seller';
      f.disputeResolution = note;
      f.disputeResolvedAt = now;
    }

    if (inFavourOf === 'customer') {
      /*
       * The customer is believed: the parcel did not arrive, or what arrived
       * was not the goods. The delivery record is corrected rather than left
       * standing - a 'delivered' nobody believes is what released the money in
       * the first place - and the refund is raised through the same path a
       * received return uses, so there is one refund code path and not two.
       */
      for (const f of open) {
        f.status = 'returned';
        f.returnStage = 'received';
        f.returnedAt = now;
        f.deliveryConfirmedBy = 'admin';

        /*
         * A dispute decided for the customer is settled in MONEY, whatever they
         * originally asked for.
         *
         * Somebody who wanted an exchange and ended up in a dispute has already
         * been let down once by a parcel. Posting them a third one is not a
         * resolution, and leaving the request as 'replacement' would send
         * receiveReturn down the branch that deliberately refunds nothing - so
         * the admin would rule for the customer and no money would move.
         */
        f.returnResolution = 'refund';
        f.replacementStage = null;
      }

      /*
       * THE BUG THIS REPLACES
       *   This called receiveReturn without saying which parcels it meant, and
       *   receiveReturn only picks up returns at 'requested' or 'picked'. The
       *   loop above had already moved them to 'received', and a dispute about
       *   a DELIVERY has no return stage at all - so it found nothing every
       *   single time and refunded nobody. The 400 it came back with was
       *   swallowed, because only a 500 was surfaced.
       *
       *   Reproduced 7 Sep 2026:
       *     receiveReturn -> {ok:false, status:400, "There is no open return here"}
       *     refunds raised: 0
       *
       *   So the admin ruled for the customer, the parcel was marked returned,
       *   and not a rupee moved. Nothing on any screen said so.
       *
       * `goodsReturned` is asked of the admin rather than guessed, because the
       * two shapes of dispute want opposite answers and the record cannot tell
       * them apart:
       *   "it never arrived"        - the goods are gone; stock must NOT go back
       *   "they refused my return"  - the goods are with the seller; it must
       * Defaults to false: putting stock back that is not there sells an item
       * the shop does not have, and disappoints a second customer.
       */
      const result = await returnsUtil.receiveReturn(order, {
        by: 'admin',
        actorId: req.user._id,
        sellerId: sellerId || undefined,
        parcels: open,
        restock: goodsReturned === true,
      });

      if (!result.ok) {
        return res
          .status(result.status || 400)
          .json({ success: false, message: result.message });
      }
    }

    if (inFavourOf === 'seller') {
      // The ruling ends the return as well. It stayed 'picked', which holds the
      // payout (utils/deliveryTruth), so the shop won and was still never paid.
      for (const f of open) {
        if (!['requested', 'picked'].includes(f.returnStage)) continue;
        f.returnStage = 'rejected';
        f.returnNote = note;
      }
    }

    await order.save();

    console.log(
      `Dispute on ${order.orderNumber} resolved for the ${inFavourOf} by admin ${req.user._id}`
    );
    // Both sides hear the decision the same minute (plan 2.30).
    setImmediate(() => {
      require('../utils/notifyCustomer').disputeDecided(order, inFavourOf);
      const { notify } = require('../utils/notify');
      for (const f of open) {
        notify({ userId: f.sellerId, role: 'seller', category: 'disputes', title: inFavourOf === 'seller' ? `Dispute decided in your favour · ${order.orderNumber}` : `Dispute decided for the customer · ${order.orderNumber}`, body: inFavourOf === 'seller' ? 'Your payout proceeds.' : 'The refund goes to the customer; the reason is on the order.', url: `/seller/orders/${order._id}`, tag: `dispute-decided-${order._id}-${f.sellerId}` }).catch(() => {});
      }
    });

    return res.json({
      success: true,
      message: `Decided in the ${inFavourOf}'s favour. Both sides can see the reason.`,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * What the platform charges one seller.
 *
 * WHY THIS IS A SCREEN AND NOT A DATABASE EDIT
 *   `commissionRate` on a seller profile has always overridden the 8% default,
 *   so a negotiated rate was possible in the data. There was just no way to set
 *   one without opening the database - which meant "give my friend 0%" was a
 *   developer task, and every rate the platform agreed to lived only in
 *   somebody's memory.
 *
 * WHY CHANGING IT NEVER TOUCHES PAST ORDERS
 *   The rate is COPIED onto every order line when the order is placed, and all
 *   later money reads that copy (utils/commission.js). So this changes what the
 *   platform earns from here on, and cannot rewrite what a seller was already
 *   owed. That is deliberate: a payout run over old orders must produce the
 *   same answer today as it did last month.
 */
exports.setSellerCommission = async (req, res) => {
  try {
    const { sellerId } = req.params;
    const { commissionRate } = req.body || {};

    if (!mongoose.isValidObjectId(sellerId)) {
      return res.status(400).json({ success: false, message: 'Invalid seller id' });
    }

    // null or '' = back to the platform rate, so this shop follows the default again.
    const toDefault = commissionRate === null || commissionRate === '';
    const rate = toDefault ? null : Number(commissionRate);
    if (!toDefault && (!Number.isFinite(rate) || rate < 0 || rate > 100)) {
      return res.status(400).json({
        success: false,
        message: 'The commission rate must be a number between 0 and 100',
      });
    }

    const seller = await Seller.findById(sellerId);
    if (!seller) {
      return res.status(404).json({ success: false, message: 'Seller not found' });
    }

    // The mail and the reply speak in real numbers, never "null": the rate in force before and after.
    const { rateFor } = require('../utils/commission');
    const was = (await rateFor(seller)).rate;
    seller.commissionRate = rate;
    await seller.save();
    const now = await rateFor(seller);

    // Worth a log line: this is the platform's own revenue being changed, and
    // afterwards there is no other record of who did it or when.
    console.log(
      `Commission for ${seller.businessName} changed ${was}% -> ${now.rate}%${now.isDefault ? ' (platform rate)' : ''} by admin ${req.user._id}`
    );

    /*
     * Tell the seller, with both numbers.
     *
     * This decides what they take home on every sale from now on. Changing it
     * silently means they find out from a payout that is smaller than they
     * expected - and a marketplace that does that to the sellers it wants to
     * keep does not keep them. It is the same unfairness as any of the other
     * money rules here: the party with the power tells the other party
     * afterwards, or not at all.
     *
     * setImmediate, so a mail server having a bad afternoon cannot fail a
     * change that has already been saved.
     */
    setImmediate(async () => {
      try {
        const user = await User.findById(seller.userId).select('name email');
        if (!user?.email) return;

        const { subject, html, text } = commissionChangedEmail(
          { name: user.name, businessName: seller.businessName },
          { from: was, to: now.rate }
        );
        await sendSafeEmail({ toEmail: user.email, subject, html, text });
      } catch (err) {
        console.error('Commission email failed for', seller.businessName, '-', err.message);
      }
    });

    return res.json({
      success: true,
      message:
        now.rate === 0
          ? `${seller.businessName} now sells commission-free. Orders already placed keep the rate they were sold under.`
          : `${seller.businessName} is now on ${now.rate}%${now.isDefault ? ' (the platform rate)' : ''}. Orders already placed keep the rate they were sold under.`,
      commissionRate: now.rate,
      commissionIsDefault: now.isDefault,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

const Coupon = require('../models/Coupon');

/**
 * Coupons the platform runs.
 *
 * WHY AN ADMIN CAN CREATE BOTH KINDS AND A SELLER CANNOT
 *   `fundedBy` decides whose money pays for a discount. A platform-funded code
 *   comes out of the platform's commission; a seller-funded one comes out of
 *   the seller's own gross. Letting a seller create the first kind would let
 *   them spend somebody else's money, which is not a thing anybody should have
 *   to discover in a payout.
 */
exports.listCoupons = async (req, res) => {
  try {
    const coupons = await Coupon.find({ archivedAt: null }).sort({ createdAt: -1 }).limit(200);

    res.json({
      success: true,
      coupons: coupons.map((c) => ({
        ...c.toObject(),
        // How many are left, worked out here so three screens cannot each get
        // the arithmetic slightly different.
        remaining: c.usageLimit == null ? null : Math.max(0, c.usageLimit - c.usedCount),
      })),
    });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.createCoupon = async (req, res) => {
  try {
    const {
      code,
      description,
      type,
      value,
      maxDiscount,
      minOrderValue,
      fundedBy,
      sellerId,
      validFrom,
      validUntil,
      usageLimit,
      perCustomerLimit,
    } = req.body || {};

    {
      // Trust queue: a coupon code is public text on every product page.
      const { byRules } = require('../utils/ai/moderate');
      const bad = byRules(String(req.body?.code || ''));
      if (bad.flagged) return res.status(400).json({ message: 'That code cannot be used - it looks like contact details or offensive words. Pick letters and numbers, e.g. DIWALI20.' });
    }
    const coupon = await Coupon.create({
      code,
      description,
      type,
      value,
      maxDiscount: maxDiscount || null,
      minOrderValue: minOrderValue || 0,
      fundedBy,
      sellerId: fundedBy === 'seller' ? sellerId : null,
      validFrom: validFrom || Date.now(),
      validUntil: validUntil || null,
      usageLimit: usageLimit || null,
      perCustomerLimit: perCustomerLimit || 1,
      createdBy: req.user._id,
    });

    console.log(
      `Coupon ${coupon.code} created by admin ${req.user._id} - ${coupon.type} ${coupon.value}, funded by ${coupon.fundedBy}`
    );

    return res.status(201).json({ success: true, coupon });
  } catch (error) {
    // A duplicate code is a normal mistake, not a server fault.
    if (error.code === 11000) {
      return res
        .status(409)
        .json({ success: false, message: 'A coupon with that code already exists' });
    }
    if (error.name === 'ValidationError' || error.message) {
      return res.status(400).json({ success: false, message: error.message });
    }
    return sendError(res, error);
  }
};

/**
 * Turn a coupon on or off.
 *
 * Deliberately not a delete. Orders point at the code by TEXT, and a customer
 * asking why they were charged what they were charged deserves a record that
 * still exists. Switching it off stops it being used without erasing what
 * already happened under it.
 */
/**
 * Delete a coupon - really, when it has never been spent.
 *
 * @param {object} filter  narrows it to what this caller is allowed to touch
 *                         (the admin: any; a seller: their own)
 */
const removeCoupon = async (filter, res) => {
  const Coupon = require('../models/Coupon');
  const coupon = await Coupon.findOne({ ...filter, archivedAt: null });
  if (!coupon) return res.status(404).json({ message: 'Coupon not found' });

  if (!coupon.usedCount) {
    await coupon.deleteOne();
    return res.json({ success: true, deleted: true, message: 'Coupon deleted' });
  }

  coupon.archivedAt = new Date();
  coupon.isActive = false;
  await coupon.save();
  return res.json({
    success: true,
    archived: true,
    usedCount: coupon.usedCount,
    message: `Used ${coupon.usedCount} time${coupon.usedCount === 1 ? '' : 's'} - kept for those orders, and it can never be redeemed again.`,
  });
};
exports.removeCoupon = removeCoupon;

exports.deleteCoupon = async (req, res) => {
  try {
    await removeCoupon({ _id: req.params.couponId }, res);
  } catch (error) {
    sendError(res, error);
  }
};

exports.toggleCoupon = async (req, res) => {
  try {
    const { couponId } = req.params;

    if (!mongoose.isValidObjectId(couponId)) {
      return res.status(400).json({ success: false, message: 'Invalid coupon id' });
    }

    const coupon = await Coupon.findById(couponId);
    if (!coupon) {
      return res.status(404).json({ success: false, message: 'Coupon not found' });
    }

    coupon.isActive = !coupon.isActive;
    await coupon.save();

    return res.json({
      success: true,
      message: coupon.isActive
        ? `${coupon.code} is live again`
        : `${coupon.code} is switched off. Orders already placed with it are unaffected.`,
      isActive: coupon.isActive,
    });
  } catch (error) {
    return sendError(res, error);
  }
};
