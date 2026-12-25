"use client"

import type { ReactNode } from "react"
import { usePathname } from "next/navigation"

/** On the results route, the labeled page form is the only search entry. */
export function AdminSearchShortcut({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  return pathname?.replace(/\/+$/, "") === "/super-admin/search" ? null : children
}
