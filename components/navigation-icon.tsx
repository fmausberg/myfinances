import type { ReactNode } from "react";
import type { NavigationIconName } from "@/lib/navigation/model";

const paths: Record<NavigationIconName | "coins" | "panel" | "logout" | "history", ReactNode> = {
  history: <><path d="M3 12a9 9 0 1 0 2.64-6.36L3 8.3" /><path d="M3 3v5.3h5.3" /><path d="M12 7v5l3.5 2" /></>,
  transactions: <><path d="M7 4 3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7" /></>,
  wallet: <><path d="M4 7a2 2 0 0 1 2-2h12v4" /><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M16 13.5h2" /></>,
  accounts: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9h3M7 13h3M7 17h3M13 9h4M13 13h4M13 17h4" /></>,
  users: <><circle cx="9" cy="7" r="3" /><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 4v3" /></>,
  upload: <><path d="M12 15V3M7 8l5-5 5 5" /><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" /></>,
  template: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 7h6M9 11h6M9 15h3" /></>,
  chart: <><path d="M4 20V4M4 20h16" /><path d="M8 16v-4M12 16V8M16 16v-6" /></>,
  scale: <><path d="M12 3v18M7 21h10M5 7h14" /><path d="M5 7l-3 7a3 3 0 0 0 6 0zM19 7l-3 7a3 3 0 0 0 6 0z" /></>,
  journal: <><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" /><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6" /></>,
  folder: <><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M3 10h18" /></>,
  coins: <><ellipse cx="9" cy="7" rx="6" ry="3" /><path d="M3 7v5c0 1.7 2.7 3 6 3s6-1.3 6-3V7" /><path d="M9 18c-3.3 0-6-1.3-6-3M21 12c0 1.7-2.7 3-6 3" /><path d="M15 15v4c0 1.7 2.7 3 6 3" /><path d="M21 12v7" /></>,
  panel: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></>,
  logout: <><path d="M9 4H4v16h5M9 12h12M17 8l4 4-4 4" /></>,
};

export function NavigationIcon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">{paths[name]}</svg>;
}
