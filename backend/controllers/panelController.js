const mongoose = require('mongoose');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const User = require('../models/User');
const Seller = require('../models/Seller');
const Payout = require('../models/Payout');
const { sendError } = require('../utils/apiError');
const { scoreListing } = require('../utils/listingScore');
const { computePerformance } = require('../utils/performance');
const { withShop } = require('../utils/shopNames');

/**
 * The pages the 13 Sep sidebar research said every marketplace panel has and
 * ours lacked: for the seller - Returns & issues, Promotions, Performance,
 * and the counts that badge the sidebar; for the admin - Products across
 * every seller, Customers, and its counts. Reads mostly; the two writes
 * (seller coupons, customer block) are small and guarded.
 */

// ----------------------------------------------------------------- helpers
const actionable = { $or: [{ paymentMethod: { $ne: 'razorpay' } }, { paymentStatus: { $ne: 'pending' } }] };

const sellerOrders = (sellerId, extra = {}) =>
  Order.find({ 'items.sellerId': sellerId, ...actionable, ...extra })
    .populate('customerId', 'name')
    .populate('items.productId', 'images')
    .sort({ updatedAt: -1 })
    .lean();

const mineOf = (order, sellerId) => (order.fulfilments || []).find((f) => String(f.sellerId) === String(sellerId));

const slim = (o, sellerId) => {
  const f = mineOf(o, sellerId) || {};
  const items = (o.items || []).filter((i) => String(i.sellerId) === String(sellerId));
  return {
    _id: o._id,
    orderNumber: o.orderNumber,
    customer: o.customerId?.name || null,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    items: items.map((i) => ({ name: i.name, quantity: i.quantity, image: i.productId?.images?.[0] || null })),
    status: f.status || o.status,
    returnStage: f.returnStage || null,
    returnReason: f.returnReason || null,
    returnResolution: f.returnResolution || null,
    returnRequestedAt: f.returnRequestedAt || null,
    // Whether a rider has been called, and whether the seller may call one yet:
    // the panel must not say "nothing to do" while the button is theirs to press.
    returnBookedAt: f.returnBookedAt || null,
    returnNeedsApproval: Boolean(f.returnNeedsApproval && !f.returnApprovedAt),
    replacementStage: f.replacementStage || null,
    disputeStatus: f.disputeStatus || null,
    disputeReason: f.disputeReason || null,
    disputeRaisedAt: f.disputeRaisedAt || null,
    ndrReason: f.ndrReason || null,
    ndrAttempts: f.ndrAttempts || 0,
    ndrAt: f.ndrAt || null,
    nprReason: f.nprReason || null,
    expectedDeliveryAt: f.expectedDeliveryAt || null,
  };
};

// ----------------------------------------------------------- seller: issues
/**
 * Returns & issues: three queues from the seller's own parcels. Meesho and
 * Flipkart keep these out of Orders because each needs a different action.
 */
exports.sellerIssues = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const orders = await sellerOrders(sellerId);
    const rows = orders.map((o) => slim(o, sellerId));
    const returns = rows.filter((r) => r.returnStage && r.returnStage !== 'rejected');
    const disputes = rows.filter((r) => r.disputeStatus);
    const delivery = rows.filter((r) => (r.ndrAttempts > 0 || r.nprReason) && !['delivered', 'cancelled', 'returned'].includes(r.status));
    res.json({
      returns,
      disputes,
      delivery,
      counts: {
        returns: returns.filter((r) => ['requested', 'picked', 'received'].includes(r.returnStage) && r.replacementStage !== 'delivered').length,
        disputes: disputes.filter((r) => r.disputeStatus === 'open').length,
        delivery: delivery.length,
      },
    });
  } catch (error) {
    sendError(res, error);
  }
};

// ------------------------------------------------------ seller: promotions
const couponView = (c) => ({
  _id: c._id,
  code: c.code,
  description: c.description,
  type: c.type,
  value: c.value,
  maxDiscount: c.maxDiscount,
  minOrderValue: c.minOrderValue,
  validFrom: c.validFrom,
  validUntil: c.validUntil,
  usageLimit: c.usageLimit,
  perCustomerLimit: c.perCustomerLimit,
  usedCount: c.usedCount,
  isActive: c.isActive,
  expired: Boolean(c.validUntil && new Date(c.validUntil) < new Date()),
});

exports.sellerCoupons = async (req, res) => {
  try {
    const coupons = await Coupon.find({ fundedBy: 'seller', sellerId: req.user._id, archivedAt: null }).sort({ createdAt: -1 }).lean();
    res.json({ coupons: coupons.map(couponView) });
  } catch (error) {
    sendError(res, error);
  }
};

/**
 * A seller-funded coupon: the discount comes off their own lines only
 * (utils/applyCoupon), so the platform never pays for a seller's sale. The
 * code is theirs to choose; it must be unique across the site.
 */
