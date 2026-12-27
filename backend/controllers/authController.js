const User = require('../models/User');
const sellerRules = require('../config/sellerRules');

/**
 * Nobody sells here without reading the rules first - Amazon, Flipkart and
 * Meesho all put the agreement before the first listing, and so do we. The
 * page sends `acceptedSellerAgreement: true` with the version it showed; the
 * version has to be the current one, so a stale tab cannot accept last
 * year's terms.
 */
const agreementRefusal = (body = {}) => {
  const ok = body.acceptedSellerAgreement === true && String(body.agreementVersion || '') === sellerRules.version;
  return ok
    ? null
    : {
        message: 'Please read and agree to the Seller Agreement to sell on ShopMaster Pro.',
        agreementVersion: sellerRules.version,
      };
};
const acceptedNow = () => ({ version: sellerRules.version, acceptedAt: new Date() });
const Seller = require('../models/Seller');
const sessions = require('../utils/auth/session');
// Was used in three handlers without ever being required - an error there threw ReferenceError instead of answering.
const { sendError } = require('../utils/apiError');
const codes = require('../utils/auth/oneTimeCode');
const { isDisposable } = require('../utils/auth/disposableDomains');
const { openBusinessOf } = require('../utils/auth/openBusiness');
// Held as a module object, not destructured, so a test can stand in front of it.
const capabilities = require('../utils/capabilities');

/*
 * What these routes put in a query is text (27 Dec 2026). A JSON body can carry
 * an object where the page sends a string, and `{ "$regex": "^a" }` as the email
 * went straight into findOne: a script could spell out the addresses registered
 * here, or lock accounts whose address it did not know. Refused, never cleaned.
 */
const notText = (body, ...keys) => keys.some((k) => body?.[k] != null && typeof body[k] !== 'string');
const NOT_TEXT = { message: 'Please type your details in as plain text and try again.' };

/*
 * Second step on a new device (19 Sep 2026): the roles that touch money -
 * seller, admin - get an emailed code the first time a device signs in
 * (no session from that user-agent in 90 days, and the account has signed
 * in before). Shopify makes 2FA compulsory for staff; this is the free
 * version of the same idea. Customers get the "new sign-in" mail only.
 */
const needsSecondStep = async (user, req) => {
  // What the account can do, not its `role`: a customer who opened a shop keeps
  // the customer role (becomeSeller) and was signed in on any device with no code.
  const can = await capabilities.capabilitiesFor(user);
  if (!can.seller && !can.admin) return false;
  const Session = require('../models/Session');
  // Known = this browser's server-issued device cookie has signed this
  // account in within 90 days. The user-agent plays no part - it is a
  // header anyone can type (security review, 19 Sep 2026).
  const [known, any] = await Promise.all([sessions.knownDevice(user._id, req), Session.countDocuments({ userId: user._id })]);
  return any > 0 && !known;
};

/*
 * Sign-in lock (19 Sep 2026): ten wrong passwords lock the account for
 * fifteen minutes, whatever address they came from, and the owner is
 * mailed - the per-IP limiter does not stop a botnet trying one account.
 */
const LOCK_AFTER = 10;
const LOCK_MINUTES = 15;

const userBody = (user) => ({ id: user._id, name: user.name, email: user.email, role: user.role });

/** A fresh session on the response; the body the pages and the old app read. */
const signedIn = async (user, req, res, message, extra = {}) => {
  // Known or not is decided BEFORE issue writes the new row (and possibly the device cookie).
  const known = await sessions.knownDevice(user._id, req).catch(() => true);
  const issued = await sessions.issue(user, req, res);
  User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date(), failedLogins: 0, lockUntil: null } }).catch(require('../utils/quiet').quiet('last-login stamp'));
  // A device this account has not signed in from in 90 days gets a mail - the
  // one line that catches a stolen password before the order does.
  setImmediate(async () => {
    try {
      if (known) return;
      await require('../utils/notify').notify({ userId: user._id, role: user.role, category: 'account', title: 'New sign-in to your ShopMaster Pro account', body: `${sessions.describe(req.headers['user-agent'])} · if this was not you, change your password now.`, url: '/account', tag: `new-device-${user._id}-${Date.now()}`, mail: { subject: 'New sign-in to your ShopMaster Pro account', text: `Your account was just signed in to from ${sessions.describe(req.headers['user-agent'])} (${req.ip}). If this was you, nothing to do. If not, change your password at /account - that signs every device out.` } });
    } catch (err) {
      console.error('new-device mail failed:', err.message);
    }
  });
  return res.json({ message, token: issued.token, expiresIn: issued.expiresIn, role: user.role, user: userBody(user), ...extra });
};
const sendEmail = require('../utils/sendEmail');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const totpUtil = require('../utils/auth/totp');

/*
 * Two-step sign-in with an authenticator app (22 Sep 2026). When the account
 * has one, the password (or Google) earns a five-minute "pending" token, not
 * a session; /auth/login/totp trades the token plus the 6-digit code for the
 * session. The emailed new-device code is skipped for these accounts - the
 * authenticator is the stronger second step, and two second steps is a
 * sign-in nobody finishes. Shopify's staff two-step works the same way.
 * That trade only holds while the pending token opens nothing else:
 * authMiddleware refuses it, and tests/signInGuards keeps it so.
 */
const TOTP_PENDING_TTL_SECONDS = 5 * 60;
const secondFactorOrSignIn = async (user, req, res, message) => {
  if (!user.totp?.enabled) return signedIn(user, req, res, message);
  const pending = jwt.sign({ userId: String(user._id), tv: user.tokenVersion || 0, purpose: 'totp' }, process.env.JWT_SECRET, { expiresIn: TOTP_PENDING_TTL_SECONDS });
  sessions.record('login_totp_step', user._id, req);
  return res.status(202).json({ message: 'Enter the 6-digit code from your authenticator app.', code: 'totp_required', pending, expiresIn: TOTP_PENDING_TTL_SECONDS });
};
const hashRecovery = (code) => crypto.createHash('sha256').update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
/** Eight codes like K7PM-3QRD: 8 characters from an alphabet without 0/O/1/I. */
const newRecoveryCodes = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 8 }, () => {
    const raw = Array.from(crypto.randomBytes(8), (b) => alphabet[b % alphabet.length]).join('');
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
};
const { passwordResetEmail } = require('../utils/emailTemplates');

