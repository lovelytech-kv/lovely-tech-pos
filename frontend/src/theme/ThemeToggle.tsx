import { Icon, type IconName } from '../components/Icon';
import { useTheme, type Theme } from './ThemeProvider';

type ThemeOption = { value: Theme; label: string; icon: IconName };

const OPTIONS: ThemeOption[] = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'system', label: 'System', icon: 'sun-moon' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
];

type ThemeToggleProps = {
  compact?: boolean;
};

/**
 * Segmented Light / System / Dark control matching Settings -> Appearance.
 * Shares state directly through ThemeProvider so header and Settings stay in sync.
 * Top bar uses `compact` mode: icons only (Sun / half-circle System / Moon) with
 * accessible aria-label, title, and aria-pressed semantics.
 */
export function ThemeToggle({ compact = false }: ThemeToggleProps) {
  const { theme, setTheme } = useTheme();

  return (
    <div
      className={`header-theme-toggle${compact ? ' is-compact' : ''}`}
      role="group"
      aria-label="Theme"
    >
      {OPTIONS.map((option) => {
        const active = theme === option.value;
        return (
          <button
            key={option.value}
            type="button"
            className={`header-theme-btn${active ? ' selected' : ''}`}
            aria-pressed={active}
            aria-label={option.label}
            title={option.label}
            onClick={() => setTheme(option.value)}
          >
            <Icon name={option.icon} size={compact ? 16 : 15} />
            {!compact && <span className="header-theme-label">{option.label}</span>}
          </button>
        );
      })}
    </div>
  );
}

export default ThemeToggle;
