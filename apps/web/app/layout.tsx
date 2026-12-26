import type { ReactNode } from "react";

export const metadata = {
  title: "Eventmere",
  description: "Agent-event reliability studio",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
