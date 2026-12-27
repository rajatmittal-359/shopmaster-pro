import { redirect } from 'next/navigation';

// Mails and bells about a shop link here; shops are run from the one list.
export default function OneSeller() {
  redirect('/admin/sellers');
}
