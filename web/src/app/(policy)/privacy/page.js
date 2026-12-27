import PolicyHeading from '@/components/policy/PolicyHeading';
import Section from '@/components/policy/Section';
import { businessFrom } from '@/config/policy';
import { getSettings } from '@/lib/api';

/**
 * Written from what the application ACTUALLY does.
 *
 * Every processor named below is one the code really calls - Razorpay for
 * payment, Shiprocket for delivery, Brevo for email, Cloudinary for images,
 * MongoDB Atlas for storage. A privacy policy listing services a shop does not
 * use, or omitting ones it does, is worse than none: it is a statement of fact
 * that happens to be false.
 *
 * THE AI COMPANIES (27 Dec 2026)
 *   They were missing, and a question to the assistant carries the asker's name,
 *   email and recent orders with it. Read out of backend/utils/ai: assistant
 *   (contextFor) and gemini for questions, transcribe and sarvam for voice,
 *   productVectors for a search with few matches, moderate for reviews and
 *   disputes, decisionAgent for the dispute summary, imageGen and boardRead for
 *   a seller's pictures. Adding a provider or sending one more fact there means
 *   changing the section below on the same day.
 */
export const metadata = {
  title: 'Privacy policy',
  description:
    'What ShopMaster Pro collects, why, who it is shared with, and your rights.',
  alternates: { canonical: '/privacy' },
};