// Register
// Register
/** How long a caller must wait before another code can be sent. */
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

/** Same idea for reset links, which cost the same sending reputation. */
const RESET_RESEND_COOLDOWN_MS = 60 * 1000;

/** The shortest password that will be accepted when one is being replaced. */
const MIN_PASSWORD_LENGTH = 6;

/**
 * Where the reset link points. The API and the site are different origins in
 * every environment this runs in, so the backend cannot build this from the
 * request - a link to the API host would 404 in the person's browser.
 */
const frontendUrl = () =>
  (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');

/**
 * Sends a verification code and records when.
 *
 * Never throws. Whether the mail went is information the caller needs, not a
 * reason to undo work that already succeeded - the account is saved either
 * way, and a code can always be asked for again.
 *
 * @returns {Promise<boolean>} true when the mail was accepted for delivery
 */
const deliverOtp = async (user, otp) => {
  try {
    await sendEmail({
      to: user.email,
      subject: 'ShopMaster Pro - Verify your email',
      text: `Your OTP is ${otp}`,
      html: `<p>Your OTP is <strong>${otp}</strong></p>`,
    });

    user.otpLastSentAt = new Date();
    await user.save();
    return true;
  } catch (err) {
    // Loud in the log, because this is the shop's own problem to fix - an
    // expired plan, a revoked key - and no customer can tell us about it.
    // By id, not address: a log travels further than the mail would have.
    console.error('Could not send the verification code to account', String(user._id), '-', err.message);
    return false;
  }
};

exports.register = async (req, res) => {
  try {
    if (notText(req.body, 'name', 'email', 'password', 'businessName')) return res.status(400).json(NOT_TEXT);
    const { name, email, password, role, businessName } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ message: 'Name, email and password required' });
    }

    if (isDisposable(email)) {
      return res.status(400).json({ message: 'Please use a real email address - temporary inboxes cannot receive order updates or password resets.' });
    }

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: 'Email already exists' });
    }

    // Validate BEFORE the user row exists. The check used to run after
    // user.save(), so a seller who forgot their business name was left as a
    // saved account with the seller role and no seller profile - unable to
    // sell, and unable to register again with that email.
    const isSeller = role === 'seller';
    if (isSeller) {
      const refused = agreementRefusal(req.body);
      if (refused) return res.status(400).json(refused);
    }
    if (isSeller && !businessName) {
      return res.status(400).json({ message: 'Business name required for seller' });
    }

    const user = new User({
      name,
      email,
      password,
      role: isSeller ? 'seller' : 'customer',
    });

    const otp = user.generateOTP();
    await user.save();

    if (isSeller) {
      await Seller.create({ userId: user._id, businessName, agreement: acceptedNow() });
      setImmediate(() => require('../utils/notify').notifyAdmins({ category: 'account', title: `New seller application · ${businessName}`, body: 'Waiting for approval on Sellers.', url: '/admin/sellers', tag: `seller-apply-${user._id}` }).catch(() => {}));
    }

    // The account already exists by this point, so a mail that will not send
    // must NOT fail the request. It used to: the caller saw "Server error",
    // assumed nothing had happened, and tried again - only to be told the
    // email was taken. An account with no way in and no way to make another.
    const sent = await deliverOtp(user, otp);

    res.status(201).json({
      message: sent
        ? 'Registration successful. Please check your email for the OTP.'
        : 'Account created, but the verification code could not be sent right now. Please ask for a new code.',
      emailSent: sent,
      userId: user._id,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};


/**
 * Adding "seller" to an account that already exists.
 *
 * WHY THIS EXISTS
 *   Selling used to be chosen at sign-up, and it set `role` - so a customer who
 *   decided to sell had to register again with a different email and ended up
 *   with two accounts, two order histories and two passwords for one person.
 *   Etsy's own words are the test: "You'll use this account to run your shop
 *   and to buy from other makers on Etsy."
 *
 * WHAT IT DOES NOT DO
 *   It does not approve anybody. It creates the Seller record - which IS the
 *   application - and an admin approves it exactly as before. Nothing of theirs
 *   is public until then.
 *
 *   It also does not touch `role`. Authorisation reads capabilities from the
 *   database now, so a shopper who starts selling keeps every customer route
 *   they had - including their cart and their old orders.
 */
exports.becomeSeller = async (req, res) => {
  try {
    const live = await require('../utils/liveSettings').liveSettings();
    if (live && live.shop && live.shop.sellerSignupOpen === false) {
      return res.status(403).json({ message: 'New seller applications are paused for now. Write to us and we will tell you when they reopen.' });
    }
    const businessName = String(req.body?.businessName || '').trim();

    if (businessName.length < 2) {
      return res.status(400).json({ message: 'What is the shop called?' });
    }

    const refused = agreementRefusal(req.body);
    if (refused) return res.status(400).json(refused);

    const existing = await Seller.findOne({ userId: req.user._id }).select('isApproved status');

    if (existing) {
      // Not an error worth a 400 in the usual sense - they are simply already
      // in the queue, and the useful answer is where they are in it.
      return res.status(409).json({
        message: existing.isApproved
          ? 'This account already sells on ShopMaster Pro.'
          : 'Your application is already with us - an admin is reviewing it.',
        isApproved: existing.isApproved,
        status: existing.status,
      });
    }

    /*
     * The application proper (plan 2.40): PAN, GSTIN or enrolment number or
     * neither, legal name, phone, city, a photo of the board. Each field is
     * validated here (checksum, PAN-in-GSTIN) so a typo comes back as one
     * plain sentence rather than a rejection a week later. The old React
     * app sends only the name; that stays accepted until the cutover.
     */
    const { fieldsFrom } = require('../utils/application');
    const parsed = fieldsFrom(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    let shopPhoto = '';
    if (req.body?.shopPhotoDataUrl) {
      const up = await require('../utils/evidence').uploadEvidence([req.body.shopPhotoDataUrl], 'shopmaster-sellers', { max: 1 });
      if (!up.ok) return res.status(400).json({ message: up.message });
      shopPhoto = up.urls[0] || '';
    }
    const application = { ...parsed.fields, shopPhoto, status: 'submitted', submittedAt: new Date() };
    const seller = await Seller.create({ userId: req.user._id, businessName, agreement: acceptedNow(), application, ...(parsed.fields.gstin ? { gstNumber: parsed.fields.gstin } : {}) });
    setImmediate(() => {
      require('../utils/notify').notifyAdmins({ category: 'account', title: `New seller application · ${businessName}`, body: [application.city, application.gstin ? 'GSTIN' : application.enrolmentNumber ? 'GST enrolment' : 'no GST yet', application.pan ? 'PAN given' : 'no PAN'].filter(Boolean).join(' · '), url: '/admin/sellers', tag: `seller-apply-${req.user._id}` }).catch(() => {});
      // What the board says - one cheap vision call, recorded for the admin's list.
      if (shopPhoto) {
        require('../utils/boardRead').readBoard(shopPhoto, businessName)
          .then((b) => (b.ok ? Seller.updateOne({ _id: seller._id, 'application.shopPhoto': shopPhoto }, { $set: { 'application.boardRead': { text: b.text, isShop: b.isShop, at: new Date() } } }) : null))
          .catch((err) => console.warn('board read failed:', err.message));
      }
    });

    return res.status(201).json({
      message: 'Thank you. An admin will review your shop before it goes live.',
      seller: { businessName: seller.businessName, isApproved: seller.isApproved },
    });
  } catch (error) {
    console.error('BECOME SELLER ERROR:', error.message);
    return res.status(500).json({ message: error.message });
  }
};

/**
 * Signing in with Google.
 *
 * THE FLOW
 *   The browser gets an ID token from Google and posts it here. We verify it,
 *   then issue OUR OWN session token - the same one the password path issues.
 *   Google proves who somebody is; it does not become a second source of truth
 *   for sessions, and every authorisation check in this codebase keeps reading
 *   the one token it already understands.
 *
 * THREE CASES, AND THE ORDER MATTERS
 *   1. We have seen this Google account before -> sign them in. Matched on
 *      `sub`, never on email.
 *   2. The verified email belongs to an existing account -> LINK it. Somebody
 *      who registered with a password and later presses "Continue with Google"
 *      expects their orders to still be there, not a second empty account. This
 *      is only safe because Google has told us the address is verified.
 *   3. Nobody -> create a customer. No password: they never typed one, and an
 *      invented one is a credential nobody knows and everybody has to store.
 *
 * WHAT IT DOES NOT DO
 *   It does not make anybody a seller or an admin, whatever Google says. Role
 *   comes from our own records, and a new account is a customer like any other.
 */
exports.googleSignIn = async (req, res) => {
  try {
    const { verifyGoogleCredential } = require('../utils/googleIdentity');

    let identity;
    try {
      identity = await verifyGoogleCredential(req.body?.credential);
    } catch (err) {
      // 401, not 500: nothing is broken here, the credential simply did not
      // check out - and the message is written to be shown to a person.
      return res.status(401).json({ message: err.message });
    }

    let user = await User.findOne({ googleId: identity.googleId });

    if (!user) {
      user = await User.findOne({ email: identity.email });

      if (user) {
        user.googleId = identity.googleId;
        /*
         * Google has verified the address, which is exactly what our own OTP
         * proves. Somebody who signed up, never opened the email, and then came
         * back through Google should not be told to go and find that code.
         *
         * But whoever signed up was never shown to own the address, so the
         * password on the account may be a stranger's: register with somebody's
         * email, wait for them to arrive through Google, and that password
         * opened their account. An unproven account loses its password and any
         * session as it is linked - before the link is saved, so a failure in
         * between leaves nobody in. The owner can set one of their own later.
         */
        if (!user.isVerified) {
          await User.updateOne({ _id: user._id }, { $unset: { password: 1 } });
          await sessions.revokeAll(user, req, 'google_linked_unverified');
        }
        user.isVerified = true;
        await user.save();
      } else {
        user = await User.create({
          name: identity.name,
          email: identity.email,
          googleId: identity.googleId,
          isVerified: true,
          role: 'customer',
        });
      }
    }

    if (user.isBlocked) {
      return res.status(403).json({ message: 'This account has been blocked. Write to us if you think that is a mistake.' });
    }
    return secondFactorOrSignIn(user, req, res, 'Signed in with Google');
  } catch (error) {
    console.error('GOOGLE SIGN-IN ERROR:', error.message);
    return res.status(500).json({ message: 'Could not sign you in just now' });
  }
};

// Verify OTP
exports.verifyOtp = async (req, res) => {
  try {
    if (notText(req.body, 'email')) return res.status(400).json(NOT_TEXT);
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res.status(400).json({ message: 'Email and OTP required' });
    }

    const user = await User.findOne({ email }).select('+otp +otpExpiry');

    if (!user) {
      return res.status(400).json({ message: 'User not found' });
    }

    if (!user.verifyOTP(otp)) {
      return res.status(400).json({ message: 'Invalid or expired OTP' });
    }

    user.isVerified = true;
    user.otp = undefined;
    user.otpExpiry = undefined;
    await user.save();

    return signedIn(user, req, res, 'Email verified successfully');
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// Login
// Login
exports.login = async (req, res) => {
  try {
    if (notText(req.body, 'email', 'password')) return res.status(400).json(NOT_TEXT);
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password required' });
    }

    const user = await User.findOne({ email }).select('+password');

    if (!user) {
      return res.status(400).json({ message: 'Invalid credentials ! Please Signup first....' });
    }

    if (user.lockUntil && user.lockUntil > new Date()) {
      const mins = Math.max(1, Math.ceil((user.lockUntil - Date.now()) / 60000));
      // A reset does not lift the lock where two-step is on (see resetPassword), so it is not offered there.
      const orReset = user.totp?.enabled ? '' : ', or reset your password';
      return res.status(429).json({ message: `Too many wrong attempts. Try again in ${mins} minute${mins > 1 ? 's' : ''}${orReset}.`, code: 'locked' });
    }

    const isMatch = user.password ? await user.comparePassword(password) : false;
    if (!isMatch) {
      const failed = (user.failedLogins || 0) + 1;
      const update = { failedLogins: failed };
      if (failed >= LOCK_AFTER) {
        update.lockUntil = new Date(Date.now() + LOCK_MINUTES * 60000);
        update.failedLogins = 0;
        sessions.record('locked', user._id, req, { attempts: failed });
        setImmediate(() => require('../utils/notify').notify({ userId: user._id, role: user.role, category: 'account', title: 'Your account was locked for 15 minutes', body: 'Ten wrong passwords in a row. If that was not you, reset your password.', url: '/forgot-password', tag: `locked-${user._id}-${Date.now()}`, mail: { subject: 'ShopMaster Pro: too many sign-in attempts', text: `Ten wrong passwords were tried on your account, so it is locked for ${LOCK_MINUTES} minutes. If that was not you, reset your password - that signs every device out.` } }).catch(() => {}));
      } else {
        sessions.record('login_fail', user._id, req);
      }
      await User.updateOne({ _id: user._id }, { $set: update });
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    if (user.isBlocked) {
      return res.status(403).json({ message: 'This account has been blocked. Write to us if you think that is a mistake.' });
    }

    if (!user.isVerified) {
      // Names the way forward, since the code may never have arrived.
      return res.status(401).json({
        message: 'Please verify your email first. You can ask for a new code.',
        needsVerification: true,
        email: user.email,
      });
    }

    if (user.totp?.enabled) return secondFactorOrSignIn(user, req, res, 'Login successful');

    if (await needsSecondStep(user, req)) {
      const full = await User.findById(user._id).select('+oneTimeCode');
      const sent = await codes.sendCode(full, 'login');
      if (!sent.ok && !sent.retryInSeconds) return res.status(500).json({ message: sent.reason });
      sessions.record('login_second_step', user._id, req);
      return res.status(202).json({ message: `This device is new to your account. We sent a code to ${maskEmail(user.email)}.`, code: 'otp_required', email: user.email, retryInSeconds: sent.retryInSeconds || 0 });
    }

    return signedIn(user, req, res, 'Login successful');
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

const maskEmail = (e = '') => e.replace(/^(.)(.*)(@.*)$/, (m, a, b, c) => a + '*'.repeat(Math.min(6, b.length)) + c);

/** The second step: the emailed code after a correct password on a new device. */
exports.loginWithCode = async (req, res) => {
  try {
    const { email, otp } = req.body || {};
    if (!email || !otp) return res.status(400).json({ message: 'Email and code required' });
    if (notText(req.body, 'email')) return res.status(400).json(NOT_TEXT);
    const user = await User.findOne({ email }).select('+oneTimeCode');
    if (!user) return res.status(400).json({ message: 'That code is not right' });
    const r = await codes.checkCode(user, 'login', otp);
    if (!r.ok) return res.status(400).json({ message: r.reason });
    if (user.isBlocked) return res.status(403).json({ message: 'This account has been blocked. Write to us if you think that is a mistake.' });
    return secondFactorOrSignIn(user, req, res, 'Login successful');
  } catch (error) {
    return sendError(res, error);
  }
};

/** Send the login code again (60-second cooldown). */
exports.resendLoginCode = async (req, res) => {
  try {
    if (!req.body?.email) return res.status(400).json({ message: 'Email required' });
    if (notText(req.body, 'email')) return res.status(400).json(NOT_TEXT);
    const user = await User.findOne({ email: req.body.email }).select('+oneTimeCode');
    // Same answer whether or not the address exists - no account enumeration.
    if (!user || user.oneTimeCode?.purpose !== 'login') return res.json({ message: 'If a sign-in is waiting for a code, a new one has been sent.' });
    const sent = await codes.sendCode(user, 'login');
    if (!sent.ok) return res.status(429).json({ message: sent.reason, retryInSeconds: sent.retryInSeconds || 0 });
    return res.json({ message: 'A new code has been sent.' });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * Sends a fresh verification code.
 *
 * There was no way to do this at all. Anyone whose code never arrived - a mail
 * that bounced, a plan out of credit, an inbox that ate it - was simply stuck:
 * registered, unverified, unable to log in and unable to register again.
 */
exports.resendOtp = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'Email required' });
    if (notText(req.body, 'email')) return res.status(400).json(NOT_TEXT);

    const user = await User.findOne({ email }).select('+otp +otpExpiry +otpLastSentAt');

    // Deliberately the same answer for an address that has no account. The
    // register route already reveals which emails are taken, so this is not
    // secrecy - it is just refusing to hand out a second way to check.
    if (!user || user.isVerified) {
      return res.json({ message: 'If that address still needs verifying, a new code is on its way.' });
    }

    const since = user.otpLastSentAt ? Date.now() - user.otpLastSentAt.getTime() : Infinity;
    if (since < OTP_RESEND_COOLDOWN_MS) {
      return res.status(429).json({
        message: 'A code was just sent. Please wait a minute before asking for another.',
        retryAfterSeconds: Math.ceil((OTP_RESEND_COOLDOWN_MS - since) / 1000),
      });
    }

    const otp = user.generateOTP();
    const sent = await deliverOtp(user, otp);

    if (!sent) {
      // Said plainly. Telling someone to "check their email" for a message
      // that was never accepted sends them to wait for nothing.
      return res.status(502).json({
        message: 'We could not send the code right now. Please try again in a few minutes.',
      });
    }

    return res.json({ message: 'A new code is on its way.' });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
};


/**
 * "I forgot my password."
 *
 * There was no way to do this at all. Anyone who forgot their password was
 * locked out permanently - they could not log in, and registering again is
 * refused because the address is taken.
 *
 * THE ANSWER IS ALWAYS THE SAME, whether or not the address has an account.
 * A different reply for a real address turns this into a way to test which
 * emails are registered on the platform, one address at a time. Every seller's
 * and customer's address is worth something to a spammer, so the endpoint
 * refuses to confirm anything.
 */
exports.forgotPassword = async (req, res) => {
  // Said once and reused, so the two paths cannot drift apart and start
  // telling a caller which one they took.
  const neutral = {
    message:
      'If there is an account for that address, a reset link is on its way.',
  };

  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'Email required' });
    if (notText(req.body, 'email')) return res.status(400).json(NOT_TEXT);

    const user = await User.findOne({ email }).select(
      '+resetTokenHash +resetTokenExpiry +resetLastSentAt'
    );

    if (!user) return res.json(neutral);

    const since = user.resetLastSentAt
      ? Date.now() - user.resetLastSentAt.getTime()
      : Infinity;
    // Silently satisfied rather than a 429: a rate-limit reply that only ever
    // appears for real accounts is the same leak by another route.
    if (since < RESET_RESEND_COOLDOWN_MS) return res.json(neutral);

    const rawToken = user.generateResetToken();
    user.resetLastSentAt = new Date();
    await user.save();

    const link = `${frontendUrl()}/reset-password?token=${rawToken}`;
    const mail = passwordResetEmail(user, link);

    try {
      await sendEmail({ to: user.email, ...mail });
    } catch (err) {
      // Loud in the log because this is the shop's own problem to fix, and no
      // one locked out can report it. The caller still gets the neutral reply:
      // a delivery failure must not become a way to probe for real addresses.
      console.error(
        'Could not send the reset link to',
        user.email,
        '-',
        err.message
      );
    }

    return res.json(neutral);
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Sets the new password, given the token from the email.
 *
 * The token is hashed before it is looked up, because only the hash was ever
 * stored - see the User model. Expiry is checked in the query itself, so an
 * expired token cannot be matched at all rather than being matched and then
 * rejected.
 */
exports.resetPassword = async (req, res) => {
  try {
    if (notText(req.body, 'token', 'password')) return res.status(400).json(NOT_TEXT);
    const { token, password } = req.body;

    if (!token || !password) {
      return res
        .status(400)
        .json({ message: 'Reset link and new password are both required' });
    }
    if (String(password).length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
      });
    }

    const tokenHash = crypto
      .createHash('sha256')
      .update(String(token))
      .digest('hex');

    const user = await User.findOne({
      resetTokenHash: tokenHash,
      resetTokenExpiry: { $gt: new Date() },
    }).select('+resetTokenHash +resetTokenExpiry');

    if (!user) {
      return res.status(400).json({
        message: 'That reset link has expired or has already been used.',
      });
    }

    // The pre('save') hook hashes it; assigning the plain value here is
    // correct and matches how registration sets one.
    user.password = password;

    // Cleared in the same save, which is what makes the link single-use. Left
    // in place, one intercepted email would stay a working key for an hour.
    user.resetTokenHash = undefined;
    user.resetTokenExpiry = undefined;

    // Someone who resets a password they never set has proved they own the
    // inbox, which is exactly what verification asks for.
    if (!user.isVerified) user.isVerified = true;

    /*
     * The lock message says "or reset your password", and the person who did
     * was told to wait the fifteen minutes anyway. The count was against the
     * old password, which no longer exists.
     *
     * Not where two-step is on: the same lock counts wrong authenticator codes,
     * and lifting it here would let somebody holding the mailbox but not the
     * phone go on guessing, ten codes to a reset.
     */
    if (!user.totp?.enabled) {
      user.failedLogins = 0;
      user.lockUntil = null;
    }

    await user.save();
    // A reset means the old password may be in someone else's hands: every
    // device is signed out, every access token dies.
    await sessions.revokeAll(user, req, 'password_reset');

    return res.json({
      message: 'Your password has been changed. Every device has been signed out; you can sign in with it now.',
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
};

// ------------------------------------------------------------ the account
/**
 * "Not now", and "I have seen the tour" - remembered for the person (24 Sep
 * 2026).
 *
 * Rajat, on his phone: "kae baar not now kar diya, everytime i open fir se
 * dikh jata hai". These answers lived in localStorage, which is empty again
 * whenever the panel is opened from a link inside another app, in a private
 * tab, or on a second phone - so the panel kept asking a question it had
 * already been answered, and the first-visit coach marks would have started
 * over just as often.
 *
 * One key from a short list. The panel cannot invent keys, so this never
 * becomes a junk drawer of client state on the account.
 */
const PROMPTS = ['push', 'tour_seller', 'tour_admin'];

exports.dismissPrompt = async (req, res) => {
  try {
    const key = String(req.body?.key || '').trim();
    if (!PROMPTS.includes(key)) return res.status(400).json({ message: 'Unknown prompt' });
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $addToSet: { promptsOff: key } },
      { new: true },
    ).select('promptsOff');
    if (!user) return res.status(404).json({ message: 'Account not found' });
    return res.json({ promptsOff: user.promptsOff || [] });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * The three things every marketplace's Account page lets a person do and
 * ours did not: change their name, change their password, leave.
 */
exports.updateMe = async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (name.length < 2 || name.length > 50) return res.status(400).json({ message: 'A name between 2 and 50 characters' });
    req.user.name = name;
    await req.user.save();
    res.json({ user: { id: req.user._id, name: req.user.name, email: req.user.email, role: req.user.role } });
  } catch (error) {
    return sendError(res, error);
  }
};

/*
 * A reset link asked for earlier dies with the password or the address it was
 * for. It stayed good for its whole hour, so somebody who changed their
 * password because their mailbox was open to others could have it changed back
 * from the mail still sitting there.
 */
const forgetResetLink = (user) => {
  user.resetTokenHash = undefined;
  user.resetTokenExpiry = undefined;
};

exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!newPassword || String(newPassword).length < 6) return res.status(400).json({ message: 'The new password needs at least 6 characters' });
    const user = await User.findById(req.user._id).select('+password +resetTokenHash +resetTokenExpiry');
    // A Google-only account has no password yet; it may set one without a current one.
    if (user.password) {
      if (!currentPassword || !(await user.comparePassword(currentPassword))) {
        return res.status(400).json({ message: 'The current password is not right' });
      }
    }
    user.password = String(newPassword);
    forgetResetLink(user);
    await user.save();
    // Every other device out; this one gets a fresh session so the person
    // who just typed the new password is not asked to sign in again.
    await sessions.revokeAll(user, req, 'password_changed');
    return signedIn(user, req, res, 'Password changed. Every other device has been signed out.');
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * Delete my account - what India's DPDP Act calls erasure. The person's
 * name, email and password go; orders, reviews and payouts stay as records
 * (the law keeps ledgers), attributed to "Deleted account". Whatever is still
 * open is finished first: a customer's order, return or dispute, a seller's
 * parcels and the money owed to them (utils/auth/openBusiness).
 */
exports.deleteMe = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('+password');
    if (user.role === 'admin') return res.status(400).json({ message: 'The admin account cannot delete itself' });
    // Seller by capability, not `role`: a customer who opened a shop keeps the
    // customer role, and their products stayed on sale after they had gone.
    const { seller } = await capabilities.capabilitiesFor(user);
    // Everything is asked before anything is changed - a refusal leaves the account whole.
    const open = await openBusinessOf(user._id, { seller });
    if (open) return res.status(400).json({ message: open });
    if (seller) {
      await Seller.updateOne({ userId: user._id }, { status: 'suspended', suspensionReason: 'Account deleted by the seller' });
      const Product = require('../models/Product');
      await Product.updateMany({ sellerId: user._id }, { isActive: false });
    }
    const stamp = `${String(user._id).slice(-6)}`;
    user.name = 'Deleted account';
    user.email = `deleted-${stamp}@deleted.shopmasterpro.in`;
    user.googleId = undefined;
    user.password = require('crypto').randomBytes(24).toString('hex');
    user.isBlocked = true;
    user.blockedReason = 'Deleted by the user';
    user.deletedAt = new Date();
    user.totp = { enabled: false, secretEnc: '', pendingEnc: '', lastCounter: 0, recovery: [], enabledAt: null };
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();
    // The closed shop leaves the lists and the site's stored pages now, not when
    // they next expire - after the saves, or a page rebuilt in between keeps it.
    if (seller) require('../utils/hiddenSellers').forget();
    /*
     * What is theirs alone goes now: the bag, the wishlist, the bell, the
     * phone's push subscription, every session, and the addresses no order
     * ever used. Addresses an order points at are part of that order's
     * record (the invoice prints them) and stay a year - jobs/retention.
     *
     * An order names its buyer `customerId`. This asked for `userId`, matched
     * no order at all, and so deleted every address, those of parcels not yet
     * sent among them.
     */
    const Order = require('../models/Order');
    const used = await Order.distinct('shippingAddressId', { customerId: user._id });
    await Promise.all([
      require('../models/Session').deleteMany({ userId: user._id }),
      require('../models/Cart').deleteMany({ userId: user._id }),
      require('../models/Wishlist').deleteMany({ userId: user._id }),
      require('../models/Notification').deleteMany({ userId: user._id }),
      require('../models/PushSubscription').deleteMany({ userId: user._id }),
      require('../models/Address').deleteMany({ userId: user._id, _id: { $nin: used } }),
    ]);
    sessions.record('account_deleted', user._id, req);
    sessions.clearAuthCookies(res);
    res.json({ message: 'Your account has been deleted.' });
  } catch (error) {
    return sendError(res, error);
  }
};

