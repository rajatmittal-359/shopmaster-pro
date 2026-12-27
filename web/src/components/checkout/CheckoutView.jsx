'use client';

import { useEffect, useRef, useState } from 'react';
import { beginCheckout, purchase } from '@/lib/analytics';
import Link from 'next/link';
import { POLICY } from '@/config/policy';
import { useRouter } from 'next/navigation';
import { authedFetch } from '@/lib/client';
import { apiBase } from '@/lib/api';
import { useSession } from '@/lib/session';
import AddressPicker from '@/components/checkout/AddressPicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Paying.
 *
 * THE ONE RULE THIS PAGE IS BUILT AROUND
 *   Every number shown here comes from `/customer/checkout-preview`, which
 *   prices the delivery through the SAME helper the real checkout uses. Nothing
 *   on this page adds up a total of its own. A screen total that differs from
 *   the charged one - even by the shipping - is the drip-pricing complaint the
 *   CCPA fined FirstCry Rs 2 lakh over, and it is the easiest way in the world
 *   to write by accident.
 *
 * WHY THE PREVIEW RE-RUNS ON EVERY CHANGE
 *   Shipping depends on the address, on cash-on-delivery, and on which delivery
 *   option was picked. Changing any of the three and leaving the old total on
 *   screen would be showing a price for a different order.
 */
