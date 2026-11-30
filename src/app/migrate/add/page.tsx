import type { Metadata, Viewport } from "next";
import { AddApp } from "@/components/migrate/AddApp";

export const metadata: Metadata = {
  title: "メールアドレスをつなぐ | アカウント引っ越し",
  robots: { index: false },
  referrer: "no-referrer",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function Page() {
  return <AddApp />;
}