/*
 * Sessions (19 Sep 2026, utils/auth/session): refresh, sign out of this or
 * every device, see the devices, and the step-up that money actions ask for.
 */
exports.refresh = async (req, res) => {
  try {
    const r = await sessions.rotate(req, res);
    if (!r.ok) {
      sessions.clearAuthCookies(res);
      return res.status(401).json({ message: r.reason, code: r.reuse ? 'reuse' : 'no_session' });
    }
    return res.json({ token: r.token, expiresIn: r.expiresIn, role: r.user.role, user: userBody(r.user) });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.logout = async (req, res) => {
  try {
    if (req.auth?.sid) await sessions.revoke(req.auth.sid, req.user._id);
    sessions.record('logout', req.user._id, req);
    sessions.clearAuthCookies(res);
    return res.json({ message: 'Signed out' });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.logoutAll = async (req, res) => {
  try {
    await sessions.revokeAll(req.user, req, 'logout_all');
    sessions.clearAuthCookies(res);
    return res.json({ message: 'Signed out of every device' });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.listSessions = async (req, res) => {
  try {
    return res.json({ sessions: await sessions.list(req.user._id, req.auth?.sid) });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.deleteSession = async (req, res) => {
  try {
    const r = await sessions.revoke(req.params.id, req.user._id);
    if (!r.matchedCount) return res.status(404).json({ message: 'That device is not signed in' });
    sessions.record('logout_device', req.user._id, req, { sid: req.params.id });
    return res.json({ message: 'That device has been signed out' });
  } catch (error) {
    return sendError(res, error);
  }
};

/** The password again (or Google, for an account without one) → ten minutes of step-up. */
exports.reauth = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('+password');
    let ok = false;
    if (req.body?.password && user.password) ok = await user.comparePassword(String(req.body.password));
    else if (req.body?.otp) {
      const full = await User.findById(req.user._id).select('+oneTimeCode');
      const r = await codes.checkCode(full, 'stepup', req.body.otp);
      ok = r.ok;
      if (!ok) return res.status(400).json({ message: r.reason, code: 'reauth_failed' });
    } else if (req.body?.credential) {
      const { verifyGoogleCredential } = require('../utils/googleIdentity');
      const identity = await verifyGoogleCredential(req.body.credential).catch(() => null);
      ok = Boolean(identity && identity.googleId && identity.googleId === user.googleId);
    }
    if (!ok) {
      sessions.record('reauth_fail', user._id, req);
      return res.status(400).json({ message: user.password ? 'That password is not right' : 'Use the emailed code to continue', code: 'reauth_failed' });
    }
    const token = sessions.grantReauth(res, user, req.auth?.sid);
    sessions.record('reauth', user._id, req);
    return res.json({ message: 'Confirmed', reauthToken: token, expiresIn: sessions.REAUTH_TTL_SECONDS });
  } catch (error) {
    return sendError(res, error);
  }
};

/** Step-up by emailed code - for an account without a password, or anyone who prefers it. */
exports.reauthCode = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('+oneTimeCode');
    const sent = await codes.sendCode(user, 'stepup');
    if (!sent.ok) return res.status(429).json({ message: sent.reason, retryInSeconds: sent.retryInSeconds || 0 });
    return res.json({ message: `A code has been sent to ${maskEmail(user.email)}.` });
  } catch (error) {
    return sendError(res, error);
  }
};

/*
 * Changing the sign-in email (19 Sep 2026). Two steps behind step-up: the
 * code goes to the NEW address, so it is proven before it becomes the
 * login; the old address is told afterwards. Every other device is signed
 * out - the email is the account's key.
 */
exports.requestEmailChange = async (req, res) => {
  try {
    const next = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next)) return res.status(400).json({ message: 'That does not look like an email address' });
    if (isDisposable(next)) return res.status(400).json({ message: 'Please use a real email address - temporary inboxes cannot receive order updates or password resets.' });
    if (next === String(req.user.email).toLowerCase()) return res.status(400).json({ message: 'That is already your email' });
    if (await User.exists({ email: next })) return res.status(400).json({ message: 'That email is already on another account' });
    const user = await User.findById(req.user._id).select('+oneTimeCode');
    const sent = await codes.sendCode(user, 'email_change', { to: next });
    if (!sent.ok) return res.status(429).json({ message: sent.reason, retryInSeconds: sent.retryInSeconds || 0 });
    return res.json({ message: `A code has been sent to ${next}. Enter it here to finish.` });
  } catch (error) {
    return sendError(res, error);
  }
};

exports.confirmEmailChange = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('+oneTimeCode +resetTokenHash +resetTokenExpiry');
    const r = await codes.checkCode(user, 'email_change', req.body?.otp);
    if (!r.ok) return res.status(400).json({ message: r.reason });
    if (await User.exists({ email: r.target })) return res.status(400).json({ message: 'That email is already on another account' });
    const old = user.email;
    user.email = r.target;
    user.isVerified = true;
    forgetResetLink(user);
    await user.save();
    sessions.record('email_changed', user._id, req, { from: old, to: r.target });
    sendEmail({ to: old, subject: 'ShopMaster Pro - your sign-in email was changed', text: `The email on your ShopMaster Pro account was changed to ${r.target}. If this was not you, reply to this mail now.` }).catch(require('../utils/quiet').quiet('email-changed mail to the old address'));
    await sessions.revokeAll(user, req, 'email_changed');
    return signedIn(user, req, res, `Your email is now ${r.target}. Every other device has been signed out.`);
  } catch (error) {
    return sendError(res, error);
  }
};

