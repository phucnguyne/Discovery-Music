export const avatarPresets = ['ocean', 'sunset', 'violet', 'forest'] as const;

export default function ProfileAvatar({ avatar, name, className }: { avatar?: string | null; name: string; className?: string }) {
  const upload = avatar?.startsWith('data:image/jpeg;base64,') ? avatar : undefined;
  return <span className={`profile-avatar ${className ?? ''}`} data-avatar={upload ? undefined : avatar} aria-hidden="true">
    {upload ? <img src={upload} alt="" /> : name.trim().slice(0, 1).toUpperCase()}
  </span>;
}
