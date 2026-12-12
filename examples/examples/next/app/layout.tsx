import type { ReactNode } from "react";
import Link from "next/link";
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><nav><Link href="/">Home</Link>{" · "}<Link href="/catalog">Catalog</Link>{" · "}<Link href="/dashboard">Dashboard</Link></nav>{children}</body></html>;
}
