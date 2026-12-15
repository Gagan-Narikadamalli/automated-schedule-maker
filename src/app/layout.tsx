import { LiveGuide } from "@/components/LiveGuide";
import type { Metadata } from "next";
import type { ReactNode } from "react";

import { SchedulerInteractionPolish } from "@/components/SchedulerInteractionPolish";

import "./globals.css";
import "./management.css";
import "./navigation.css";
import "./scheduler-enhancements.css";
import "./responsive-management.css";
import "./ui-polish.css";

export const metadata: Metadata = {
  title: "SOS Automated Schedule Maker",
  description:
    "Success On The Spectrum multi-location staff and client scheduling application.",
};

type RootLayoutProps = {
  children: ReactNode;
};

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html lang="en">
      <body>
        {children}
        <SchedulerInteractionPolish />
        <LiveGuide />
      </body>
    </html>
  );
}
