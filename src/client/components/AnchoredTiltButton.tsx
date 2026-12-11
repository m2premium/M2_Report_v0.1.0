import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type PointerEvent,
  type ReactNode,
  type TouchEvent,
} from 'react';

interface TiltState {
  rx: number;
  ry: number;
  scale: number;
  pressed: boolean;
}

const INITIAL_TILT: TiltState = {
  rx: 0,
  ry: 0,
  scale: 1,
  pressed: false,
};

interface AnchoredTiltButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  children: ReactNode;
}

export function AnchoredTiltButton({
  children,
  className = '',
  style,
  onPointerMove,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onTouchMove,
  onTouchStart,
  onTouchEnd,
  onTouchCancel,
  onBlur,
  ...rest
}: AnchoredTiltButtonProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [tilt, setTilt] = useState<TiltState>(INITIAL_TILT);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const handler = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const computeTiltFromPoint = (
    clientX: number,
    clientY: number,
    pressed: boolean,
  ) => {
    if (reducedMotion || !buttonRef.current) {
      return;
    }
    const rect = buttonRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const dx = (nx - 0.5) * 2;
    const dy = (ny - 0.5) * 2;

    const maxTiltX = pressed ? 10 : 8.5;
    const maxTiltY = pressed ? 11 : 9.5;

    setTilt({
      rx: Number((-dy * maxTiltX).toFixed(2)),
      ry: Number((dx * maxTiltY).toFixed(2)),
      scale: pressed ? 0.965 : 1.018,
      pressed,
    });
  };

  const resetTilt = () => {
    setTilt(INITIAL_TILT);
  };

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    computeTiltFromPoint(e.clientX, e.clientY, e.buttons > 0);
    onPointerMove?.(e);
  };

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    computeTiltFromPoint(e.clientX, e.clientY, true);
    onPointerDown?.(e);
  };

  const handlePointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    computeTiltFromPoint(e.clientX, e.clientY, false);
    onPointerUp?.(e);
  };

  const handlePointerLeave = (e: PointerEvent<HTMLButtonElement>) => {
    resetTilt();
    onPointerLeave?.(e);
  };

  const handlePointerCancel = (e: PointerEvent<HTMLButtonElement>) => {
    resetTilt();
    onPointerCancel?.(e);
  };

  const handleTouchStart = (e: TouchEvent<HTMLButtonElement>) => {
    const touch = e.touches[0];
    if (touch) {
      computeTiltFromPoint(touch.clientX, touch.clientY, true);
    }
    onTouchStart?.(e);
  };

  const handleTouchMove = (e: TouchEvent<HTMLButtonElement>) => {
    const touch = e.touches[0];
    if (touch) {
      computeTiltFromPoint(touch.clientX, touch.clientY, true);
    }
    onTouchMove?.(e);
  };

  const handleTouchEnd = (e: TouchEvent<HTMLButtonElement>) => {
    resetTilt();
    onTouchEnd?.(e);
  };

  const handleTouchCancel = (e: TouchEvent<HTMLButtonElement>) => {
    resetTilt();
    onTouchCancel?.(e);
  };

  const transformValue = reducedMotion
    ? 'none'
    : `perspective(950px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg) scale(${tilt.scale})`;

  const transitionValue = reducedMotion
    ? 'none'
    : tilt.pressed
      ? 'transform 110ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms ease, border-color 150ms ease'
      : 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 260ms ease, border-color 180ms ease';

  return (
    <button
      ref={buttonRef}
      {...rest}
      onPointerMove={handlePointerMove}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={handlePointerCancel}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      onBlur={(e) => {
        resetTilt();
        onBlur?.(e);
      }}
      style={{
        ...style,
        transform: transformValue,
        transition: transitionValue,
      }}
      className={`m2-tilt-surface ${className}`}
    >
      {children}
    </button>
  );
}
