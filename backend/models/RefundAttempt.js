const mongoose = require('mongoose');

/**
 * One request for money back, written down BEFORE Razorpay is asked.
 *
 * WHY (27 Dec 2026)
 *   The order was the only record, and it was saved after the money had gone.
 *   An answer that never came, or a save that failed, left nothing to say that
 *   a refund might already be out - and the next press asked for another. This
 *   row is there first, whatever happens next (utils/refund explains how it is
 *   used).
 *
 * state
 *   asking   sent, or about to be; the answer is not known
 *   raised   Razorpay has it; the order does not say so yet
 *   written  Razorpay has it and the order says so - finished
 *   refused  Razorpay said no, nothing went out - finished
 */
const schema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    paymentId: { type: String, required: true },
    /** Sent as X-Refund-Idempotency, and in the refund's notes so it can be looked up. */
    key: { type: String, required: true, unique: true },
    /** The order lines this money is for. */
    lines: [{ type: String }],
    /** The last of the order's money, delivery included. */
    whole: { type: Boolean, default: false },
    amount: { type: Number, required: true },
    state: { type: String, enum: ['asking', 'raised', 'written', 'refused'], default: 'asking', index: true },
    refundId: { type: String, default: null },
    refundStatus: { type: String, default: null },
    lastError: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.models.RefundAttempt || mongoose.model('RefundAttempt', schema);