/*
 * ---- Two-step sign-in (authenticator app) ------------------------------
 * Setup: a fresh secret is sealed into totp.pendingEnc and shown once (QR +
 * key). Verify: the first correct code moves it to secretEnc, turns the
 * step on and hands out eight recovery codes, shown once. Login: pending
 * token + code (or a recovery code) → session. Disable: a current code,
 * behind step-up; refused for admins, whose second step is mandatory.
 */

const TOTP_EXPIRED = { message: 'That sign-in has expired. Start again with your password.', code: 'totp_expired' };

/*
 * A wrong code counts like a wrong password: ten in a row lock the account
 * for fifteen minutes. A six-digit code has a million values and the window
 * accepts three, so the per-IP limiter alone would leave a distributed guess
 * a real chance; the lock closes it.
 */
const wrongCode = async (user, req) => {
  sessions.record('totp_fail', user._id, req);
  const failed = (user.failedLogins || 0) + 1;
  const update = failed >= LOCK_AFTER ? { failedLogins: 0, lockUntil: new Date(Date.now() + LOCK_MINUTES * 60000) } : { failedLogins: failed };
  if (failed >= LOCK_AFTER) sessions.record('locked', user._id, req, { attempts: failed, step: 'totp' });
  await User.updateOne({ _id: user._id }, { $set: update });
};

