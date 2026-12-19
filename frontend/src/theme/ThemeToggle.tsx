import { Icon, type IconName } from '../components/Icon';
import { useTheme, type Theme } from './ThemeProvider';

type ThemeOption = { value: Theme; label: string; icon: IconName; next: Theme };

const OPTIONS: Record<Theme, ThemeOption> = {
  light: { value: 'light', label: 'Light', icon: 'sun', next: 'dark' },
  dark: { value: 'dark', label: 'Dark', icon: 'moon', next: 'system' },
  system: { value: 'system', label: 'Auto', icon: 'sun-moon', next: 'light' },
};

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const current = OPTIONS[theme] ?? OPTIONS.light;
  const next = OPTIONS[current.next];

  return (
    <button
      type="button"
      className="icon-button theme-cycle-btn"
      aria-label={`Theme: ${current.label}. Switch to ${next.label}`}
      title={`Theme: ${current.label} (click to switch)`}
      onClick={() => setTheme(next.value)}
    >
      <Icon name={current.icon} size={18} />
    </button>
  );
}

export default ThemeToggle;
