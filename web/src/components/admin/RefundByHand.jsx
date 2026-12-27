'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { money } from '@/lib/money';

/**
 * Recording a refund that was sent from a bank app (27 Dec 2026).
 *
 * Shopify's "mark as paid" for a manual payment is the shape: the money moves
 * outside, and what is kept here is the proof. It asks for the reference and
 * not "are you sure", because the customer is told the money has been sent.
 *
 * What was typed lives with the page, not in here: the password step closes
 * this dialog, and a wrong password must not cost a 12-digit reference.
 *
 * @param refund { orderId, name, amount, reference, error } or null
 */
export default function RefundByHand({ open, refund, onChange, onClose, onSave }) {
  const reference = (refund?.reference || '').trim();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            onSave(reference);
          }}
        >
          <DialogHeader>
            <DialogTitle>Record the {money(refund?.amount)} refund</DialogTitle>
            <DialogDescription>
              Send the money first. {refund?.name || 'The customer'} is told it has been sent as soon as you save this.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="refund-reference">Bank or UPI reference (UTR)</Label>
            <Input
              id="refund-reference"
              autoComplete="off"
              autoFocus
              required
              minLength={4}
              maxLength={60}
              value={refund?.reference || ''}
              onChange={(e) => onChange(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">Your bank app shows it on the payment. It is the only proof that this was sent.</p>
          </div>
          {refund?.error && <p role="alert" className="text-sm text-destructive">{refund.error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Never mind</Button>
            <Button type="submit" disabled={reference.length < 4}>I have sent {money(refund?.amount)}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