export default async function PrivacyPage() {
  // Live identity from Settings (admin), the code's default underneath.
  const BUSINESS = businessFrom(await getSettings());
  return (
    <>
      <PolicyHeading title="Privacy policy" updated="27 December 2026" />

      <p>
        We collect the least we can, and share it only with the companies that
        do the work described on this page. We do not sell your data to anyone.
      </p>

      <Section title="What we collect">
        <ul className="list-disc space-y-1 pl-5">
          <li>Your name and email address, when you create an account.</li>
          <li>
            Your delivery address and phone number, when you place an order
            &mdash; a courier cannot deliver without them.
          </li>
          <li>Your order history.</li>
          <li>Reviews and ratings you choose to write.</li>
          <li>
            What you ask our assistant, and what it answered, for 90 days.
            We do not keep voice recordings.
          </li>
        </ul>
        <p>
          We do <strong>not</strong> store your card, UPI or bank details. Those
          go straight to Razorpay and never reach our servers.
        </p>
      </Section>

      <Section title="Why we hold it">
        <p>
          To take your order, deliver it, handle returns and refunds, answer your
          questions, and keep the records a business is required to keep.
        </p>
      </Section>

      <Section title="Who we share it with">
        <p>Only where the work cannot be done otherwise:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Razorpay</strong> &mdash; to take payment and issue refunds.
          </li>
          <li>
            <strong>Shiprocket</strong> and its courier partners &mdash; your
            name, address and phone, so the parcel can be delivered.
          </li>
          <li>
            <strong>Brevo</strong> &mdash; to send order and account emails.
          </li>
          <li>
            <strong>The seller of your item</strong> &mdash; what they need to
            pack and dispatch it.
          </li>
        </ul>
        <p>
          The site runs on Amazon Web Services (AWS Lightsail) in Mumbai, data is
          stored with MongoDB Atlas, and product images are hosted by Cloudinary. We never sell your data, and we do not
          share it for anyone else&rsquo;s advertising.
        </p>
      </Section>

      <Section title="When AI is used" id="ai">
        <p>
          Some parts of the site use AI services run by other companies. We ask
          one first and go on to the next when it cannot answer, so any of the
          companies named here may receive what is described.
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>A question to the assistant</strong> &mdash; your question
            and the last few messages, with your name, your email address and
            your recent orders (items, prices, payment and delivery status,
            tracking number, any refund, return or dispute), so that it can answer about
            your order. It goes to Google (Gemini), Groq, Cloudflare or
            Pollinations. We do not add your address, phone number, card or bank
            details to it, so please do not type them in.
          </li>
          <li>
            <strong>Speaking instead of typing</strong> &mdash; the recording
            goes to Groq, Sarvam AI, Cloudflare or Google to be turned into text.
          </li>
          <li>
            <strong>A product search with few matches</strong> &mdash; the words
            you searched for go to Google to find similar products, without your
            name.
          </li>
          <li>
            <strong>Reviews and disputes</strong> &mdash; the text you write is
            checked by Groq for abuse, spam and phone numbers.
          </li>
          <li>
            <strong>Help from our staff</strong> &mdash; when we look into your
            order or a dispute, we may ask the same services in the first point
            to summarise it. They then receive the order, your name and email
            address, what you and the seller wrote, links to the photos you sent,
            and a count of your past orders and returns. A person decides, not
            the AI.
          </li>
          <li>
            <strong>If you sell here</strong> &mdash; the product photos, words
            and recordings you give to the listing tools, your questions to the
            assistant with your shop&rsquo;s orders, payouts and products, and
            the shop photo in your application go to these same companies. For
            making pictures, Hugging Face and NVIDIA are used as well.
          </li>
        </ul>
        <p>
          Requests to Google and Groq can pass through Cloudflare, which keeps a
          log of them. You do not need the assistant or the microphone to shop
          here: you can always type, or write to us from the Help page.
        </p>
      </Section>

      <Section title="Cookies" id="cookies">
        <p>
          <strong>Necessary cookies</strong> keep you signed in, remember your
          cart and your light/dark choice, and protect forms from misuse. The
          site cannot work without them, so they need no choice.
        </p>
        <p>
          <strong>Analytics</strong> (Google Analytics 4) tells us which pages
          help and where people stop. Until you accept, it counts visits
          without setting a cookie and without identifying you.
        </p>
        <p>
          <strong>Advertising</strong> (the Meta Pixel) lets us show products you
          looked at here to you again on Facebook or Instagram, and lets Meta
          measure whether an advertisement led to an order. It runs only after
          you choose <em>Accept all</em>, and when it does, we also send Meta a
          hashed (unreadable) form of your email and phone with an order so the
          same purchase is not counted twice. Meta&rsquo;s own use of that data
          is described in their privacy policy.
        </p>
        <p>
          You choose in the bar at the bottom of the page the first time you
          visit, and you can change your mind any time through <em>Cookie
          choices</em> in the footer. Choosing <em>Only necessary</em> changes
          nothing about how the shop works for you.
        </p>
      </Section>

      <Section title="How long we keep it">
        <p>
          Delete your account yourself under Account, or ask us to. Your name,
          email, sign-in, saved addresses, bag and wishlist go at once. Orders
          and invoices are business records and stay for one year after that,
          as the law requires; then the phone number and street on them are
          removed too.
        </p>
      </Section>

      <Section title="Your rights">
        <p>
          Ask us for a copy of what we hold about you, ask us to correct it, or
          ask us to delete it. Write to{' '}
          <a href={'mailto:' + BUSINESS.email} className="text-brand-ink hover:underline">
            {BUSINESS.email}
          </a>{' '}
          and we will reply within one working day.
        </p>
      </Section>

      <Section title="Children">
        <p>
          This shop is not intended for children under 18, and we do not knowingly
          collect their information.
        </p>
      </Section>

      <Section title="Grievance officer">
        <p>
          {BUSINESS.grievance
            ? <>Questions or complaints about your data go to {BUSINESS.grievance.name}, {BUSINESS.grievance.designation}: <a href={`mailto:${BUSINESS.grievance.email}`} className="text-brand-ink hover:underline">{BUSINESS.grievance.email}</a>.</>
            : <>Questions or complaints about your data go to <a href={`mailto:${BUSINESS.email}`} className="text-brand-ink hover:underline">{BUSINESS.email}</a>.</>}{' '}
          Acknowledged within 48 hours, answered within one month. You may also raise it with the Data Protection Board of India under the Digital Personal Data Protection Act, 2023.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          {BUSINESS.legalName}, {BUSINESS.addressLines.join(', ')}. Phone{' '}
          {BUSINESS.phone}.
        </p>
      </Section>
    </>
  );
}
