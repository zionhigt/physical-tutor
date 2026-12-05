import { useCallback, useEffect, useRef, useState } from 'react';

/** Message bref affiché puis effacé après `duration` ms. */
export default function useToast(duration = 2400) {
  const [message, setMessage] = useState('');
  const timer = useRef();

  const notify = useCallback(
    (text) => {
      setMessage(text);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setMessage(''), duration);
    },
    [duration],
  );

  useEffect(() => () => clearTimeout(timer.current), []);

  return [message, notify];
}
