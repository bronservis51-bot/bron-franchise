import { useId, useState } from 'react';
import { useLocale } from '../platform/locale';
import './language-select.css';

type Theme = 'light' | 'dark';

export function ThemeSelect() {
  const { t } = useLocale();
  const id = useId();
  const [theme, setTheme] = useState<Theme>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

  const change = (next: Theme) => {
    document.documentElement.dataset.theme = next;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#171b24' : '#ffffff');
    setTheme(next);
    try { localStorage.setItem('bron.appearance.theme', next); }
    catch { /* Keep the choice active in this page when storage is unavailable. */ }
  };

  return <label className="theme-select" htmlFor={id}>
    <span>{t('Тема', 'Tema')}</span>
    <span className="theme-control"><select id={id} value={theme} onChange={event => {
      const next = event.currentTarget.value;
      if (next === 'light' || next === 'dark') change(next);
    }}>
      <option value="light">{t('Светлая', 'Açık')}</option>
      <option value="dark">{t('Тёмная', 'Koyu')}</option>
    </select></span>
  </label>;
}
