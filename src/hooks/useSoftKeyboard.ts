import { useRef, useState } from 'react';

/**
 * A phone's on-screen keyboard only appears for a focused text field, so a remote surface keeps a
 * hidden one (SoftKeyboardInput) and its Keyboard button focuses or blurs it.
 */
export function useSoftKeyboard() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isKeyboardActive, setIsKeyboardActive] = useState(false);

  const toggleKeyboard = () => {
    const input = inputRef.current;
    if (!input) return;
    if (isKeyboardActive) {
      input.blur();
      setIsKeyboardActive(false);
    } else {
      // Blur first: the field can still be focused after Android's back key hid the keyboard,
      // and focusing an already focused field does not bring the keyboard back.
      input.blur();
      input.focus();
      setIsKeyboardActive(true);
    }
  };

  return { inputRef, isKeyboardActive, setIsKeyboardActive, toggleKeyboard };
}