/** The second step of a sign-in: the pending token and the authenticator's code (or a recovery code). */
exports.loginWithTotp = async (req, res) => {
  try {
    const { pending, code } = req.body || {};
    if (!pending || !code) return res.status(400).json({ message: 'Code required' });
    let claims;
    try {
      claims = jwt.verify(String(pending), process.env.JWT_SECRET);
    } catch {
      return res.status(401).json(TOTP_EXPIRED);
    }
    if (claims.purpose !== 'totp') return res.status(401).json(TOTP_EXPIRED);
    const user = await User.findById(claims.userId).select('+totp.secretEnc +totp.lastCounter +totp.recovery');
    if (!user || !user.totp?.enabled || (user.tokenVersion || 0) !== (claims.tv || 0)) return res.status(401).json(TOTP_EXPIRED);
    if (user.isBlocked) return res.status(403).json({ message: 'This account has been blocked. Write to us if you think that is a mistake.' });
    if (user.lockUntil && user.lockUntil > new Date()) {
      const mins = Math.max(1, Math.ceil((user.lockUntil - Date.now()) / 60000));
      return res.status(429).json({ message: `Too many wrong attempts. Try again in ${mins} minute${mins > 1 ? 's' : ''}.`, code: 'locked' });
    }

    const given = String(code).replace(/\s+/g, '');
    if (/^\d{6}$/.test(given)) {
      const secret = totpUtil.openSecret(user.totp.secretEnc);
      const out = {};
      // Replay: a code that already signed in this window is refused.
      if (!secret || !totpUtil.verifyTotp(secret, given, { out }) || out.counter <= (user.totp.lastCounter || 0)) {
        await wrongCode(user, req);
        return res.status(400).json({ message: 'That code is not right. Codes change every 30 seconds - try the current one.', code: 'totp_failed' });
      }
      await User.updateOne({ _id: user._id }, { $set: { 'totp.lastCounter': out.counter } });
    } else {
      const h = hashRecovery(given);
      if (!(user.totp.recovery || []).includes(h)) {
        await wrongCode(user, req);
        return res.status(400).json({ message: 'That code is not right.', code: 'totp_failed' });
      }
      const left = user.totp.recovery.length - 1;
      await User.updateOne({ _id: user._id }, { $pull: { 'totp.recovery': h } });
      sessions.record('totp_recovery_used', user._id, req, { left });
      setImmediate(() => require('../utils/notify').notify({ userId: user._id, role: user.role, category: 'account', title: 'A recovery code was used to sign in', body: `${left} recovery code${left === 1 ? '' : 's'} left. If this was not you, change your password now.`, url: '/account', tag: `recovery-${user._id}-${Date.now()}`, mail: { subject: 'ShopMaster Pro: a recovery code was used to sign in', text: `One of your two-step recovery codes was just used to sign in from ${sessions.describe(req.headers['user-agent'])} (${req.ip}). ${left} left. If this was not you, change your password at /account - that signs every device out.` } }).catch(() => {}));
    }
    return signedIn(user, req, res, 'Login successful');
  } catch (error) {
    return sendError(res, error);
  }
};