exports.createSellerCoupon = async (req, res) => {
  try {
    const { code, description, type, value, maxDiscount, minOrderValue, validFrom, validUntil, usageLimit, perCustomerLimit } = req.body || {};
    if (!code || !type || value == null) return res.status(400).json({ message: 'Code, type and value are required' });
    if (type === 'percent' && (Number(value) < 1 || Number(value) > 90)) return res.status(400).json({ message: 'A percentage between 1 and 90' });
    if (type === 'flat' && Number(value) < 1) return res.status(400).json({ message: 'A rupee amount of at least 1' });
    {
      // Trust queue: a coupon code is public text on every product page.
      const { byRules } = require('../utils/ai/moderate');
      const bad = byRules(String(req.body?.code || ''));
      if (bad.flagged) return res.status(400).json({ message: 'That code cannot be used - it looks like contact details or offensive words. Pick letters and numbers, e.g. DIWALI20.' });
    }
    const coupon = await Coupon.create({
      code: String(code).toUpperCase().trim(),
      description: description || null,
      type,
      value: Number(value),
      maxDiscount: maxDiscount ? Number(maxDiscount) : null,
      minOrderValue: minOrderValue ? Number(minOrderValue) : 0,
      fundedBy: 'seller',
      sellerId: req.user._id,
      validFrom: validFrom || Date.now(),
      validUntil: validUntil || null,
      usageLimit: usageLimit ? Number(usageLimit) : null,
      perCustomerLimit: perCustomerLimit ? Number(perCustomerLimit) : 1,
    });
    res.status(201).json({ coupon: couponView(coupon) });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'That code is already in use - choose another' });
    if (error.name === 'ValidationError') return res.status(400).json({ message: Object.values(error.errors)[0]?.message || 'Check the coupon' });
    sendError(res, error);
  }
};

/** A seller may remove their OWN coupon, on the same terms as the admin. */
exports.deleteSellerCoupon = async (req, res) => {
  try {
    const { removeCoupon } = require('./adminController');
    await removeCoupon({ _id: req.params.couponId, fundedBy: 'seller', sellerId: req.user._id }, res);
  } catch (error) {
    sendError(res, error);
  }
};

exports.toggleSellerCoupon = async (req, res) => {
  try {
    const coupon = await Coupon.findOne({ _id: req.params.couponId, fundedBy: 'seller', sellerId: req.user._id });
    if (!coupon) return res.status(404).json({ message: 'Coupon not found' });
    coupon.isActive = !coupon.isActive;
    await coupon.save();
    res.json({ coupon: couponView(coupon) });
  } catch (error) {
    sendError(res, error);
  }
};

// ----------------------------------------------------- seller: performance
exports.sellerPerformance = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const since = new Date(Date.now() - 30 * 86400000);
    const [orders, products] = await Promise.all([
      Order.find({ 'items.sellerId': sellerId, createdAt: { $gte: since } }).select('fulfilments createdAt cancelledBy paymentMethod paymentStatus').lean(),
      Product.find({ sellerId, isActive: true, isDeleted: { $ne: true } }).populate('category', 'name').lean(),
    ]);
    const scored = products.map((p) => ({ ...p, score: scoreListing({ ...p, category: p.category?._id || p.category }).score }));
    res.json(computePerformance({ orders, sellerId, products: scored }));
  } catch (error) {
    sendError(res, error);
  }
};

// ---------------------------------------------------- seller: nav counts
/** The badges on the sidebar: what is waiting, in one cheap call. */
exports.sellerNavCounts = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const orders = await Order.find({ 'items.sellerId': sellerId, ...actionable, status: { $in: ['pending', 'processing', 'shipped', 'delivered'] } })
      .select('fulfilments')
      .lean();
    let toPack = 0;
    let returns = 0;
    let disputes = 0;
    let delivery = 0;
    for (const o of orders) {
      const f = mineOf(o, sellerId);
      if (!f) continue;
      if (['pending', 'processing'].includes(f.status) && !f.awb) toPack += 1;
      if (['requested', 'picked', 'received'].includes(f.returnStage) && f.replacementStage !== 'delivered') returns += 1;
      if (f.disputeStatus === 'open') disputes += 1;
      if ((f.ndrAttempts > 0 || f.nprReason) && f.status === 'shipped') delivery += 1;
    }
    res.set('Cache-Control', 'private, max-age=30');
    res.json({ orders: toPack, issues: returns + disputes + delivery, returns, disputes, delivery });
  } catch (error) {
    sendError(res, error);
  }
};

// --------------------------------------------------------- admin: products
/**
 * Every seller's catalogue in one list - the marketplace's own QA view.
 * Listing score is computed here so the admin sees the same number the
 * seller's panel shows.
 */
