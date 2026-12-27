/**
 * What a seller reads about one return: [where it stands, what to do].
 *
 * WHY IT DEPENDS ON MORE THAN THE STAGE (27 Dec 2026)
 *   "The pickup is being booked. Nothing to do yet." stood under every new
 *   return, and it was never true: a return pickup is a button, on purpose,
 *   because it spends money (backend sellerController.settleReturn). A seller
 *   who believed the line waited for a rider nobody had called. The stage
 *   alone cannot tell the three cases apart, so the two facts that can come
 *   with the row.
 */
const TO_BOOK = ['Return requested', 'Open the order and press "Book the pickup". No rider goes until you do.'];
const BOOKED = ['Return requested', 'The pickup is booked. The courier collects it from the customer.'];
const WAITING = ['Return requested', 'The admin checks this return first - you will be told when to book the pickup.'];
const COMING = ['On its way back', 'Check it when it arrives, then settle from the order.'];
const OWED = ['Received - settle it', 'Open the order and press "Send the replacement".'];
const SENT = ['Received', 'The replacement is on its way to the customer.'];
const RECEIVED = ['Received - settle it', 'Refund or send the replacement from the order page.'];

export const returnWords = (r) => {
  if (r.returnStage === 'requested') return r.returnNeedsApproval ? WAITING : r.returnBookedAt ? BOOKED : TO_BOOK;
  if (r.returnStage === 'picked') return COMING;
  if (r.returnStage === 'received') return r.replacementStage === 'due' ? OWED : r.replacementStage ? SENT : RECEIVED;
  return [r.returnStage, ''];
};

/** Every sentence above, so a test can check each one is translated. */
export const RETURN_TEXTS = [...new Set([TO_BOOK, BOOKED, WAITING, COMING, OWED, SENT, RECEIVED].flat())];
