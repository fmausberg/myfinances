"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useRef, useState, type ReactNode } from "react";
import { HistoryMenu } from "./history-menu";
import { isNavigationItemActive, type NavigationData } from "@/lib/navigation/model";
import { NavigationIcon } from "./navigation-icon";
import { SignOutButton } from "./sign-out-button";

function NavigationLinks({ data, pathname, onNavigate }: { data: NavigationData; pathname: string; onNavigate?: () => void }) {
  return (
    <nav aria-label="Hauptnavigation" className="flex-1 space-y-7 overflow-y-auto px-3 py-5">
      {data.groups.map((group) => (
        <section key={group.id} aria-label={group.label}>
          <h2 className="mb-2 break-words px-2 text-xs font-medium text-slate-500">{group.label}</h2>
          <ul className="space-y-1">
            {group.items.map((item) => {
              const active = isNavigationItemActive(pathname, item.href);
              return <li key={item.href}>
                <Link href={item.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${active
                    ? "bg-emerald-100 font-medium text-emerald-800"
                    : "text-slate-700 hover:bg-slate-100"}`}>
                  <NavigationIcon name={item.icon} />{item.label}
                </Link>
              </li>;
            })}
          </ul>
        </section>
      ))}
    </nav>
  );
}

function UserFooter({ data, onNavigate }: { data: NavigationData; onNavigate?: () => void }) {
  const name = data.user.name || data.user.email;
  return <div className="flex items-center gap-2 border-t border-slate-200 p-3">
    <Link href="/" onClick={onNavigate} aria-label={`Mein Konto: ${name}`} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1.5 hover:bg-emerald-100/60 focus-visible:outline-emerald-700">
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-sm font-medium text-white">{Array.from(name.trim())[0]?.toUpperCase() || "U"}</span>
      <span className="min-w-0"><span className="block truncate text-sm font-medium">{name}</span><span className="block truncate text-xs text-slate-500">{data.user.email}</span></span>
    </Link>
    <SignOutButton />
  </div>;
}

export function NavigationShell({ data, children }: { data: NavigationData; children?: ReactNode }) {
  const pathname = usePathname();
  const [expanded, setExpanded] = useState(true);
  const mobileMenu = useRef<HTMLDetailsElement>(null);
  const closeMobileMenu = () => { if (mobileMenu.current) mobileMenu.current.open = false; };
  const current = data.groups.flatMap((group) => group.items.map((item) => ({ ...item, group: group.label })))
    .find((item) => isNavigationItemActive(pathname, item.href));
  const title = pathname === "/" ? "Mein Konto" : current?.label || "My Finances";

  if (["/login", "/register"].includes(pathname)) return <>{children}</>;

  return (
    <div className="flex min-h-dvh flex-1 font-sans">
      <a href="#page-content" className="sr-only z-50 rounded bg-emerald-700 p-3 text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Zum Inhalt springen</a>
      <aside id="desktop-navigation" aria-label="Seitenleiste" className={`print:!hidden sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-slate-200 bg-emerald-50 text-slate-900 ${expanded ? "md:flex" : "md:hidden"}`}>
        <Link href="/" className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 px-5 font-semibold">
          <span className="rounded-lg bg-emerald-700 p-2 text-white"><NavigationIcon name="coins" /></span>My Finances
        </Link>
        <NavigationLinks data={data} pathname={pathname} />
        <UserFooter data={data} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b print:hidden border-slate-200 bg-white text-slate-900">
          <div className="hidden h-14 items-center gap-4 px-5 md:flex">
            <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} aria-controls="desktop-navigation" aria-label={expanded ? "Navigation einklappen" : "Navigation ausklappen"} className="rounded-md p-2 hover:bg-slate-100 focus-visible:outline-emerald-700"><NavigationIcon name="panel" /></button>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-3 text-sm">
              {current && <><span className="truncate text-slate-500">{current.group}</span><span aria-hidden="true" className="text-slate-300">/</span></>}
              <span aria-current="page" className="shrink-0 font-medium">{title}</span>
            </nav>
            <Suspense><HistoryMenu data={data} /></Suspense>
          </div>
          <details ref={mobileMenu} className="group md:hidden" onKeyDown={(event) => { if (event.key === "Escape") { closeMobileMenu(); mobileMenu.current?.querySelector("summary")?.focus(); } }}>
            <summary className="flex h-14 cursor-pointer list-none items-center gap-3 px-5 text-sm font-medium [&::-webkit-details-marker]:hidden"><NavigationIcon name="panel" /><span>Menü</span><span className="ml-auto truncate text-slate-500">{title}</span></summary>
            <div className="flex max-h-[calc(100dvh-3.5rem)] flex-col overflow-y-auto border-t border-slate-200 bg-emerald-50">
              <NavigationLinks data={data} pathname={pathname} onNavigate={closeMobileMenu} />
              <UserFooter data={data} onNavigate={closeMobileMenu} />
            </div>
          </details>
        </header>
        <div id="page-content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">{children}</div>
      </div>
    </div>
  );
}