exports.adminProducts = async (req, res) => {
  try {
    const products = await Product.find({ isDeleted: { $ne: true } })
      .select('name slug price stock isActive images description category color gender ageGroup brand weight tags sellerId createdAt updatedAt avgRating totalReviews')
      .populate('category', 'name')
      .sort({ updatedAt: -1 })
      .lean();
    const named = await withShop(products);
    const rows = named.map((p) => ({
      _id: p._id,
      name: p.name,
      slug: p.slug,
      price: p.price,
      stock: p.stock,
      isActive: p.isActive,
      image: p.images?.[0] || null,
      category: p.category?.name || null,
      shop: p.shop?.name || null,
      sellerId: p.sellerId,
      score: scoreListing({ ...p, category: p.category?._id || p.category }).score,
      avgRating: p.avgRating || 0,
      totalReviews: p.totalReviews || 0,
      updatedAt: p.updatedAt,
    }));
    res.json({
      products: rows,
      summary: {
        total: rows.length,
        weak: rows.filter((r) => r.score < 60).length,
        outOfStock: rows.filter((r) => r.stock === 0).length,
        hidden: rows.filter((r) => !r.isActive).length,
      },
    });
  } catch (error) {
    sendError(res, error);
  }
};

// -------------------------------------------------------- admin: customers
exports.adminCustomers = async (req, res) => {
  try {
    const users = await User.find({ role: 'customer' }).select('name email createdAt isVerified isBlocked lastLoginAt').sort({ createdAt: -1 }).lean();
    const stats = await Order.aggregate([
      { $match: actionable },
      {
        $group: {
          _id: '$customerId',
          orders: { $sum: 1 },
          spend: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] } },
          cancelled: { $sum: { $cond: [{ $eq: ['$cancelledBy', 'customer'] }, 1, 0] } },
          codPending: { $sum: { $cond: [{ $and: [{ $eq: ['$paymentMethod', 'cod'] }, { $eq: ['$status', 'cancelled'] }] }, 1, 0] } },
          disputes: { $sum: { $size: { $filter: { input: { $ifNull: ['$fulfilments', []] }, as: 'f', cond: { $in: [{ $ifNull: ['$$f.disputeStatus', ''] }, ['open', 'resolved_customer', 'resolved_seller']] } } } } },
          lastOrderAt: { $max: '$createdAt' },
        },
      },
    ]);
    const byId = new Map(stats.map((s) => [String(s._id), s]));
    const rows = users.map((u) => {
      const s = byId.get(String(u._id)) || {};
      return {
        _id: u._id,
        name: u.name,
        email: u.email,
        joinedAt: u.createdAt,
        verified: Boolean(u.isVerified),
        blocked: Boolean(u.isBlocked),
        orders: s.orders || 0,
        spend: Math.round(s.spend || 0),
        cancelled: s.cancelled || 0,
        codCancelled: s.codPending || 0,
        disputes: s.disputes || 0,
        lastOrderAt: s.lastOrderAt || null,
        // The fraud line, plain: a customer who cancels or disputes more than they keeps.
        flag: (s.cancelled || 0) >= 3 || (s.disputes || 0) >= 2 || ((s.orders || 0) >= 3 && (s.cancelled || 0) / s.orders > 0.5),
      };
    });
    res.json({ customers: rows, summary: { total: rows.length, flagged: rows.filter((r) => r.flag).length, blocked: rows.filter((r) => r.blocked).length } });
  } catch (error) {
    sendError(res, error);
  }
};

/** Block or unblock a customer. Blocked accounts cannot sign in or order; nothing is deleted. */
exports.setCustomerBlocked = async (req, res) => {
  try {
    const user = await User.findOne({ _id: req.params.userId, role: 'customer' });
    if (!user) return res.status(404).json({ message: 'Customer not found' });
    user.isBlocked = Boolean(req.body?.blocked);
    user.blockedReason = user.isBlocked ? String(req.body?.reason || '').slice(0, 300) : null;
    await user.save();
    res.json({ blocked: user.isBlocked });
  } catch (error) {
    sendError(res, error);
  }
};

// -------------------------------------------------------- admin: counts
exports.adminNavCounts = async (req, res) => {
  try {
    const Review = require('../models/Review');
    const [pendingSellers, disputes, payable, heldReviews, heldAbouts, heldReturns] = await Promise.all([
      Seller.countDocuments({ isApproved: { $ne: true }, kycStatus: { $ne: 'rejected' } }),
      Order.countDocuments({ 'fulfilments.disputeStatus': 'open' }),
      Payout.countDocuments({ status: 'pending' }),
      Review.countDocuments({ 'moderation.status': 'held' }),
      Seller.countDocuments({ 'aboutModeration.status': 'held' }),
      Order.countDocuments({ fulfilments: { $elemMatch: { returnNeedsApproval: true, returnApprovedAt: null, returnStage: 'requested' } } }),
    ]);
    res.set('Cache-Control', 'private, max-age=30');
    res.json({ sellers: pendingSellers, orders: disputes, payouts: payable, trust: heldReviews + heldAbouts + heldReturns });
  } catch (error) {
    sendError(res, error);
  }
};

