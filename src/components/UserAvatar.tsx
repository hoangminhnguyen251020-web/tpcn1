import { useEffect, useState } from 'react';
import { getInitials } from '../lib/validation';

interface UserAvatarProps {
  name?: string | null;
  avatarUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<UserAvatarProps['size']>, string> = {
  xs: 'h-7 w-7 text-xs',
  sm: 'h-8 w-8 text-xs',
  md: 'h-9 w-9 text-xs',
  lg: 'h-12 w-12 text-sm',
  xl: 'h-24 w-24 text-2xl',
};

export function UserAvatar({
  name,
  avatarUrl,
  size = 'md',
  className = '',
}: UserAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const cleanUrl = String(avatarUrl ?? '').trim();
  const showImage = Boolean(cleanUrl) && !imgFailed;
  const initials = getInitials(name);

  if (showImage) {
    return (
      <img
        src={cleanUrl}
        alt={name ? `Ảnh đại diện của ${name}` : 'Ảnh đại diện'}
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={`shrink-0 rounded-full border border-slate-200/80 bg-slate-100 object-cover ${SIZE_CLASSES[size]} ${className}`}
      />
    );
  }

  return (
    <div
      aria-label={name || 'Ảnh đại diện'}
      className={`flex shrink-0 items-center justify-center rounded-full border border-sky-200/80 bg-sky-50 font-semibold text-sky-800 select-none ${SIZE_CLASSES[size]} ${className}`}
    >
      {initials}
    </div>
  );
}
