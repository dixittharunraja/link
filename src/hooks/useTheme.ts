import { useEffect, useRef, useState } from 'react';

function applyTheme(t: string) {
  if (t === 'system') {
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  } else {
    document.documentElement.setAttribute('data-theme', t);
  }
}

/** The saved theme ('system', 'light' or 'dark') and the handler that changes it. */
export function useTheme() {
  const [theme, setTheme] = useState<string>(() => {
    return localStorage.getItem('link-theme') || 'system';
  });

  const handleThemeToggle = (newTheme: string) => {
    setTheme(newTheme);
    localStorage.setItem('link-theme', newTheme);
    applyTheme(newTheme);
  };

  // Applies the saved theme once at startup and follows the system theme while "system" is chosen. Later
  // choices are applied directly by handleThemeToggle.
  const initialThemeRef = useRef(theme);
  useEffect(() => {
    applyTheme(initialThemeRef.current);

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = () => {
      if (localStorage.getItem('link-theme') === 'system') {
        applyTheme('system');
      }
    };

    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', handleSystemThemeChange);
      return () => mediaQuery.removeEventListener('change', handleSystemThemeChange);
    }
    mediaQuery.addListener(handleSystemThemeChange);
    return () => mediaQuery.removeListener(handleSystemThemeChange);
  }, []);

  return { theme, handleThemeToggle };
}