export default function CheckoutView() {
  const router = useRouter();
  const { signedIn } = useSession();

  const [addresses, setAddresses] = useState([]);
  const [addressId, setAddressId] = useState(null);
  const [payment, setPayment] = useState('online');
  // Admin switches (Settings → Switches). The API enforces them; this only hides the option.
  const [switches, setSwitches] = useState({ codEnabled: true });
  // Fair Returns: an account on prepaid-only is told here, with the reason,
  // rather than by a refusal after pressing Place order.
  const [risk, setRisk] = useState(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiBase}/public/settings`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.shop) setSwitches({ codEnabled: d.shop.codEnabled !== false });
      })
      .catch(() => {});
    authedFetch('/auth/me')
      .then((me) => !cancelled && setRisk(me?.user?.risk || null))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const [deliveryOption, setDeliveryOption] = useState(undefined);
  const [totals, setTotals] = useState(null);
  const [coupon, setCoupon] = useState(null);
  // Goes up when the API says the price moved: ask for the total again.
  const [repriced, setRepriced] = useState(0);
  const begunRef = useRef(false);
  const [code, setCode] = useState('');
  const [state, setState] = useState({ status: 'loading' });

  /** Addresses first: without one there is nothing to price. */
  useEffect(() => {
    if (!signedIn) return undefined;
    let cancelled = false;

    (async () => {
      try {
        const data = await authedFetch('/customer/addresses');
        if (cancelled) return;
        const list = data.addresses || data || [];
        setAddresses(list);
        // The one marked default, else the first. Somebody with one address
        // should never have to choose it.
        const preferred = list.find((a) => a.isDefault) || list[0];
        setAddressId(preferred?._id || null);
        setState({ status: 'idle' });
      } catch (err) {
        if (!cancelled) setState({ status: 'error', message: err.message });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [signedIn]);

  /*
   * Re-prices whenever the address, the payment method or the delivery option
   * changes - shipping depends on all three, and leaving an old total on screen
   * is showing the price of a different order.
   *
   * Written inline with a `cancelled` flag rather than as a called function:
   * a reply can arrive after the shopper has changed the address again, and
   * the older, slower answer must not overwrite the newer one.
   */
  useEffect(() => {
    if (!addressId) return undefined;
    let cancelled = false;

    (async () => {
      try {
        const data = await authedFetch('/customer/checkout-preview', {
          method: 'POST',
          body: {
            shippingAddressId: addressId,
            paymentMethod: payment === 'cod' ? 'cod' : 'online',
            deliveryOption,
          },
        });
        if (cancelled) return;
        setTotals(data);
        if (!begunRef.current) {
          begunRef.current = true;
          beginCheckout(data.items || [], data.grandTotal);
        }
        // The server decides which option is in force. Echoing it back keeps
        // the radio in step with what was actually priced.
        if (data.deliveryOption && data.deliveryOption !== deliveryOption) {
          setDeliveryOption(data.deliveryOption);
        }
      } catch (err) {
        if (!cancelled) setState({ status: 'error', message: err.message });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [addressId, payment, deliveryOption, repriced]);

  const checkCoupon = async (code) => {
    try {
      const data = await authedFetch('/customer/coupons/preview', {
        method: 'POST',
        body: { code },
      });
      // The endpoint answers 200 with success:false for a code that is real but
      // does not apply - "spend Rs 500 more", say. That message is the useful
      // part, so it is shown rather than swallowed.
      setCoupon(data.success ? data : { failed: true, message: data.message });
    } catch (err) {
      setCoupon({ failed: true, message: err.message });
    }
  };

  const applyCoupon = (e) => {
    e.preventDefault();
    return checkCoupon(code);
  };

  /*
   * The API refuses an order that would cost more than the page said, and
   * places nothing. The message stays; the total under it becomes today's, so
   * the next press is a yes to the right number.
   */
  const failed = (err) => {
    setState({ status: 'error', message: err.message });
    if (!err.totalChanged) return;
    setRepriced((n) => n + 1);
    if (coupon?.code) checkCoupon(coupon.code);
  };

  const placeOrder = async () => {
    setState({ status: 'placing' });
    const body = {
      shippingAddressId: addressId,
      deliveryOption,
      couponCode: coupon?.code || undefined,
      shownTotal: payable ?? undefined,
    };

    try {
      if (payment === 'cod') {
        const data = await authedFetch('/customer/checkout-cod', { method: 'POST', body });
        if (!data.order?._id) throw new Error(data.message || 'Order could not be placed');
        purchase({ orderId: data.order.orderNumber || data.order._id, eventId: data.order._id, value: payable, shipping: totals?.shippingCharges, coupon: coupon?.code, items: totals?.items });
        router.push(`/orders?placed=${data.order._id}`);
        return;
      }

      const started = await authedFetch('/customer/checkout-online', { method: 'POST', body });

      if (!window.Razorpay) {
        // The order EXISTS at this point, unpaid. Saying so is honest;
        // pretending nothing happened would have somebody order twice.
        throw new Error(
          'The payment window could not load. Your order is saved and unpaid - refresh and open it from My orders.'
        );
      }

      const rzp = new window.Razorpay({
        key: started.keyId,
        amount: started.amount,
        currency: started.currency,
        name: 'ShopMaster Pro',
        order_id: started.orderId,
        handler: async (response) => {
          try {
            await authedFetch('/customer/verify-payment', {
              method: 'POST',
              body: {
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
                dbOrderId: started.dbOrderId,
              },
            });
            purchase({ orderId: started.dbOrderId, eventId: started.dbOrderId, value: payable, shipping: totals?.shippingCharges, coupon: coupon?.code, items: totals?.items });
            router.push(`/orders?placed=${started.dbOrderId}`);
          } catch (err) {
            setState({
              status: 'error',
              message: `${err.message} If money left your account, do not pay again - contact us with your order number.`,
            });
          }
        },
        modal: {
          ondismiss: () =>
            setState({
              status: 'error',
              message: 'Payment cancelled. Nothing was charged - you can try again.',
            }),
        },
        theme: { color: '#5B4BE8' },
      });

      rzp.on('payment.failed', (response) =>
        setState({ status: 'error', message: response.error?.description || 'Payment failed' })
      );

      rzp.open();
    } catch (err) {
      failed(err);
    }
  };

  if (!signedIn) {
    return (
      <p className="text-muted-foreground">
        <Link href="/login?next=%2Fcheckout" className="text-brand-ink underline">
          Sign in
        </Link>{' '}
        to place your order.
      </p>
    );
  }

  if (state.status === 'loading') return <p className="text-muted-foreground">Loading…</p>;

  const discount = coupon && !coupon.failed ? Number(coupon.discount) || 0 : 0;
  const payable = totals ? Math.max(0, totals.grandTotal - discount) : null;

  return (
    <div className="grid gap-6 md:grid-cols-[1fr_20rem]">
      <div className="space-y-6">
        <AddressPicker
          addresses={addresses}
          selectedId={addressId}
          onSelect={setAddressId}
          onAdded={(address) => {
            setAddresses((list) => [...list, address]);
            setAddressId(address._id);
          }}
        />

        {/*
          Shown even when there is only ONE option, because the useful part is
          not the choice - it is the DATE. Hiding the block when a single
          courier serves the PIN code would mean the shopper sees a shipping
          charge with no idea when it arrives.
        */}
        {totals?.deliveryOptions?.length > 0 && (
          <section className="rounded-xl border border-border p-4">
            <h2 className="font-semibold">Delivery</h2>
            <ul className="mt-3 space-y-2">
              {totals.deliveryOptions.map((option) => (
                <li key={option.id}>
                  {/* `available: false` is the server saying "this exists, but
                      not yet" (same-day before Borzo goes live). It is shown so a
                      Jaipur customer knows it is coming, and cannot be picked:
                      the API would refuse it at Pay, which is the wrong moment. */}
                  <label className={`flex items-center gap-3 rounded-lg border border-border p-3 text-sm ${option.available === false ? 'cursor-not-allowed opacity-70' : 'cursor-pointer has-[:checked]:border-primary'}`}>
                    {totals.deliveryOptions.length > 1 && (
                      <input
                        type="radio"
                        name="delivery"
                        disabled={option.available === false}
                        checked={deliveryOption === option.id}
                        onChange={() => setDeliveryOption(option.id)}
                      />
                    )}
                    <span className="flex-1">
                      <strong>{option.label}</strong>
                      {/* arrivalBy is a date the courier gave; etaText is how
                          the server phrased it. Both come from the same call
                          that priced this option, so they cannot disagree with
                          the charge beside them. */}
                      {(option.arrivalBy || option.etaText) && (
                        <span className="block text-muted-foreground">
                          {option.etaText || `Arrives by ${option.arrivalBy}`}
                        </span>
                      )}
                      {option.note && <span className="block text-muted-foreground">{option.note}</span>}
                      {option.courier && (
                        <span className="block text-xs text-muted-foreground">{option.courier}</span>
                      )}
                    </span>
                    <span>
                      {option.available === false
                        ? '—'
                        : Number(option.price) > 0
                          ? `₹${Number(option.price).toLocaleString('en-IN')}`
                          : 'Free'}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="rounded-xl border border-border p-4">
          <h2 className="font-semibold">Payment</h2>
          <div className="mt-3 space-y-2 text-sm">
            {[
              ['online', 'Pay now', 'Card, UPI, netbanking or wallet, through Razorpay'],
              ...(switches.codEnabled && risk?.level !== 'prepaid_only' ? [['cod', 'Cash on delivery', 'Pay the delivery agent when it arrives']] : []),
            ].map(([value, label, note]) => (
              <label
                key={value}
                className="flex cursor-pointer gap-3 rounded-lg border border-border p-3 has-[:checked]:border-primary"
              >
                <input
                  type="radio"
                  name="payment"
                  checked={payment === value}
                  onChange={() => setPayment(value)}
                  className="mt-1"
                />
                <span>
                  <strong>{label}</strong>
                  <span className="block text-muted-foreground">{note}</span>
                </span>
              </label>
            ))}
                      {risk?.level === 'prepaid_only' && (
              <p className="rounded-lg bg-amber-500/10 p-3 text-xs">
                Cash on delivery is not available on this account{risk.reason ? ` - ${risk.reason}` : ''}. Pay online; if you think this is wrong, the{' '}
                <Link href="/contact" className="text-brand-ink hover:underline">grievance officer</Link> answers within 48 hours.
              </p>
            )}
          </div>
        </section>
      </div>

      <aside className="h-fit rounded-xl border border-border p-4">
        <h2 className="font-semibold">Your total</h2>

        {totals ? (
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Items</dt>
              <dd>₹{Number(totals.itemsTotal).toLocaleString('en-IN')}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Delivery</dt>
              <dd>
                {totals.shippingCharges > 0
                  ? `₹${Number(totals.shippingCharges).toLocaleString('en-IN')}`
                  : 'Free'}
              </dd>
            </div>
            {discount > 0 && (
              <div className="flex justify-between text-brand-ink">
                <dt>Coupon {coupon.code}</dt>
                <dd>-₹{discount.toLocaleString('en-IN')}</dd>
              </div>
            )}
            <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
              <dt>To pay</dt>
              <dd>₹{Number(payable).toLocaleString('en-IN')}</dd>
            </div>
          </dl>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            Choose an address to see delivery and the total.
          </p>
        )}
        {/* Fair Returns (plan §4.39): each line's promise before the pay
            button, the way Amazon prints "Returnable until…" per item. One
            line when they all agree; the exceptions named when they do not. */}
        {totals?.items?.some((i) => i.returnMode) && (
          <p className="mt-2 text-xs text-muted-foreground">
            <Link href="/refund-policy" className="text-brand-ink hover:underline">Returns</Link>
            {': '}
            {new Set(totals.items.filter((i) => i.returnMode).map((i) => i.returnMode)).size === 1
              ? `${totals.items.find((i) => i.returnMode).returnLabel}, counted from delivery.`
              : `${POLICY.returnDays}-day refund or exchange from delivery, except ${totals.items
                  .filter((i) => i.returnMode && i.returnMode !== 'R')
                  .map((i) => `${i.name} - ${String(i.returnLabel || '').toLowerCase()}`)
                  .join('; ')}.`}
          </p>
        )}

        <form onSubmit={applyCoupon} className="mt-4 flex gap-2">
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="Coupon code"
            aria-label="Coupon code"
            className="w-full"
          />
          <Button type="submit" variant="outline" size="sm">
            Apply
          </Button>
        </form>
        {coupon && (
          <p className={`mt-2 text-sm ${coupon.failed ? 'text-destructive' : 'text-muted-foreground'}`}>
            {coupon.message}
          </p>
        )}

        <Button
          onClick={placeOrder}
          disabled={!addressId || !totals || state.status === 'placing'}
          className="mt-4 w-full" size="lg">
          {state.status === 'placing' ? 'Placing…' : payment === 'cod' ? 'Place order' : 'Pay now'}
        </Button>

        <p aria-live="polite" className="mt-2 min-h-5 text-sm">
          {state.status === 'error' && <span className="text-destructive">{state.message}</span>}
        </p>

        <p className="mt-3 text-xs text-muted-foreground">
          Prices and the coupon are checked again when you press. If the total has
          gone up, nothing is ordered and you see the new one first.
        </p>
      </aside>
    </div>
  );
}