// ------------------------------------------------- category requests
const CategoryRequest = require('../models/CategoryRequest');
const Category = require('../models/Category');
const { escapeRegex } = require('../utils/catalogueFilter');
const exactName = (name) => new RegExp(`^${escapeRegex(name)}$`, 'i');

/** Seller: ask for a category. One open request per name per seller. */
exports.requestCategory = async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (name.length < 2) return res.status(400).json({ message: 'Give the category a name' });
    if (await Category.exists({ name: exactName(name) })) {
      return res.status(409).json({ message: `"${name}" already exists - type it in the category box` });
    }
    const dup = await CategoryRequest.findOne({ sellerId: req.user._id, name: exactName(name), status: 'open' });
    if (dup) return res.status(409).json({ message: 'You have already asked for this one - it is with the admin' });
    /*
     * The id is checked before it reaches Mongoose (house rule 7), which every
     * other id in this file already was. Posting `{"parentCategory": {"$ne":
     * null}}` used to build `{_id: {$ne: null}, parentCategory: null}` - a
     * query that matches the FIRST top-level category instead of none, and
     * that id was then stored on the request. Nothing threw; the seller simply
     * got somebody else's parent. A malformed string is no parent either,
     * rather than a CastError the caller did not cause.
     */
    const wantedParent = req.body?.parentCategory;
    const parent =
      wantedParent && mongoose.isValidObjectId(wantedParent)
        ? await Category.findOne({ _id: wantedParent, parentCategory: null }).lean()
        : null;
    const request = await CategoryRequest.create({
      sellerId: req.user._id,
      name,
      parentCategory: parent?._id || null,
      note: req.body?.note ? String(req.body.note).slice(0, 300) : null,
    });
    res.status(201).json({ request });
  } catch (error) {
    sendError(res, error);
  }
};

/** Seller: my requests and their answers. */
exports.myCategoryRequests = async (req, res) => {
  try {
    const requests = await CategoryRequest.find({ sellerId: req.user._id }).populate('parentCategory', 'name').populate('createdCategory', 'name').sort({ createdAt: -1 }).limit(20).lean();
    res.json({ requests });
  } catch (error) {
    sendError(res, error);
  }
};

/** Admin: the open requests, with who asked. */
exports.adminCategoryRequests = async (req, res) => {
  try {
    const requests = await CategoryRequest.find({}).populate('sellerId', 'name').populate('parentCategory', 'name').populate('createdCategory', 'name').sort({ status: 1, createdAt: -1 }).limit(100).lean();
    const named = await withShop(requests.map((r) => ({ ...r, sellerId: r.sellerId?._id || r.sellerId, sellerName: r.sellerId?.name })));
    res.json({ requests: named.map((r) => ({ ...r, shop: r.shop?.name || r.sellerName || null })) });
  } catch (error) {
    sendError(res, error);
  }
};

/**
 * Admin decides: `create` makes the category under the (possibly changed)
 * parent and tells the seller; `decline` tells them why. Either way the
 * request closes - a seller never waits on a silent queue.
 */
exports.decideCategoryRequest = async (req, res) => {
  try {
    const request = await CategoryRequest.findById(req.params.requestId);
    if (!request || request.status !== 'open') return res.status(404).json({ message: 'No open request' });
    const { action, parentCategory, reply, googleProductCategory } = req.body || {};
    if (action === 'create') {
      const parentId = parentCategory || request.parentCategory;
      if (!parentId) return res.status(400).json({ message: 'Choose the main category it goes under' });
      const parent = await Category.findOne({ _id: parentId, parentCategory: null });
      if (!parent) return res.status(400).json({ message: 'That parent is not a main category' });
      const category = await Category.create({
        name: request.name,
        parentCategory: parent._id,
        googleProductCategory: googleProductCategory || parent.googleProductCategory || null,
        createdBy: req.user._id,
      });
      request.status = 'created';
      request.createdCategory = category._id;
      request.reply = reply || `Added under ${parent.name}. You can list in it now.`;
    } else if (action === 'decline') {
      request.status = 'declined';
      request.reply = reply || 'Not added - see the note.';
    } else {
      return res.status(400).json({ message: 'action must be create or decline' });
    }
    request.decidedAt = new Date();
    await request.save();
    res.json({ request });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'A category with that name already exists' });
    sendError(res, error);
  }
};
