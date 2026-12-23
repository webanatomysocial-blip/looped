import '../../css/UI/Avatar.css';

const TONES = [['#000', '#ffdd00'], ['#ffdd00', '#000'], ['#333', '#fff'], ['#ccc', '#000'], ['#5a5a5a', '#fff']];
export const tone = (name = '') => { const [background, color] = TONES[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % TONES.length]; return { background, color }; };

interface AvatarProps {
  name: string;
  color?: string;
  size?: 'sm' | 'md' | 'lg';
  title?: string;
  avatarUrl?: string | null;
}

export default function Avatar({ name, size = 'md', title, avatarUrl }: AvatarProps) {
  const initials = name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);
  return (
    <div
      className={`avatar avatar--${size}`}
      style={avatarUrl ? undefined : tone(name)}
      title={title ?? name}
    >
      {avatarUrl
        ? <img src={avatarUrl} alt={name} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} />
        : initials}
    </div>
  );
}

/** Inline mini avatar — drops into any flex row, replaces raw span/div circles */
export function MiniAvatar({ name, avatarUrl, size = 22, fontSize = 9, style = {} }: {
  name: string;
  color?: string;
  avatarUrl?: string | null;
  size?: number;
  fontSize?: number;
  style?: React.CSSProperties;
}) {
  const initials = name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);
  return (
    <span style={{
      width: size, height: size, borderRadius: '50%',
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      fontSize, fontWeight: 700, ...(avatarUrl ? {} : tone(name)), flexShrink: 0, overflow: 'hidden',
      ...style,
    }} title={name}>
      {avatarUrl
        ? <img src={avatarUrl} alt={name} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} />
        : initials}
    </span>
  );
}
