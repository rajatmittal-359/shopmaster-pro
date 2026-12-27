import { Suspense } from "react";
import AdminOrders from "@/components/admin/Orders";
import PageHeader from "@/components/panel/PageHeader";

export const metadata = { title: "Orders and disputes" };

/** The list reads ?find= from the address, so it must sit under Suspense. */
export default function AdminOrdersPage() {
  return (
    <>
      <PageHeader
        title="Orders"
        lead="Every order on the platform; disputes and failed bookings first."
      />
      <Suspense fallback={null}>
        <AdminOrders />
      </Suspense>
    </>
  );
}
