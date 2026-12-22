import React from 'react';
import Link from 'next/link';

interface QuickActionCardProps {
  icon: React.ReactNode;
  label: string;
  color: string;
  href?: string;
  onClick?: () => void;
}

const QuickActionCardImpl: React.FC<QuickActionCardProps> = ({
  icon,
  label,
  color,
  href,
  onClick,
}) => {
  const className = "card-hover-lift flex flex-col items-center justify-center gap-2 w-full rounded-[20px] min-h-[88px] py-4 px-3 shadow-card bg-card cursor-pointer transition-all duration-200 hover:-translate-y-1.5 active:scale-[0.94] group";
  const content = (
    <>
      <div
        className="flex items-center justify-center w-12 h-12 rounded-full text-white shadow-xs transition-transform duration-200 group-hover:scale-110 group-active:scale-95"
        style={{ backgroundColor: color }}
      >
        {icon}
      </div>
      <span className="text-sm font-medium text-text-primary">{label}</span>
    </>
  );
  return href
    ? <Link href={href} className={className}>{content}</Link>
    : <button type="button" onClick={onClick} className={className}>{content}</button>;
};

export const QuickActionCard = React.memo(QuickActionCardImpl);
