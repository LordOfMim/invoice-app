import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { StyleguideContent } from "./StyleguideContent";

export const metadata: Metadata = {
  title: "Musterseite – Helferlein",
  robots: { index: false, follow: false },
};

/**
 * Development-only pattern page: every building block of the app in its states, with normal and worst-case data
 * (`?daten=extrem`). Not linked from the navigation; production builds (the packaged app) answer 404.
 */
export default function StyleguidePage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    // The data switch reads the address, which is only known in the browser.
    <Suspense fallback={null}>
      <StyleguideContent />
    </Suspense>
  );
}
