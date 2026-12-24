import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { SliderController } from '../link/slider';

export interface UseSliderOptions {
  throttleMs?: number;
  echoIgnoreMs?: number;
  sendOnReleaseOnly?: boolean;
}

export function useSlider(
  serverValue: number,
  onSend: (v: number) => void,
  opts: UseSliderOptions = {},
) {
  const sendRef = useRef(onSend);
  sendRef.current = onSend;

  const [display, setDisplay] = useState(serverValue);
  const ctrlRef = useRef<SliderController | null>(null);
  if (!ctrlRef.current) {
    ctrlRef.current = new SliderController({
      initial: serverValue,
      onSend: (v) => sendRef.current(v),
      onChange: (v) => setDisplay(v),
      throttleMs: opts.throttleMs,
      echoIgnoreMs: opts.echoIgnoreMs,
      sendOnReleaseOnly: opts.sendOnReleaseOnly,
    });
  }

  useEffect(() => {
    ctrlRef.current?.receiveServer(serverValue);
  }, [serverValue]);

  useEffect(() => {
    return () => ctrlRef.current?.dispose();
  }, []);

  const onDrag = useCallback((v: number) => {
    ctrlRef.current?.drag(v);
  }, []);

  const onEnd = useCallback((v: number) => {
    ctrlRef.current?.end(v);
  }, []);

  const acceptServerNow = useCallback((v: number) => {
    ctrlRef.current?.acceptServerNow(v);
  }, []);

  return {
    value: display,
    onDrag,
    onEnd,
    acceptServerNow,
  };
}
