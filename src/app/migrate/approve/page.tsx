import type { Metadata, Viewport } from "next";
import { ApproveApp } from "@/components/migrate/ApproveApp";

export const metadata: Metadata = {
  title: "移し替えの承認 | アカウント引っ越し",
  robots: { index: false },
  referrer: "no-referrer",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function Page() {
  return <ApproveApp />;
}
