import { useCallback, useRef, useState } from 'react';

/**
 * A phone's on-screen keyboard only appears for a focused text field, so a remote surface keeps a
 * hidden one (SoftKeyboardInput); its Keyboard button, or the host saying a text field has focus
 * (setKeyboard), focuses or blurs it.
 */
export function useSoftKeyboard() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isKeyboardActive, setIsKeyboardActive] = useState(false);

  const setKeyboard = useCallback((on: boolean) => {
    const input = inputRef.current;
    if (!input) return;
    // Blur first: the field can still be focused after Android's back key hid the keyboard,
    // and focusing an already focused field does not bring the keyboard back.
    input.blur();
    if (on) input.focus();
    setIsKeyboardActive(on);
  }, []);

  const toggleKeyboard = () => setKeyboard(!isKeyboardActive);

  return { inputRef, isKeyboardActive, setIsKeyboardActive, setKeyboard, toggleKeyboard };
}
