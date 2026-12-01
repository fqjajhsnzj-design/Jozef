import { useEffect, useRef } from 'react';
import { mountJosefCard } from './app/app.js';

export default function App() {
  const mountedRef = useRef(false);

  useEffect(() => {
    if (mountedRef.current) return;
    mountedRef.current = true;
    mountJosefCard();
  }, []);

  return <div id="app" />;
}
