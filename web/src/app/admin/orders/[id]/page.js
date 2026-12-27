import { redirect } from 'next/navigation';

// Every mail and bell about an order links here. The list is where an order is settled, so it opens there, on that one.
export default async function OneOrder({ params }) {
  const { id } = await params;
  redirect(`/admin/orders?find=${encodeURIComponent(id)}`);
}
