"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, TrendingUp, Users, Music, Menu } from "lucide-react";

const tabs = [
  { name: "Home", href: "/", icon: Home },
  { name: "Trending", href: "/trending", icon: TrendingUp },
  { name: "Artists", href: "/artists", icon: Users },
  { name: "Playlists", href: "/playlists", icon: Music },
];

export default function MobileNav() {
  const pathname = usePathname();

  return (
    <nav className="lg:hidden fixed inset-x-0 bottom-0 z-30 flex items-start justify-around border-t border-white/10 bg-black/95 backdrop-blur h-[calc(4rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)]">
      {tabs.map(({ name, href, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={`flex h-16 flex-1 flex-col items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-wide ${
              active ? "text-orange-500" : "text-zinc-400"
            }`}
          >
            <Icon size={20} />
            {name}
          </Link>
        );
      })}
      <button
        onClick={() => window.dispatchEvent(new Event("toggle-sidebar"))}
        className="flex h-16 flex-1 flex-col items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-wide text-zinc-400"
      >
        <Menu size={20} />
        Menu
      </button>
    </nav>
  );
}