/** Start enrolment: a new secret, sealed and parked in pendingEnc; the QR material goes back once. */
exports.totpSetup = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (user.totp?.enabled) return res.status(409).json({ message: 'Two-step sign-in is already on. Turn it off first to set up a new phone.', code: 'totp_on' });
    const secret = totpUtil.generateSecret();
    await User.updateOne({ _id: user._id }, { $set: { 'totp.pendingEnc': totpUtil.sealSecret(secret) } });
    return res.json({ secret, otpauth: totpUtil.otpauthUri({ secret, account: user.email }), issuer: 'ShopMaster Pro' });
  } catch (error) {
    return sendError(res, error);
  }
};

/** Prove the phone has the secret: the first correct code turns the step on and issues recovery codes. */
exports.totpVerify = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('+totp.pendingEnc');
    if (user.totp?.enabled) return res.status(409).json({ message: 'Two-step sign-in is already on.', code: 'totp_on' });
    const secret = totpUtil.openSecret(user.totp?.pendingEnc);
    if (!secret) return res.status(400).json({ message: 'Start the setup first.', code: 'totp_no_setup' });
    const out = {};
    if (!totpUtil.verifyTotp(secret, req.body?.code, { out })) {
      return res.status(400).json({ message: "That code is not right. Check the phone's clock is set automatically, then try the current code.", code: 'totp_failed' });
    }
    const recoveryCodes = newRecoveryCodes();
    await User.updateOne({ _id: user._id }, {
      $set: { 'totp.enabled': true, 'totp.secretEnc': totpUtil.sealSecret(secret), 'totp.pendingEnc': '', 'totp.lastCounter': out.counter, 'totp.recovery': recoveryCodes.map(hashRecovery), 'totp.enabledAt': new Date() },
    });
    sessions.record('totp_enabled', user._id, req);
    setImmediate(() => require('../utils/notify').notify({ userId: user._id, role: user.role, category: 'account', title: 'Two-step sign-in is on', body: 'Every sign-in now asks for the code from your authenticator app.', url: '/account', tag: `totp-on-${user._id}`, mail: { subject: 'ShopMaster Pro: two-step sign-in is on', text: 'Two-step sign-in was just turned on for your account. Every sign-in now asks for the code from your authenticator app. Keep the recovery codes somewhere safe - they are the way back in if the phone is lost. If this was not you, change your password at /account.' } }).catch(() => {}));
    return res.json({ message: 'Two-step sign-in is on.', recoveryCodes });
  } catch (error) {
    return sendError(res, error);
  }
};

