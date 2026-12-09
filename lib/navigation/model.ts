export type NavigationIconName = "transactions" | "wallet" | "accounts" | "users" | "upload" | "template" | "chart" | "scale" | "folder" | "journal";
export type NavigationItem = { label: string; href: string; icon: NavigationIconName };
export type NavigationGroup = { id: string; label: string; items: NavigationItem[] };
export type NavigationData = {
  user: { name: string; email: string };
  groups: NavigationGroup[];
};

export function buildNavigation(user: { name: string; email: string; role: "USER" | "ADMIN" }): NavigationData {
  const groups: NavigationGroup[] = [{
    id: "finances", label: "Finanzen",
    items: [
      { label: "Transaktionen", href: "/transactions", icon: "transactions" },
      { label: "Buchungssätze", href: "/journal", icon: "journal" },
      { label: "Erfolgsrechnung", href: "/income-statement", icon: "chart" },
      { label: "Vermögensaufstellung", href: "/balance-sheet", icon: "scale" },
      { label: "Buckets", href: "/buckets", icon: "wallet" },
      { label: "Buchungskonten", href: "/booking-accounts", icon: "accounts" },
      { label: "Partner", href: "/partners", icon: "users" },
      { label: "Projekte", href: "/projects", icon: "folder" },
      { label: "CSV-Import", href: "/imports", icon: "upload" },
    ],
  }];
  if (user.role === "ADMIN") groups.push({
    id: "admin", label: "Administration",
    items: [{ label: "Kontenvorlagen", href: "/admin/booking-account-templates", icon: "template" }],
  });
  return { user: { name: user.name, email: user.email }, groups };
}

export function isNavigationItemActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}
