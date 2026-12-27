    const axios = require('axios');

    const SHIPROCKET_BASE_URL = 'https://apiv2.shiprocket.in/v1/external';

    /*
     * How long a price may keep a customer waiting (27 Dec 2026).
     *
     * axios waits for ever by default, and both calls below run inside checkout,
     * with the transaction open. Shiprocket refusing was always safe - utils/shipping
     * catches the error and charges the weight band, "never block a checkout
     * because the courier API is down" - but Shiprocket SILENT is not an error
     * until somebody says so. This says so.
     *
     * Eight seconds, the same as Borzo's quote beside it (utils/borzo), and not
     * the 15-20 of the booking calls: a booking is one call by a seller who can
     * wait, while one checkout asks for a price more than once, and all of it has
     * to end well before the browser and the transaction give up at 60.
     */
    const QUOTE_TIMEOUT_MS = 8000;

    let cachedToken = null;
    let tokenExpiresAt = 0;

    async function getShiprocketToken() {
    const now = Date.now();

    if (cachedToken && now < tokenExpiresAt) {
        return cachedToken;
    }

    const email = process.env.SHIPROCKET_API_EMAIL;
    const password = process.env.SHIPROCKET_API_PASSWORD;

    if (!email || !password) {
        throw new Error('Shiprocket API credentials not configured');
    }

    const res = await axios.post(
        `${SHIPROCKET_BASE_URL}/auth/login`,
        { email, password },
        { timeout: QUOTE_TIMEOUT_MS }
    );

    const token = res.data.token;
    // 10 din valid, hum 9 din ka buffer le rahe
    tokenExpiresAt = now + 9 * 24 * 60 * 60 * 1000;
    cachedToken = token;

    return token;
    }

    /**
     * The courier's rate card for one parcel. `opts.pickupPincode` is the
     * seller's own pickup (utils/shipping quotes per seller since 21 Sep
     * 2026); without it the house shop's env pincode is the origin.
     */
    async function getShippingRate(deliveryPincode, weightKg, isCod, opts = {}) {
    try {
        const token = await getShiprocketToken();
        const pickupPincode = opts.pickupPincode || process.env.SHIPROCKET_PICKUP_PINCODE;
        if (!pickupPincode)
        throw new Error('Shiprocket pickup pincode not configured');

        const res = await axios.get(
        `${SHIPROCKET_BASE_URL}/courier/serviceability`,
        {
            params: {
            pickup_postcode: pickupPincode,
            delivery_postcode: deliveryPincode,
            weight: weightKg,
            cod: isCod ? 1 : 0,
            },
            headers: { Authorization: `Bearer ${token}` },
            timeout: QUOTE_TIMEOUT_MS,
        }
        );

        return res.data;
    } catch (err) {
        console.error(
        'SHIPROCKET SERVICE ERROR:',
        err.response?.status,
        err.response?.data || err.message
        );
        throw err;
    }
    }
    // backend/utils/shiprocketService.js

    function pickBestCourier(data) {
    const companies = data?.data?.available_courier_companies || [];

    if (!companies.length) return null;

    // Simple: sabse kam rate wala courier
    let best = companies[0];

    for (const c of companies) {
        if (typeof c.rate === 'number' && c.rate < best.rate) {
        best = c;
        }
    }

    return best;
    }

    module.exports = {
    getShippingRate,
    pickBestCourier,
    };


