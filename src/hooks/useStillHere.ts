import { useEffect, useRef } from 'react';

/** Whether the component that asked for something is still on screen when the answer arrives. */
export function useStillHere() {
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return here;
}
