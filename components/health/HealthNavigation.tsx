import Link from "next/link";

const sections = [
  { path: "/health/vaccines", label: "疫苗接种" },
  { path: "/health/medical", label: "化验与体检" },
  { path: "/health/medication", label: "用药记录" },
] as const;

interface HealthNavigationProps {
  current: (typeof sections)[number]["path"];
}

export function HealthNavigation({ current }: HealthNavigationProps) {
  return (
    <nav aria-label="健康记录" className="grid grid-cols-3 gap-1 rounded-2xl bg-primary-light/60 p-1">
      {sections.map(({ path, label }) => (
        <Link
          key={path}
          href={path}
          aria-current={path === current ? "page" : undefined}
          className={`flex min-h-11 items-center justify-center rounded-xl px-1 text-center text-sm font-semibold transition-colors ${
            path === current ? "bg-card text-primary shadow-soft" : "text-text-secondary hover:text-primary"
          }`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
