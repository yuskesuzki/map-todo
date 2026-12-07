import type { UserSnapshot } from '../shared/types.ts';

interface UserBadgeProps {
  user: UserSnapshot;
  size?: 'xs' | 'sm' | 'md';
  showName?: boolean;
  className?: string;
}

export function UserBadge({
  user,
  size = 'sm',
  showName = true,
  className = '',
}: UserBadgeProps) {
  const iconSizeClass =
    size === 'xs'
      ? 'h-4 w-4 text-[10px]'
      : size === 'md'
      ? 'h-6 w-6 text-xs'
      : 'h-5 w-5 text-[11px]';

  const textSizeClass =
    size === 'xs' ? 'text-[10px]' : size === 'md' ? 'text-xs' : 'text-[11px]';

  return (
    <span
      className={`inline-flex items-center gap-1.5 ${className}`}
      title={user.name}
    >
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-full border border-black/10 leading-none ${iconSizeClass}`}
        style={{ backgroundColor: `${user.color}22`, borderColor: user.color }}
      >
        {user.icon}
      </span>
      {showName && (
        <span className={`truncate font-medium text-slate-700 ${textSizeClass}`}>
          {user.name}
        </span>
      )}
    </span>
  );
}
