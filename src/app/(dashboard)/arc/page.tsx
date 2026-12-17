import { notFound } from "next/navigation";
import { ArcChat } from "@/components/arc/ArcChat";
import { arcConfig } from "@/lib/server/arc/config";

export const metadata = { title: "Arc · OutreachOS" };
export const dynamic = "force-dynamic";

export default function ArcPage() {
  if (!arcConfig.enabled()) notFound();
  return <ArcChat />;
}
