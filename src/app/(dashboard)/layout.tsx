import { TopBar } from "@/components/TopBar";
import { Toaster } from "@/components/ui";
import { arcConfig } from "@/lib/server/arc/config";

/** Private dashboard (behind the password): telemetry bar, views and toasts. */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <TopBar arcEnabled={arcConfig.enabled()} />
      <main className="lg:pl-52">{children}</main>
      <Toaster />
    </>
  );
}