/** Turn the step off with a current code (behind step-up). Admins cannot: theirs is mandatory. */
exports.totpDisable = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('+totp.secretEnc +totp.recovery');
    if (!user.totp?.enabled) return res.status(400).json({ message: 'Two-step sign-in is not on.', code: 'totp_off' });
    if (user.role === 'admin') return res.status(403).json({ message: 'Admin accounts keep two-step sign-in on. Moving to a new phone: sign in with a recovery code, then ask for new recovery codes.', code: 'totp_required_role' });
    const given = String(req.body?.code || '').replace(/\s+/g, '');
    const secret = totpUtil.openSecret(user.totp.secretEnc);
    const ok = /^\d{6}$/.test(given) ? Boolean(secret && totpUtil.verifyTotp(secret, given)) : (user.totp.recovery || []).includes(hashRecovery(given));
    if (!ok) return res.status(400).json({ message: 'That code is not right.', code: 'totp_failed' });
    await User.updateOne({ _id: user._id }, { $set: { 'totp.enabled': false, 'totp.secretEnc': '', 'totp.pendingEnc': '', 'totp.lastCounter': 0, 'totp.recovery': [], 'totp.enabledAt': null } });
    sessions.record('totp_disabled', user._id, req);
    setImmediate(() => require('../utils/notify').notify({ userId: user._id, role: user.role, category: 'account', title: 'Two-step sign-in is off', body: 'Sign-ins no longer ask for an authenticator code. If this was not you, change your password now.', url: '/account', tag: `totp-off-${user._id}-${Date.now()}`, mail: { subject: 'ShopMaster Pro: two-step sign-in is off', text: 'Two-step sign-in was just turned off for your account. If this was not you, change your password at /account - that signs every device out.' } }).catch(() => {}));
    return res.json({ message: 'Two-step sign-in is off.' });
  } catch (error) {
    return sendError(res, error);
  }
};

/** Fresh recovery codes (behind step-up); the old ones stop working. */
exports.totpRecoveryCodes = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user.totp?.enabled) return res.status(400).json({ message: 'Two-step sign-in is not on.', code: 'totp_off' });
    const recoveryCodes = newRecoveryCodes();
    await User.updateOne({ _id: user._id }, { $set: { 'totp.recovery': recoveryCodes.map(hashRecovery) } });
    sessions.record('totp_recovery_reset', user._id, req);
    return res.json({ message: 'New recovery codes. The old ones no longer work.', recoveryCodes });
  } catch (error) {
    return sendError(res, error);
  }
};
